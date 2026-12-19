import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { rawWeatherHistory } from '../src/lib/server/raw-weather-history.js';

test('prognoser arkiveres og stationsmålinger læses fra arkivet uden ekstra DMI-kald', async (t) => {
  const saveRaw = t.mock.method(rawWeatherHistory, 'save', async () => {});
  t.mock.method(rawWeatherHistory, 'latest', async () => ({
    payloadJson: JSON.stringify({ features: [{ properties: {
      value: 0, observed: '2026-12-20T11:50:00Z', stationId: '06072'
    } }] }),
    fetchedAt: '2026-12-20T11:55:00Z'
  }));
  const dir = await mkdtemp(path.resolve('.env.forecast-history-api-test-'));
  const cwd = process.cwd();
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  t.after(async () => {
    process.chdir(cwd);
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
    await rm(dir, { recursive: true, force: true });
  });
  process.chdir(dir);
  Date.now = () => Date.parse('2026-12-20T12:00:00Z');
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(url.host);
    if (url.host === 'opendataapi.dmi.dk') {
      return Response.json({ features: [{ properties: {
        value: 0, observed: '2026-12-20T11:50:00Z', stationId: '06072'
      } }] });
    }
    if (url.host === 'api.met.no') {
      return Response.json({ properties: {
        meta: { updated_at: '2026-12-20T11:00:00Z' },
        timeseries: [{ time: '2026-12-20T13:00:00Z', data: {
          instant: { details: { air_temperature: 3 } }
        } }]
      } });
    }
    return Response.json({
      hourly_units: { time: 'unixtime', temperature_2m: '°C', apparent_temperature: '°C',
        precipitation: 'mm', wind_speed_10m: 'm/s', cloud_cover: '%',
        relative_humidity_2m: '%', pressure_msl: 'hPa' },
      hourly: { time: [1797771600], temperature_2m: [3], apparent_temperature: [1], precipitation: [0],
        wind_speed_10m: [4], cloud_cover: [80], relative_humidity_2m: [90], pressure_msl: [1000] }
    });
  };
  const { GET: weather } = await import('../src/routes/api/weather/+server.js');
  const { GET: icon } = await import('../src/routes/api/icon-forecast/+server.js');
  const event = { url: new URL('http://localhost/?city=aarhus') };
  const weatherResponse = await weather(event);
  assert.equal(weatherResponse.status, 200);
  const weatherData = await weatherResponse.json();
  assert.equal(weatherData.observations.temp_dry.value, 0);
  assert.equal(weatherData.observations.temp_dry.stationId, '06072');
  assert.equal((await icon(event)).status, 200);
  assert.equal((await icon(event)).status, 200);
  assert.equal(calls.filter((host) => host === 'api.open-meteo.com').length, 1);
  assert.equal(calls.filter((host) => host === 'api.met.no').length, 1);
  assert.equal(calls.filter((host) => host === 'opendataapi.dmi.dk').length, 0);
  assert.equal(saveRaw.mock.callCount(), 2);
  const db = new DatabaseSync(path.join(dir, '.env.forecast-history', 'history.sqlite'));
  const records = db.prepare('SELECT record FROM snapshots').all().map(({ record }) => JSON.parse(record));
  db.close();
  assert.equal(records.length, 2);
  const met = records.find((record) => record.source === 'met');
  assert.equal(met.city, 'aarhus');
  assert.equal(met.sourceIssuedAt, '2026-12-20T11:00:00Z');
  assert.equal(met.points[0].temperature, 3);
  assert.equal(records.some((record) => record.source === 'dmi-odum-06072'), false);
  assert.equal(records.find((record) => record.source === 'icon').sourceRetrievedAt, '2026-12-20T12:00:00.000Z');
});
