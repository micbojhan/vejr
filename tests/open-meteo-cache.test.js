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

test('development requests reuse persistent SQLite forecasts across client instances', async (t) => {
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = 'development';
  t.after(() => {
    if (previous === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous;
  });
  const dir = await mkdtemp(path.join(os.tmpdir(), 'vejr-meteo-dev-'));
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
    });
  };
  const client = () => createOpenMeteoForecastClient('metno_nordic', 'Model', fetchImpl, () => now, createOpenMeteoCache(dir));
  const city = { lat: 56, lon: 10 };
  const first = await client()(city);
  assert.equal(first.retrievedAt, '2026-12-19T14:00:00.000Z');
  assert.deepEqual(await client()(city), first);
  assert.equal(calls, 1);
  now += 30 * 60_000;
  assert.equal((await client()(city)).retrievedAt, '2026-12-19T14:30:00.000Z');
  assert.equal(calls, 2);
});

test('a provider rate limit is shared across models and client restarts while fresh cached forecasts remain available', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'vejr-meteo-limit-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let now = Date.parse('2026-12-19T14:00:00Z');
  let calls = 0;
  const city = { lat: 56.1572, lon: 10.2108 };
  const fetchImpl = async () => {
    calls++;
    if (calls === 2) return new Response('', { status: 429, headers: { 'Retry-After': '7200' } });
    return Response.json({
      hourly_units: { time: 'unixtime', temperature_2m: '°C', apparent_temperature: '°C',
        precipitation: 'mm', wind_speed_10m: 'm/s', cloud_cover: '%', relative_humidity_2m: '%', pressure_msl: 'hPa' },
      hourly: { time: [1797688800], temperature_2m: [3], apparent_temperature: [2],
        precipitation: [0], wind_speed_10m: [1], cloud_cover: [30], relative_humidity_2m: [80], pressure_msl: [1000] }
    });
  };
  const icon = () => createIconClient(fetchImpl, () => now, createOpenMeteoCache(dir));
  const model = () => createOpenMeteoForecastClient('metno_nordic', 'Model', fetchImpl, () => now, createOpenMeteoCache(dir));
  const cached = await icon()(city);
  await assert.rejects(model()(city), /HTTP 429/);
  assert.deepEqual(await icon()(city), cached);
  await assert.rejects(icon()({ lat: 57, lon: 10 }), /rate-limit cooldown/);
  await assert.rejects(model()(city), /rate-limit cooldown/);
  assert.equal(calls, 2);
  now += 7_200_000;
  await model()(city);
  assert.equal(calls, 3);
});

test('repeated rate limits increase the persisted cooldown', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'vejr-meteo-limit-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const start = Date.parse('2026-12-19T14:00:00Z');
  createOpenMeteoCache(dir).recordRateLimit(start, null);
  createOpenMeteoCache(dir).assertAvailable(start + 3_600_000);
  createOpenMeteoCache(dir).recordRateLimit(start + 3_600_000, null);
  assert.throws(() => createOpenMeteoCache(dir).assertAvailable(start + 10_799_999), /rate-limit cooldown/);
  createOpenMeteoCache(dir).assertAvailable(start + 10_800_000);
});

test('a Retry-After HTTP date is respected across client restarts', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'vejr-meteo-limit-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const start = Date.parse('2026-12-19T14:00:00Z');
  createOpenMeteoCache(dir).recordRateLimit(start, 'Sat, 19 Dec 2026 18:00:00 GMT');
  assert.throws(() => createOpenMeteoCache(dir).assertAvailable(start + 14_399_999), /rate-limit cooldown/);
  createOpenMeteoCache(dir).assertAvailable(start + 14_400_000);
});

test('concurrent 429 responses do not multiply the cooldown', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'vejr-meteo-limit-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const start = Date.parse('2026-12-19T14:00:00Z');
  createOpenMeteoCache(dir).recordRateLimit(start, null);
  createOpenMeteoCache(dir).recordRateLimit(start + 1, null);
  assert.throws(() => createOpenMeteoCache(dir).assertAvailable(start + 3_600_000), /rate-limit cooldown/);
  createOpenMeteoCache(dir).assertAvailable(start + 3_600_001);
});

test('invalid Retry-After requires review and cannot be cleared by a concurrent rate-limit response', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'vejr-meteo-limit-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const start = Date.parse('2026-12-19T14:00:00Z');
  createOpenMeteoCache(dir).recordRateLimit(start, 'invalid');
  createOpenMeteoCache(dir).recordRateLimit(start + 1, '60');
  assert.throws(() => createOpenMeteoCache(dir).assertAvailable(start + 86_400_000), /Retry-After is invalid/);
});
