import assert from 'node:assert/strict';
import test from 'node:test';
import { createObservationClient, fetchMetForecast, fetchWeather } from '../src/lib/server/weather.js';
import { runWithLiveWeather } from '../src/lib/server/raw-weather-fetch.js';

function response(data, status = 200) {
  return new Response(JSON.stringify(data), { status });
}

test('shutdown stops station observation collection between requests', async () => {
  let stopping = false;
  let requests = 0;
  const client = createObservationClient(async () => {
    requests++;
    stopping = true;
    return response({ features: [{ properties: { stationId: '06072', parameterId: 'temp_dry', value: 1 } }] });
  });
  await assert.rejects(runWithLiveWeather(() => client('06072', { shouldStop: () => stopping })), /interrupted by shutdown/);
  assert.equal(requests, 1);
});

test('collector opt-in archives supplied extra station parameters with bounded pacing and partial errors', async () => {
  const requests = [];
  const waits = [];
  const client = createObservationClient(async (url) => {
    const parameterId = url.searchParams.get('parameterId');
    requests.push(parameterId);
    if (parameterId === 'wind_max') return response({}, 503);
    return response({ features: [{
      properties: { stationId: '06072', parameterId, observed: '2026-12-20T11:00:00Z', value: 0 }
    }] });
  });
  const result = await runWithLiveWeather(() => client('06072', {
    includeAdditional: true, spacing: 1000, random: () => 0, wait: async (ms) => waits.push(ms)
  }));
  assert.deepEqual(requests.slice(-3), ['wind_max', 'sun_last1h_glob', 'radia_glob_past1h']);
  assert.equal(requests.filter((parameter) => parameter === 'wind_dir').length, 1);
  assert.equal(requests.length, 11);
  assert.deepEqual(waits, Array(10).fill(1000));
  assert.equal(result.observations.sun_last1h_glob.value, 0);
  assert.equal(result.observations.radia_glob_past1h.value, 0);
  assert.match(result.observationError, /wind_max/);
});

test('samler observationer fra Ødum og op til 24 prognosetidspunkter', async () => {
  const requests = [];
  const result = await runWithLiveWeather(() => fetchWeather(async (url, options) => {
    requests.push({ url, options });
    if (url.host === 'api.met.no') {
      return response({
        properties: {
          timeseries: [
            { data: {} },
            ...Array.from({ length: 24 }, (_, index) => ({
              time: `2026-12-19T${String(index).padStart(2, '0')}:00:00Z`,
              data: {
                instant: { details: { air_temperature: index, apparent_air_temperature: 2, wind_speed: 4, wind_speed_of_gust: 7, cloud_area_fraction: 85 } },
                next_1_hours: { details: { precipitation_amount: 0.2, probability_of_precipitation: 70 } }
              }
            }))
          ]
        }
      });
    }
    const parameterId = url.searchParams.get('parameterId');
    return response({
      features: parameterId === 'wind_dir' ? [] : [{
        properties: {
          value: '5,6',
          observed: '2026-12-19T14:00:00Z',
          stationId: url.searchParams.get('stationId')
        }
      }]
    });
  }));

  assert.equal(requests.length, 9);
  assert.ok(requests.every(({ options }) => options.headers['User-Agent']));
  assert.ok(requests.filter(({ url }) => url.host !== 'api.met.no').every(({ url }) => url.searchParams.get('stationId') === '06072' && url.searchParams.has('datetime')));
  assert.ok(requests.some(({ url }) => url.pathname.endsWith('/locationforecast/2.0/complete')));
  assert.equal(result.observations.temp_dry.value, 5.6);
  assert.equal(result.observations.precip_past1h.stationId, '06072');
  assert.equal(result.observations.wind_dir, null);
  assert.equal(result.forecast.length, 24);
  assert.equal(result.forecast[0].temperature, 0);
  assert.equal(result.forecast[0].precipitation, 0.2);
  assert.equal(result.forecast[0].precipitationProbability, 70);
  assert.equal(result.forecast[0].apparentTemperature, 2);
  assert.equal(result.forecast[0].windGust, 7);
  assert.equal(result.forecast[0].cloudCover, 85);
  assert.deepEqual(result.dailyForecast, [
    { date: '2026-12-19', minimum: 0, maximum: 22 },
    { date: '2026-12-20', minimum: 23, maximum: 23 }
  ]);
  assert.ok(!Number.isNaN(Date.parse(result.updatedAt)));
});

