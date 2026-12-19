import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createDmiSiteCache } from '../src/lib/server/dmi-site-cache.js';
import { createDmiSiteClient, parseDmiSiteForecast, parseDmiSiteLocation, parseDmiSiteSeaLevel, parseDmiSiteWarnings } from '../src/lib/server/dmi-site.js';
import { GET } from '../src/routes/api/dmi-site/+server.js';

async function directory(t) {
  const dir = await mkdtemp(path.resolve('.env.dmi-site-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

const forecast = {
  id: '2624652', timezone: 'Europe/Copenhagen',
  timeserie: [
    { localTimeIso: '2026-03-29T01:00:00+01:00', temp: 4, precip1: 0.1, pressure: 1013 },
    { localTimeIso: '2026-03-29T03:00:00+02:00', temp: 5, precip1: 0.2, windSpeed: 3 },
    { localTimeIso: '2026-03-29T05:00:00+02:00', temp: 6, precip1: 0.3 },
    { localTimeIso: '2026-03-29T06:00:00+02:00', temp: null, precip1: 0 },
    { localTimeIso: '2026-03-29T07:00:00', temp: 12, precip1: 9 },
    { localTimeIso: '2026-03-29T08:00:00+02:00', temp: 8, precip1: 2 }
  ]
};
const location = {
  regionalForecast: { area: 'Example', headline: 'Example', date: 'Example', valid: 'Example', weatherForecast: 'Example' },
  sun: [{ date: '2026-03-29', localSunUp: '2026-03-29T06:00:00+02:00', localSunDown: '2026-03-29T19:00:00+02:00', dayLengthSeconds: 46800 }],
  offshoreForecast: { private: 'unused' }
};
const sea = (type) => [{
  stationId: '22331', dataType: type === 'obs' ? 'observationdata' : 'model data for arima and dkss',
  generatedTime: '2026-03-29T01:00:00Z', values: [{ time: '2026-03-29T01:00:00Z', value: 12, tide: 3 }]
}];

test('shifts preceding-hour precipitation only over consecutive one-hour instants', () => {
  const points = parseDmiSiteForecast(forecast, '2624652').points;
  assert.deepEqual(points.map((p) => p.precipitation), [0.2, null, 0, null, null]);
  assert.equal(points[0].cloudCover, null);
  assert.equal(points[0].apparentTemperature, null);
  assert.equal(points[0].pressure, null);
  assert.equal(points[3].temperature, null);
  assert.throws(() => parseDmiSiteForecast({ ...forecast, timezone: 'Not/AZone' }, '2624652'), /timezone/);
  assert.throws(() => parseDmiSiteForecast({ ...forecast, id: 'wrong' }, '2624652'), /schema/);
  assert.throws(() => parseDmiSiteForecast({ ...forecast, timeserie: [{ localTimeIso: '2026-02-31T01:00:00Z', temp: 2 }] }, '2624652'), /no usable/);
  assert.throws(() => parseDmiSiteForecast({ ...forecast, timeserie: [{ localTimeIso: '2026-01-01T01:00:00Z', temp: '2' }] }, '2624652'), /no usable/);
  assert.throws(() => parseDmiSiteForecast({ ...forecast, timeserie: [forecast.timeserie[1], forecast.timeserie[0]] }, '2624652'), /time order/);
});

test('validates location, warning, and sea-level schemas', () => {
  assert.deepEqual(Object.keys(parseDmiSiteLocation(location)), ['regionalForecast', 'sun']);
  assert.throws(() => parseDmiSiteLocation({ ...location, sun: [{}] }), /sun/);
  assert.throws(() => parseDmiSiteLocation({ ...location, regionalForecast: {} }), /schema/);
  assert.deepEqual(parseDmiSiteWarnings({ warnings: [] }), { warnings: [] });
  assert.throws(() => parseDmiSiteWarnings({}), /warnings/);
  assert.throws(() => parseDmiSiteWarnings({ warnings: [{}] }), /warnings/);
  assert.throws(() => parseDmiSiteWarnings({ warnings: 'none' }), /warnings/);
  assert.equal(parseDmiSiteSeaLevel(sea('obs'), 'obs').values[0].value, 12);
  assert.throws(() => parseDmiSiteSeaLevel(sea('fcst'), 'obs'), /schema/);
  assert.throws(() => parseDmiSiteSeaLevel([{ ...sea('obs')[0], stationId: '1' }], 'obs'), /schema/);
});

test('joins concurrent requests, persists successes and failures, and respects exact interval', async (t) => {
  const dir = await directory(t);
  let now = Date.parse('2026-03-29T00:00:00Z');
  let calls = 0;
  const load = async () => { calls++; await new Promise((resolve) => setTimeout(resolve, 20)); return { value: calls }; };
  const cache = createDmiSiteCache({ directory: dir, now: () => now });
  const [a, b] = await Promise.all([cache('one', load), cache('one', load)]);
  assert.deepEqual(a, b);
  assert.equal(calls, 1);
  const restarted = createDmiSiteCache({ directory: dir, now: () => now });
  assert.deepEqual(await restarted('one', load), a);
  now += 599_999;
  assert.deepEqual(await restarted('one', load), a);
  now++;
  assert.equal((await restarted('one', load)).data.value, 2);
  assert.equal((await restarted('two', load)).data.value, 3);
  let failures = 0;
  const fail = async () => { failures++; throw new Error('synthetic failure'); };
  assert.deepEqual(await cache('failure', fail), { error: 'synthetic failure' });
  assert.deepEqual(await restarted('failure', fail), { error: 'synthetic failure' });
  assert.equal(failures, 1);
  now += 600_000;
  await restarted('failure', fail);
  assert.equal(failures, 2);
});

test('two server processes serialize access to the same persistent cache', async (t) => {
  const dir = await directory(t);
  const counter = path.join(dir, 'calls');
  const moduleUrl = new URL('../src/lib/server/dmi-site-cache.js', import.meta.url).href;
  const script = `import {createDmiSiteCache} from ${JSON.stringify(moduleUrl)};
    import {appendFile} from 'node:fs/promises';
    const cache = createDmiSiteCache({directory:process.argv[1]});
    const value = await cache('shared', async () => {
      await appendFile(process.argv[2], 'x'); await new Promise(r=>setTimeout(r,300)); return {ok:true};
    });
    if (!value.data?.ok) process.exit(1);`;
  const run = () => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', script, dir, counter]);
    let stderr = '';
    child.stderr.on('data', (data) => { stderr += data; });
    child.on('error', reject);
    child.on('close', (code) => code === 0 ? resolve() : reject(new Error(stderr)));
  });
  await Promise.all([run(), run()]);
  assert.equal(await readFile(counter, 'utf8'), 'x');
});

test('corrupt cache fails closed instead of retrying', async (t) => {
  const dir = await directory(t);
  await writeFile(path.join(dir, 'broken.json'), '{');
  const cache = createDmiSiteCache({ directory: dir });
  let calls = 0;
  await assert.rejects(cache('broken', async () => { calls++; }), /unreadable/);
  assert.equal(calls, 0);
});

test('old cache records remain readable and extended expiry survives failure and restart', async (t) => {
  const dir = await directory(t);
  let now = Date.parse('2026-03-29T00:00:00Z');
  const result = { data: { old: true }, retrievedAt: new Date(now).toISOString() };
  await writeFile(path.join(dir, 'old.json'), JSON.stringify({ version: 1, completedAt: now, result }));
  const cache = createDmiSiteCache({ directory: dir, now: () => now });
  let calls = 0;
  assert.deepEqual(await cache('old', () => { calls++; }), result);
  assert.equal(calls, 0);

  const fail = async (policy) => {
    calls++;
    policy.setMinimumDelay(1_200_000);
    throw new Error('failure');
  };
  assert.deepEqual(await cache('failure', fail), { error: 'failure' });
  now += 1_199_999;
  const restarted = createDmiSiteCache({ directory: dir, now: () => now });
  await restarted('failure', fail);
  assert.equal(calls, 1);
  now++;
  await restarted('failure', fail);
  assert.equal(calls, 2);
});

test('client isolates sections and cities and reports partial failures', async (t) => {
  const dir = await directory(t);
  const requests = [];
  const fetchImpl = async (input) => {
    const url = new URL(input);
    requests.push(url);
    if (url.pathname.includes('/varsler/')) return new Response(JSON.stringify({ malformed: [] }));
    if (url.pathname.includes('/rest/json/')) return new Response(JSON.stringify(location));
    if (url.searchParams.get('cmd') === 'llj') return new Response(JSON.stringify({ ...forecast, id: url.searchParams.get('id') }));
    if (url.searchParams.get('datatype') === 'obs') return new Response('unavailable', { status: 503 });
    return new Response(JSON.stringify(sea('fcst')));
  };
  const cache = createDmiSiteCache({ directory: dir });
  const client = createDmiSiteClient({ fetchImpl, cache });
  const result = await client('aarhus');
  assert.ok(result.forecast.data.points.length);
  assert.deepEqual(Object.keys(result.location.data), ['regionalForecast', 'sun']);
  assert.match(result.warnings.error, /schema/);
  assert.match(result.seaLevel.data.observations.error, /503/);
  assert.ok(result.seaLevel.data.forecast.retrievedAt);
  assert.equal(result.seaLevel.data.station, 'Aarhus Harbour');
  assert.equal(requests.length, 5);
  await client('aarhus');
  assert.equal(requests.length, 5);
  const other = await client('silkeborg');
  assert.match(other.seaLevel.error, /only/);
  assert.equal(requests.length, 8);
  await assert.rejects(client('__proto__'), /Unknown city/);
  assert.ok(requests.every((url) => url.origin === 'https://www.dmi.dk'));
});

test('does not expose unverified pressure from older cached forecasts', async () => {
  const cache = async (key) => key.startsWith('forecast-')
    ? { data: { points: [{ temperature: 4, pressure: 1013 }] }, retrievedAt: '2026-03-29T00:00:00Z' }
    : { error: 'unavailable' };
  const client = createDmiSiteClient({ cache });
  const result = await client('silkeborg');
  assert.equal(result.forecast.data.points[0].temperature, 4);
  assert.equal(result.forecast.data.points[0].pressure, null);
});

test('forecast-only collection avoids requests for unrelated DMI sections', async () => {
  const keys = [];
  const client = createDmiSiteClient({
    cache: async (key) => {
      keys.push(key);
      return { data: { points: [{ temperature: 4, pressure: 1013 }] } };
    }
  });
  const result = await client('aarhus', { forecastOnly: true });
  assert.deepEqual(keys, ['forecast-2624652']);
  assert.equal(result.forecast.data.points[0].pressure, null);
});

test('route rejects unknown and repeated city IDs without calling upstream', async () => {
  for (const search of ['?city=unknown', '?city=aarhus&city=aarhus', '?city=__proto__']) {
    const response = await GET({ url: new URL(`http://localhost/${search}`) });
    assert.equal(response.status, 400);
    assert.equal(response.headers.get('cache-control'), 'no-store');
  }
});
