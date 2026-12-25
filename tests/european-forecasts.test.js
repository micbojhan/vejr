import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { cities } from '../src/lib/cities.js';
import { createDmiSiteCache } from '../src/lib/server/dmi-site-cache.js';
import { createEuropeanForecasts } from '../src/lib/server/european-forecasts.js';
import { GET } from '../src/routes/api/european-forecasts/+server.js';

const units = { time: 'unixtime', temperature_2m: '°C', apparent_temperature: '°C', precipitation: 'mm', wind_speed_10m: 'm/s', cloud_cover: '%', relative_humidity_2m: '%', pressure_msl: 'hPa' };
const hourly = {
  time: [1797688800, 1797692400], temperature_2m: [3, 4], apparent_temperature: [1, 2],
  precipitation: [0.2, 0.8], wind_speed_10m: [2, 3], cloud_cover: [70, 80],
  relative_humidity_2m: [60, 65], pressure_msl: [1000, 1001]
};

async function directory(t) {
  const dir = await mkdtemp(path.resolve('.env.european-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('henter modeller og deler vedvarende cache pr. model og by', async (t) => {
  const dir = await directory(t);
  let now = Date.parse('2026-12-19T14:00:00Z');
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(url);
    return new Response(JSON.stringify({ hourly_units: units, hourly }));
  };
  const client = () => createEuropeanForecasts({
    fetchImpl, now: () => now, cache: createDmiSiteCache({ directory: dir, now: () => now })
  });
  const first = client();
  const [knmi, sameKnmi, ukmo, ecmwf] = await Promise.all([
    first.fetchKnmiForecast(cities.aarhus),
    first.fetchKnmiForecast(cities.aarhus),
    first.fetchUkmoForecast(cities.aarhus),
    first.fetchEcmwfForecast(cities.aarhus)
  ]);
  assert.deepEqual(knmi, sameKnmi);
  assert.equal(knmi.points[0].precipitation, 0.8);
  assert.equal(ukmo.points[1].precipitation, null);
  assert.equal(ecmwf.points[0].temperature, 3);
  assert.deepEqual(urls.map((url) => url.searchParams.get('models')).sort(),
    ['ecmwf_ifs', 'knmi_harmonie_arome_europe', 'ukmo_global_deterministic_10km']);
  assert.ok(urls.every((url) => url.searchParams.get('forecast_days') ===
    (url.searchParams.get('models') === 'ecmwf_ifs' ? '15' : '16')));
  assert.ok(urls.every((url) => url.searchParams.get('daily').split(',').includes('temperature_2m_max')));
  assert.ok(urls.every((url) => url.searchParams.get('daily').split(',').includes('precipitation_sum')));
  assert.ok(urls.every((url) => url.searchParams.get('latitude') === String(cities.aarhus.lat)));
  now += 1_799_999;
  await client().fetchKnmiForecast(cities.aarhus);
  await client().fetchEcmwfForecast(cities.aarhus);
  assert.equal(urls.length, 3);
  await client().fetchKnmiForecast(cities.silkeborg);
  assert.equal(urls.length, 4);
  now++;
  await client().fetchKnmiForecast(cities.aarhus);
  assert.equal(urls.length, 5);
});

test('fejl caches i 30 minutter uden at påvirke den anden model', async (t) => {
  const dir = await directory(t);
  let now = Date.parse('2026-12-19T14:00:00Z');
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(url);
    if (url.searchParams.get('models') === 'knmi_harmonie_arome_europe') return new Response('', { status: 503 });
    return new Response(JSON.stringify({ hourly_units: units, hourly }));
  };
  const client = () => createEuropeanForecasts({
    fetchImpl, now: () => now, cache: createDmiSiteCache({ directory: dir, now: () => now })
  });
  await assert.rejects(client().fetchKnmiForecast(cities.aarhus), /503/);
  await assert.rejects(client().fetchKnmiForecast(cities.aarhus), /503/);
  assert.equal((await client().fetchUkmoForecast(cities.aarhus)).points.length, 2);
  assert.equal((await client().fetchEcmwfForecast(cities.aarhus)).points.length, 2);
  assert.equal(urls.length, 3);
  now += 1_800_000;
  await assert.rejects(client().fetchKnmiForecast(cities.aarhus), /503/);
  assert.equal(urls.length, 4);
});

test('afviser ukendte og gentagne byer uden upstream-kald', async () => {
  for (const search of ['?city=unknown', '?city=aarhus&city=aarhus', '?city=__proto__']) {
    const response = await GET({ url: new URL(`http://localhost/${search}`) });
    assert.equal(response.status, 400);
    assert.equal(response.headers.get('cache-control'), 'no-store');
  }
});
