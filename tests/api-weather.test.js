import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { rawWeatherHistory } from '../src/lib/server/raw-weather-history.js';
import { stations } from '../src/lib/stations.js';

let GET;
let cacheDirectory;
let originalCwd;

before(async () => {
  originalCwd = process.cwd();
  cacheDirectory = await mkdtemp(path.resolve('.env.api-weather-cache-test-'));
  process.chdir(cacheDirectory);
  ({ GET } = await import('../src/routes/api/weather/+server.js'));
});

after(async () => {
  process.chdir(originalCwd);
  await rm(cacheDirectory, { recursive: true, force: true });
});

test('route validates station, serves archive hits and fetches missing observations live', async (t) => {
  t.mock.method(rawWeatherHistory, 'save', async () => {});
  const originalFetch = globalThis.fetch;
  const originalLatest = rawWeatherHistory.latest;
  const originalEnv = process.env.NODE_ENV;
  t.after(() => {
    globalThis.fetch = originalFetch;
    rawWeatherHistory.latest = originalLatest;
    if (originalEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = originalEnv;
  });

  process.env.NODE_ENV = 'production';
  let dmiNetwork = 0;
  const keys = [];
  globalThis.fetch = async (url) => {
    if (url.hostname === 'opendataapi.dmi.dk') {
      dmiNetwork++;
      throw new Error('DMI network must not be called');
    }
    return Response.json({ properties: { timeseries: [] } });
  };
  rawWeatherHistory.latest = async ({ resource }) => {
    keys.push(resource);
    if (resource.includes('06039')) return null;
    if (resource === 'observation-06068-humidity') return null;
    if (resource === 'observation-06060-temp_dry') {
      return {
        payloadJson: JSON.stringify({ features: [{ properties: {
          value: 9, observed: '2026-12-19T12:00:00Z', stationId: '06072'
        } }] }),
        fetchedAt: '2026-12-19T12:00:00Z'
      };
    }
    if (resource.includes('05135') && !resource.endsWith('precip_past1h')) {
      return { payloadJson: '{"features":[]}', fetchedAt: '2026-12-19T12:00:00Z' };
    }
    return {
      payloadJson: JSON.stringify({ features: [{ properties: {
        value: 3, observed: '2026-12-19T12:00:00Z', stationId: resource.slice(12, 17)
      } }] }),
      fetchedAt: '2026-12-19T12:00:00Z'
    };
  };

  for (const id of Object.keys(stations)) {
    const response = await GET({ url: new URL(`http://localhost/api/weather?city=aarhus&station=${id}`) });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    const data = await response.json();
    assert.equal(data.stationId, id);
    assert.deepEqual(data.forecast, []);
    if (id === '06039') {
      assert.deepEqual(data.observations, {});
      assert.match(data.observationError, /kunne ikke hentes/);
    } else if (id === '05135') {
      assert.equal(data.observations.precip_past1h.value, 3);
      assert.equal(data.observations.temp_dry, null);
    } else if (id === '06068') {
      assert.equal(data.observations.temp_dry.value, 3);
      assert.equal(data.observations.humidity, undefined);
      assert.match(data.observationError, /humidity/);
    } else if (id === '06060') {
      assert.equal(data.observations.temp_dry, undefined);
      assert.match(data.observationError, /anden station eller parameter/);
    }
  }
  const hurghada = await GET({ url: new URL('http://localhost/api/weather?city=hurghada') });
  assert.equal(hurghada.status, 200);
  const hurghadaData = await hurghada.json();
  assert.equal(hurghadaData.stationId, null);
  assert.deepEqual(hurghadaData.observations, {});
  assert.match(hurghadaData.observationError, /ikke tilgængelige uden for DMI’s dækningsområde/);
  assert.equal((await (await GET()).json()).stationId, '06072');
  assert.equal((await (await GET({ url: new URL('http://localhost/api/weather?city=silkeborg&part=observations') })).json()).stationId, '06068');
  for (const query of ['station=', 'station=unknown', 'station=__proto__', 'station=06072&station=06039', 'city=unknown', 'city=hurghada&station=06072']) {
    assert.equal((await GET({ url: new URL(`http://localhost/api/weather?${query}`) })).status, 400);
  }
  assert.ok(dmiNetwork > 0);
  assert.ok(keys.includes('observation-05135-precip_past1h'));
});

test('returns archived measurements when MET fails, then falls back live when observations are missing', async (t) => {
  const originalFetch = globalThis.fetch;
  const originalLatest = rawWeatherHistory.latest;
  const originalEnv = process.env.NODE_ENV;
  t.after(() => {
    globalThis.fetch = originalFetch;
    rawWeatherHistory.latest = originalLatest;
    if (originalEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = originalEnv;
  });
  process.env.NODE_ENV = 'production';
  let dmiNetwork = 0;
  let metNetwork = 0;
  globalThis.fetch = async (url) => {
    if (url.hostname === 'opendataapi.dmi.dk') dmiNetwork++;
    if (url.hostname === 'api.met.no') metNetwork++;
    return new Response('', { status: 503 });
  };
  let available = true;
  rawWeatherHistory.latest = async () => available ? {
    payloadJson: JSON.stringify({ features: [{ properties: {
      value: 4, observed: '2026-12-19T12:00:00Z', stationId: '06068'
    } }] }),
    fetchedAt: '2026-12-19T12:10:00Z'
  } : null;
  const url = new URL('http://localhost/api/weather?city=silkeborg&station=06068');
  const response = await GET({ url });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.stationId, '06068');
  assert.equal(result.observations.temp_dry.value, 4);
  assert.equal(result.updatedAt, '2026-12-19T12:10:00Z');
  assert.equal(result.observationError, undefined);
  assert.match(result.forecastError, /HTTP 503/);
  assert.deepEqual(result.forecast, []);
  assert.deepEqual(result.forecastExtended, []);
  assert.deepEqual(result.dailyForecast, []);
  assert.equal(result.forecastUpdatedAt, null);

  available = false;
  const failed = await GET({ url });
  assert.equal(failed.status, 200);
  const data = await failed.json();
  assert.deepEqual(data.observations, {});
  assert.equal(data.updatedAt, null);
  assert.match(data.forecastError, /cooldown/);
  assert.match(data.observationError, /kunne ikke hentes/);
  assert.equal(dmiNetwork, 8);
  assert.equal(metNetwork, 1);
});

test('MET API responses retain archived retrieval times separately from forecast issue times', async (t) => {
  const originalEnv = process.env.NODE_ENV;
  t.after(() => {
    if (originalEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = originalEnv;
  });
  process.env.NODE_ENV = 'development';
  t.mock.method(rawWeatherHistory, 'latest', async ({ resource }) => ({
    fetchedAt: '2026-12-19T12:10:00Z',
    payloadJson: JSON.stringify({ properties: {
      meta: { updated_at: '2026-12-19T11:00:00Z' },
      timeseries: resource === 'locationforecast'
        ? [{ time: '2026-12-19T13:00:00Z', data: { instant: { details: { air_temperature: 5 } } } }]
        : [{ time: '2026-12-19T13:00:00Z', data: { next_24_hours: { details: {} } } }]
    } })
  }));
  const weather = await (await GET({ url: new URL('http://localhost/api/weather?city=hurghada') })).json();
  assert.equal(weather.forecastRetrievedAt, '2026-12-19T12:10:00Z');
  assert.equal(weather.forecastUpdatedAt, '2026-12-19T11:00:00Z');
  const { GET: getLongForecast } = await import('../src/routes/api/long-forecast/+server.js');
  const longForecast = await (await getLongForecast({
    url: new URL('http://localhost/api/long-forecast?city=hurghada')
  })).json();
  assert.equal(longForecast.retrievedAt, '2026-12-19T12:10:00Z');
  assert.equal(longForecast.updatedAt, '2026-12-19T11:00:00Z');
});

test('forecast and station observations can be refreshed independently', async (t) => {
  const originalEnv = process.env.NODE_ENV;
  t.after(() => {
    if (originalEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = originalEnv;
  });
  process.env.NODE_ENV = 'development';
  const requested = [];
  t.mock.method(rawWeatherHistory, 'latest', async ({ resource }) => {
    requested.push(resource);
    return {
      fetchedAt: '2026-12-19T12:10:00Z',
      payloadJson: JSON.stringify(resource === 'locationforecast'
        ? { properties: { timeseries: [{ time: '2026-12-19T13:00:00Z', data: { instant: { details: {} } } }] } }
        : { features: [] })
    };
  });
  const forecast = await GET({ url: new URL('http://localhost/api/weather?city=aarhus&part=forecast') });
  assert.equal(forecast.status, 200);
  assert.equal((await forecast.json()).forecastRetrievedAt, '2026-12-19T12:10:00Z');
  assert.deepEqual(requested, ['locationforecast']);
  requested.length = 0;
  const observations = await GET({ url: new URL('http://localhost/api/weather?city=aarhus&part=observations') });
  assert.equal(observations.status, 200);
  assert.ok(requested.length > 0);
  assert.ok(requested.every((resource) => resource.startsWith('observation-')));
  assert.equal((await GET({ url: new URL('http://localhost/api/weather?city=hurghada&part=observations') })).status, 400);
  for (const part of ['', 'bad', 'forecast&part=forecast']) {
    assert.equal((await GET({ url: new URL(`http://localhost/api/weather?part=${part}`) })).status, 400);
  }
});