test('grupperer temperaturer efter dato i dansk tid og ignorerer manglende værdier', async () => {
  const result = await fetchWeather(async (url) => {
    if (url.host !== 'api.met.no') return response({ features: [] });
    return response({
      properties: {
        timeseries: [
          { time: '2026-12-31T22:00:00Z', data: { instant: { details: { air_temperature: 3 } } } },
          { time: '2026-12-31T23:00:00Z', data: { instant: { details: { air_temperature: -2 } } } },
          { time: '2027-01-01T04:00:00Z', data: { instant: { details: { air_temperature: 4 } } } },
          { time: '2027-01-01T05:00:00Z', data: { instant: { details: {} } } }
        ]
      }
    });
  });

  assert.deepEqual(result.dailyForecast, [
    { date: '2026-12-31', minimum: 3, maximum: 3 },
    { date: '2027-01-01', minimum: -2, maximum: 4 }
  ]);
  assert.equal(result.forecast[0].precipitation, null);
  assert.equal(result.forecast[0].precipitationProbability, null);
  assert.deepEqual(result.forecastExtended, result.forecast);
});

test('udvider prognosen til 50 punkter uden at ændre de første 24 eller hente MET igen', async () => {
  const start = Date.parse('2027-03-27T00:00:00Z');
  const times = Array.from({ length: 55 }, (_, index) =>
    new Date(start + index * 60 * 60 * 1000).toISOString()
  );
  const timeseries = times.map((time, index) => ({
    time,
    data: index === 24 ? {} : {
      instant: { details: {
        air_temperature: index,
        apparent_air_temperature: index - 1,
        wind_speed: 0,
        wind_speed_of_gust: 3,
        wind_from_direction: 180,
        relative_humidity: 75,
        air_pressure_at_sea_level: 1013,
        cloud_area_fraction: 50
      } },
      next_1_hours: { details: { precipitation_amount: 0, probability_of_precipitation: 0 } }
    }
  }));
  timeseries.splice(23, 0, { data: {} }, { time: null });
  let metCalls = 0;
  const result = await fetchWeather(fetch, async () => {
    metCalls++;
    return { properties: { timeseries, meta: { updated_at: '2027-03-27T00:00:00Z' } } };
  }, async () => ({ observations: {}, updatedAt: 'observations' }));

  const expected = (index) => ({
    time: times[index],
    temperature: index,
    apparentTemperature: index - 1,
    windSpeed: 0,
    windGust: 3,
    windDirection: 180,
    humidity: 75,
    pressure: 1013,
    cloudCover: 50,
    precipitation: 0,
    precipitationProbability: 0
  });
  assert.equal(metCalls, 1);
  assert.equal(result.forecastUpdatedAt, '2027-03-27T00:00:00Z');
  assert.deepEqual(result.forecast, times.slice(0, 24).map((_, index) => expected(index)));
  assert.equal(result.forecastExtended.length, 50);
  assert.deepEqual(result.forecastExtended.slice(0, 24), result.forecast);
  assert.deepEqual(result.forecastExtended[24], {
    time: times[24],
    temperature: null,
    apparentTemperature: null,
    windSpeed: null,
    windGust: null,
    windDirection: null,
    humidity: null,
    pressure: null,
    cloudCover: null,
    precipitation: null,
    precipitationProbability: null
  });
  assert.deepEqual(result.forecastExtended[25], expected(25));
  assert.deepEqual(result.forecastExtended[49], expected(49));
  assert.equal(result.forecastAll.length, times.length);
  assert.deepEqual(result.forecastAll.at(-1), expected(times.length - 1));
  assert.deepEqual(result.dailyForecast.at(-1), { date: '2027-03-29', minimum: 46, maximum: 54 });
});

test('giver indsamleren hele MET-prognosen uden at udvide visningens plot', async () => {
  const start = Date.parse('2027-03-27T00:00:00Z');
  const timeseries = Array.from({ length: 60 }, (_, index) => ({
    time: new Date(start + index * 3_600_000).toISOString(),
    data: { instant: { details: { air_temperature: index } } }
  }));
  const result = await fetchMetForecast(async () => ({ properties: { timeseries } }),
    { lat: 56, lon: 10 }, { includeAll: true });
  assert.equal(result.forecast.length, 24);
  assert.equal(result.forecastExtended.length, 50);
  assert.equal(result.forecastAll.length, 60);
  assert.equal(result.forecastAll.at(-1).temperature, 59);
});

test('rapporterer en tom MET-tidsserie som utilgængelig', async () => {
  const result = await fetchWeather(fetch, async () => ({ properties: { timeseries: [] } }),
    async () => ({ observations: {} }));
  assert.deepEqual(result.forecastAll, []);
  assert.match(result.forecastError, /ugyldigt prognosesvar/);
});

