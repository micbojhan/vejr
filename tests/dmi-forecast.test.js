import assert from 'node:assert/strict';
import test from 'node:test';
import { createDmiForecastClient, fetchDmiForecast } from '../src/lib/server/dmi-forecast.js';
import { createMetModelClient, fetchMetModel } from '../src/lib/server/met-model.js';
import { rawWeatherHistory } from '../src/lib/server/raw-weather-history.js';
import { openMeteoCache } from '../src/lib/server/open-meteo-cache.js';
import { GET as getMetModelRoute } from '../src/routes/api/met-model/+server.js';

const units = { time: 'unixtime', temperature_2m: '°C', apparent_temperature: '°C', precipitation: 'mm', wind_speed_10m: 'm/s', cloud_cover: '%', relative_humidity_2m: '%', pressure_msl: 'hPa' };
const hourly = {
  time: [1797688800, 1797692400],
  temperature_2m: [3, 4], apparent_temperature: [1, 2], precipitation: [0.2, 0.8],
  wind_speed_10m: [2, 3], cloud_cover: [70, 80], relative_humidity_2m: [60, 65], pressure_msl: [1000, 1001]
};

test('produktionsklienterne arkiverer rå svar uden at afkorte timeprognosen', async (t) => {
  t.mock.method(openMeteoCache, 'get', () => undefined);
  t.mock.method(openMeteoCache, 'set', () => {});
  t.mock.method(openMeteoCache, 'assertAvailable', () => {});
  const saved = [];
  const originalFetch = globalThis.fetch;
  const originalSave = rawWeatherHistory.save;
  t.after(() => {
    globalThis.fetch = originalFetch;
    rawWeatherHistory.save = originalSave;
  });
  const extendedHourly = Object.fromEntries(Object.entries(hourly).map(([field, values]) =>
    [field, field === 'time' ? [...values, values[0] + 4 * 24 * 3600, values[0] + 15 * 24 * 3600] : [...values, values[0], null]]
  ));
  const payload = {
    hourly_units: { ...units, wind_direction_10m: '°' },
    hourly: { ...extendedHourly, wind_direction_10m: [10, 20, 30, null], soil_temperature_0cm: [3, null, null, null] },
    timezone: 'GMT',
    timezone_abbreviation: 'GMT',
    utc_offset_seconds: 0,
    daily_units: { time: 'unixtime', temperature_2m_max: '°C', uv_index_max: '' },
    daily: { time: [1797638400, 1797724800], temperature_2m_max: [5, null], uv_index_max: [null, null] }
  };
  globalThis.fetch = async (url) => {
    assert.equal(url.searchParams.get('forecast_days'), '16');
    for (const field of ['dew_point_2m', 'rain', 'snowfall', 'weather_code', 'surface_pressure', 'wind_direction_10m', 'wind_gusts_10m']) {
      assert.ok(url.searchParams.get('hourly').split(',').includes(field));
    }
    for (const field of ['shortwave_radiation', 'sunshine_duration', 'wet_bulb_temperature_2m',
      'cloud_cover_low', 'wind_speed_80m', 'wind_direction_120m', 'temperature_180m',
      'soil_temperature_0cm', 'soil_moisture_27_to_81cm', 'visibility', 'snow_depth',
      'showers', 'evapotranspiration', 'cape', 'uv_index', 'uv_index_clear_sky']) {
      assert.ok(url.searchParams.get('hourly').split(',').includes(field));
    }
    for (const field of ['temperature_2m_max', 'temperature_2m_min', 'precipitation_sum', 'rain_sum', 'snowfall_sum', 'weather_code', 'wind_speed_10m_max', 'wind_gusts_10m_max', 'wind_direction_10m_dominant', 'sunrise', 'sunset', 'uv_index_max', 'precipitation_probability_max', 'pressure_msl_mean', 'moon_phase']) {
      assert.ok(url.searchParams.get('daily').split(',').includes(field));
    }
    assert.equal(url.searchParams.get('timezone'), 'UTC');
    return new Response(JSON.stringify(payload));
  };
  rawWeatherHistory.save = async (record) => { saved.push(record); };

  const location = { lat: 56.1572, lon: 10.2108 };
  for (const getForecast of [fetchDmiForecast, fetchMetModel]) {
    const result = await getForecast(location);
    assert.equal(result.points.length, 4);
    assert.equal(result.points[2].temperature, 3);
    assert.equal(result.points[3].temperature, null);
    assert.deepEqual(result.daily, [
      { time: '2026-12-19T00:00:00.000Z', temperature_2m_max: 5, uv_index_max: null },
      { time: '2026-12-20T00:00:00.000Z', temperature_2m_max: null, uv_index_max: null }
    ]);
    assert.deepEqual(result.dailyUnits, payload.daily_units);
    assert.equal(result.timezone, 'GMT');
    assert.equal(result.timezoneAbbreviation, 'GMT');
    assert.equal(result.utcOffsetSeconds, 0);
  }
  assert.deepEqual(saved.map(({ resource }) => resource), [
    'forecast-dmi_harmonie_arome_europe', 'forecast-metno_nordic'
  ]);
  for (const record of saved) assert.deepEqual(record.payload, payload);
});

