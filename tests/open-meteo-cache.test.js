import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createOpenMeteoCache } from '../src/lib/server/open-meteo-cache.js';
import { createOpenMeteoForecastClient } from '../src/lib/server/open-meteo-forecast.js';
import { createIconClient } from '../src/lib/server/icon.js';

test('Open-Meteo models reuse an exact request across client restarts until expiry', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'vejr-meteo-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let now = Date.parse('2026-12-19T14:00:00Z');
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    return Response.json({
      hourly_units: { time: 'unixtime', temperature_2m: '°C', apparent_temperature: '°C',
        precipitation: 'mm', wind_speed_10m: 'm/s', cloud_cover: '%', relative_humidity_2m: '%', pressure_msl: 'hPa' },
      hourly: { time: [1797688800], temperature_2m: [3], apparent_temperature: [2],
        precipitation: [0], wind_speed_10m: [1], cloud_cover: [30], relative_humidity_2m: [80], pressure_msl: [1000] }
    }, { headers: { 'x-weather-source-fetched-at': '2026-12-19T13:45:00Z' } });
  };
  const city = { lat: 56.1572, lon: 10.2108 };
  const makeModel = (model) => createOpenMeteoForecastClient(model, 'Model', fetchImpl, () => now, createOpenMeteoCache(dir));
  const makeIcon = () => createIconClient(fetchImpl, () => now, createOpenMeteoCache(dir));
  const first = await makeModel('metno_nordic')(city);
  assert.equal(first.retrievedAt, '2026-12-19T13:45:00Z');
  now += 1_799_999;
  assert.deepEqual(await makeModel('metno_nordic')(city), first);
  assert.equal(calls, 1);
  await makeModel('dmi_harmonie_arome_europe')(city);
  await makeIcon()(city);
  assert.equal(calls, 3);
  assert.deepEqual(await makeIcon()(city), await makeIcon()(city));
  assert.equal(calls, 3);
  now++;
  await makeModel('metno_nordic')(city);
  assert.equal(calls, 4);
});

test('development archive-only requests bypass the persistent and memory caches', async (t) => {
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = 'development';
  t.after(() => {
    if (previous === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous;
  });
  let calls = 0;
  const cache = {
    get() { throw new Error('persistent cache must not be read'); },
    set() { throw new Error('persistent cache must not be written'); }
  };
  const fetchImpl = async () => {
    calls++;
    return Response.json({
      hourly_units: { time: 'unixtime', temperature_2m: '°C', apparent_temperature: '°C',
        precipitation: 'mm', wind_speed_10m: 'm/s', cloud_cover: '%', relative_humidity_2m: '%', pressure_msl: 'hPa' },
      hourly: { time: [1797688800], temperature_2m: [3], apparent_temperature: [2],
        precipitation: [0], wind_speed_10m: [1], cloud_cover: [30], relative_humidity_2m: [80], pressure_msl: [1000] }
    }, { headers: { 'x-weather-source-fetched-at': '2026-12-19T13:45:00Z' } });
  };
  const client = createOpenMeteoForecastClient('metno_nordic', 'Model', fetchImpl, Date.now, cache);
  const city = { lat: 56, lon: 10 };
  assert.equal((await client(city)).retrievedAt, '2026-12-19T13:45:00Z');
  assert.equal((await client(city)).retrievedAt, '2026-12-19T13:45:00Z');
  assert.equal(calls, 2);
});