test('henter alle sider med stationsmålinger og beholder den nyeste værdi', async () => {
  const offsets = [];
  const waits = [];
  const client = createObservationClient(async (url) => {
    if (url.searchParams.get('parameterId') !== 'temp_dry') return response({ features: [] });
    const offset = Number(url.searchParams.get('offset') ?? 0);
    offsets.push(offset);
    const features = offset < 2 ? [{ properties: {
      stationId: '06072', parameterId: 'temp_dry', value: 10 - offset, observed: '2026-12-19T13:00:00Z'
    } }] : [];
    return response({ features, links: [{ rel: 'next' }] });
  });
  const result = await runWithLiveWeather(() => client('06072', {
    wait: async (delay) => waits.push(delay), spacing: 1000, random: () => 0
  }));
  assert.deepEqual(offsets, [0, 1, 2]);
  assert.equal(result.observations.temp_dry.value, 10);
  assert.equal(waits.length, 9);
});

test('rapporterer fejl separat når begge datakilder fejler', async () => {
  const result = await fetchWeather(async () => response({}, 503));
  assert.match(result.forecastError, /HTTP 503/);
  assert.match(result.observationError, /HTTP 503/);
  assert.deepEqual(result.observations, {});
  assert.equal(result.updatedAt, null);
  assert.deepEqual(result.forecast, []);
  assert.deepEqual(result.forecastExtended, []);
  assert.deepEqual(result.dailyForecast, []);
  assert.equal(result.forecastUpdatedAt, null);
});

test('giver en fejl ved et ugyldigt observationssvar', async () => {
  const result = await fetchWeather(async (url) => url.host === 'api.met.no'
      ? response({ properties: { timeseries: [] } })
      : response({}));
  assert.match(result.observationError, /ugyldigt observationssvar/);
  assert.deepEqual(result.observations, {});
  assert.deepEqual(result.forecast, []);
});

test('genbruger DMI-observationer når MET fejler og indtil observationernes cache udløber', async () => {
  let now = 0;
  let dmiCalls = 0;
  const getObservations = createObservationClient(async (url) => {
    dmiCalls++;
    return response({ features: [{ properties: { value: 5, stationId: url.searchParams.get('stationId') } }] });
  }, () => now);
  const failedForecast = async () => { throw new Error('MET utilgængelig'); };

  await runWithLiveWeather(async () => {
  const failures = await Promise.all([
    fetchWeather(fetch, failedForecast, getObservations),
    fetchWeather(fetch, failedForecast, getObservations)
  ]);
  assert.ok(failures.every((result) => result.forecastError.includes('MET utilgængelig') &&
    result.observations.temp_dry.value === 5 && result.observationError === undefined));

  const forecast = async () => ({ properties: { timeseries: [] } });
  const first = await fetchWeather(fetch, forecast, getObservations);
  assert.equal(first.observations.temp_dry.value, 5);
  assert.equal(dmiCalls, 8);

  now += 299_999;
  const cached = await fetchWeather(fetch, forecast, getObservations);
  assert.equal(cached.updatedAt, first.updatedAt);
  assert.equal(dmiCalls, 8);

  now++;
  await fetchWeather(fetch, forecast, getObservations);
  assert.equal(dmiCalls, 16);
  await Promise.all([getObservations('06039'), getObservations('06039'), getObservations('06068')]);
  assert.equal(dmiCalls, 32);
  await getObservations('05135');
  assert.equal(dmiCalls, 40);
  await getObservations('06039');
  assert.equal(dmiCalls, 40);
  });
});

test('henter stationens parametre sekventielt med pauser og bevarer delvis succes', async () => {
    let active = 0;
    const calls = [];
    const waits = [];
    const client = createObservationClient(async (url) => {
      assert.equal(active++, 0);
      await Promise.resolve();
      const parameter = url.searchParams.get('parameterId');
      calls.push([url.searchParams.get('stationId'), parameter]);
      active--;
      if (parameter === 'temp_dry') return response({}, 503);
      return response({ features: parameter === 'precip_past1h'
        ? [{ properties: { value: 0, observed: '2026-12-19T12:00:00Z', stationId: '05135' } }]
        : [] });
    });
    const result = await runWithLiveWeather(() => client('05135', {
      spacing: 1000, random: () => 0.5, wait: async (delay) => waits.push(delay)
    }));
    assert.equal(calls.length, 8);
    assert.ok(calls.every(([id]) => id === '05135'));
    assert.deepEqual(waits, Array(7).fill(2000));
    assert.equal(result.observations.precip_past1h.value, 0);
    assert.equal(result.observations.humidity, null);
    assert.equal(result.observations.temp_dry, undefined);
    assert.match(result.observationErrors.temp_dry, /503/);
});