test('henter DMI-modellen via Open-Meteo og deler cache pr. sted', async () => {
  let now = Date.parse('2026-12-19T14:00:00Z');
  const requests = [];
  const getForecast = createDmiForecastClient(async (url) => {
    requests.push(url);
    return new Response(JSON.stringify({ hourly_units: units, hourly }));
  }, () => now);
  const aarhus = { lat: 56.1572, lon: 10.2108 };
  const silkeborg = { lat: 56.17, lon: 9.55 };
  const [first, concurrent] = await Promise.all([getForecast(aarhus), getForecast(aarhus)]);
  assert.deepEqual(first, concurrent);
  assert.equal(first.points[0].precipitation, 0.8);
  assert.equal(first.points[1].precipitation, null);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].searchParams.get('models'), 'dmi_harmonie_arome_europe');
  assert.equal(requests[0].searchParams.get('forecast_days'), '16');
  assert.equal(requests[0].searchParams.get('latitude'), '56.1572');
  await getForecast(silkeborg);
  assert.equal(requests.length, 2);
  now += 1_799_999;
  await getForecast(aarhus);
  assert.equal(requests.length, 2);
  now++;
  await getForecast(aarhus);
  assert.equal(requests.length, 3);
});

test('afviser ugyldige data og prøver igen efter fejl', async () => {
  let calls = 0;
  const getForecast = createDmiForecastClient(async () => {
    calls++;
    return new Response(JSON.stringify({ hourly_units: { ...units, precipitation: 'cm' }, hourly }));
  });
  const city = { lat: 56.1572, lon: 10.2108 };
  await assert.rejects(getForecast(city), /uventede enheder/);
  await assert.rejects(getForecast(city), /uventede enheder/);
  assert.equal(calls, 2);
});

test('afviser en prognose uden nogen værdier', async () => {
  const emptyHourly = Object.fromEntries(Object.entries(hourly).map(([field, values]) =>
    [field, field === 'time' ? values : values.map(() => null)]
  ));
  const getForecast = createDmiForecastClient(async () =>
    new Response(JSON.stringify({ hourly_units: units, hourly: emptyHourly }))
  );
  await assert.rejects(getForecast({ lat: 56.1572, lon: 10.2108 }), /ingen prognoseværdier/);
});

test('bevarer faktiske dagsværdier, manglende værdier og den returnerede horisont', async () => {
  const city = { lat: 56.1572, lon: 10.2108 };
  for (const horizon of [7, 14, 16]) {
    const start = Date.parse('2026-03-25T00:00:00Z') / 1000;
    const dailyTime = Array.from({ length: horizon }, (_, index) => start + index * 86400);
    const getForecast = createMetModelClient(async () => new Response(JSON.stringify({
      timezone: 'GMT',
      timezone_abbreviation: 'GMT',
      utc_offset_seconds: 0,
      hourly_units: units,
      hourly,
      daily_units: { time: 'unixtime', temperature_2m_max: '°C', precipitation_sum: 'mm', sunrise: 'unixtime' },
      daily: {
        time: dailyTime,
        temperature_2m_max: dailyTime.map((_, index) => index === 1 ? null : index + 2),
        precipitation_sum: dailyTime.map((_, index) => index === 2 ? null : index / 10),
        sunrise: dailyTime.map((time) => time + 6 * 3600)
      }
    })));
    const result = await getForecast(city);
    assert.equal(result.daily.length, horizon);
    assert.equal(result.daily[0].time, '2026-03-25T00:00:00.000Z');
    assert.equal(result.daily[1].time, '2026-03-26T00:00:00.000Z');
    assert.equal(result.daily[4].time, '2026-03-29T00:00:00.000Z');
    assert.equal(Date.parse(result.daily[5].time) - Date.parse(result.daily[4].time), 86400000);
    assert.equal(result.daily[1].temperature_2m_max, null);
    assert.equal(result.daily[2].precipitation_sum, null);
    assert.equal(result.daily[0].sunrise, dailyTime[0] + 6 * 3600);
    assert.equal(result.dailyUnits.sunrise, 'unixtime');
    assert.equal(result.timezone, 'GMT');
    assert.equal(result.utcOffsetSeconds, 0);
  }
});

test('returnerer tom dagsserie når Open-Meteo ikke leverer daglige data', async () => {
  const getForecast = createMetModelClient(async () => new Response(JSON.stringify({
    hourly_units: units,
    hourly
  })));
  const result = await getForecast({ lat: 56.1572, lon: 10.2108 });
  assert.deepEqual(result.daily, []);
  assert.equal(result.dailyError, 'Open-Meteo returnerede ingen dagsprognose');
  assert.equal(Object.hasOwn(result, 'dailyUnits'), false);
});

test('henter MET Nordic-modellen og genbruger cache for samme by', async () => {
  let now = Date.parse('2026-12-19T14:00:00Z');
  const requests = [];
  const getForecast = createMetModelClient(async (url) => {
    requests.push(url);
    return new Response(JSON.stringify({ hourly_units: units, hourly }));
  }, () => now);
  const city = { lat: 56.1572, lon: 10.2108 };
  const [first, concurrent] = await Promise.all([getForecast(city), getForecast(city)]);
  assert.deepEqual(first, concurrent);
  assert.equal(first.points[0].precipitation, 0.8);
  assert.equal(requests[0].searchParams.get('models'), 'metno_nordic');
  assert.equal(requests[0].searchParams.get('forecast_days'), '16');
  await getForecast(city);
  assert.equal(requests.length, 1);
  now += 1_800_000;
  await getForecast(city);
  assert.equal(requests.length, 2);
});

test('MET Nordic-endpointet afviser ugyldige og gentagne byer', async () => {
  for (const search of ['?city=unknown', '?city=aarhus&city=aarhus']) {
    const response = await getMetModelRoute({ url: new URL(`http://localhost/${search}`) });
    assert.equal(response.status, 400);
  }
});
