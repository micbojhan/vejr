import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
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
  const noRegionalForecast = parseDmiSiteLocation({ ...location, regionalForecast: {} });
  assert.equal(noRegionalForecast.regionalForecast, null);
  assert.equal(noRegionalForecast.sun.length, 1);
  assert.throws(() => parseDmiSiteLocation({ ...location, sun: [{}] }), /sun/);
  assert.throws(() => parseDmiSiteLocation({ ...location, regionalForecast: { headline: 'Incomplete' } }), /regional forecast/);
  assert.deepEqual(parseDmiSiteWarnings({ warnings: [] }), { warnings: [] });
  assert.throws(() => parseDmiSiteWarnings({}), /warnings/);
  assert.throws(() => parseDmiSiteWarnings({ warnings: [{}] }), /warnings/);
  assert.throws(() => parseDmiSiteWarnings({ warnings: 'none' }), /warnings/);
  assert.equal(parseDmiSiteSeaLevel(sea('obs'), 'obs').values[0].value, 12);
  assert.throws(() => parseDmiSiteSeaLevel(sea('fcst'), 'obs'), /schema/);
  assert.throws(() => parseDmiSiteSeaLevel([{ ...sea('obs')[0], stationId: '1' }], 'obs'), /schema/);
});

test('selective DMI resources request only the chosen upstream endpoint', async () => {
  const calls = [];
  const cache = async (key, load) => {
    calls.push(key);
    return { data: await load({ setRequestUrl() {} }), retrievedAt: '2026-03-29T00:00:00Z' };
  };
  const client = createDmiSiteClient({ cache, fetchImpl: async (url) => {
    const body = url.includes('datatype=obs') ? sea('obs') : url.includes('datatype=fcst') ? sea('fcst')
      : url.includes('cmd=llj') ? forecast : url.includes('varsler') ? { warnings: [] } : location;
    return Response.json(body);
  } });
  for (const [resource, expected] of [['forecast', 'forecast-2624652'], ['location', 'location-2624652'],
    ['warnings', 'warnings-2624652'], ['sea-observations', 'sea-obs-22331'], ['sea-forecast', 'sea-fcst-22331']]) {
    calls.length = 0;
    const result = await client('aarhus', { resource });
    assert.deepEqual(calls, [expected]);
    if (resource.startsWith('sea-')) {
      const key = resource === 'sea-observations' ? 'observations' : 'forecast';
      assert.deepEqual(Object.keys(result.seaLevel.data).filter((name) => ['forecast', 'observations'].includes(name)), [key]);
    } else assert.deepEqual(Object.keys(result), [resource]);
  }
  await assert.rejects(client('silkeborg', { resource: 'sea-forecast' }), /only for Aarhus/);
  await assert.rejects(client('aarhus', { resource: 'unknown' }), /Unknown DMI resource/);
  for (const query of ['?city=aarhus&resource=unknown', '?city=aarhus&resource=forecast&resource=location',
    '?city=silkeborg&resource=sea-observations']) {
    assert.equal((await GET({ url: new URL(`http://localhost/${query}`) })).status, 400);
  }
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

test('different resources can be loaded independently', async (t) => {
  const dir = await directory(t);
  const cache = createDmiSiteCache({ directory: dir });
  let release;
  let started;
  const startedPromise = new Promise((resolve) => { started = resolve; });
  const blocked = new Promise((resolve) => { release = resolve; });
  const first = cache('first', async () => { started(); await blocked; return 'first'; });
  try {
    await startedPromise;
    const second = await Promise.race([
      cache('second', async () => 'second'),
      new Promise((_, reject) => setTimeout(() => reject(new Error('different resource was blocked')), 1000))
    ]);
    assert.equal(second.data, 'second');
  } finally {
    release();
    await first;
  }
});

test('persists provider throttling so callers can pause sibling image jobs', async (t) => {
  const dir = await directory(t);
  let now = Date.parse('2026-03-29T00:00:00Z');
  let calls = 0;
  const cache = createDmiSiteCache({ directory: dir, now: () => now });
  const throttledLoad = async (policy) => {
    calls++;
    policy.setMinimumDelay(1_200_000);
    const error = new Error('DMI HTTP 503');
    error.throttled = true;
    throw error;
  };
  assert.deepEqual(await cache('satellite', throttledLoad), {
    error: 'DMI HTTP 503', throttled: true
  });
  now += 600_000;
  const restarted = createDmiSiteCache({ directory: dir, now: () => now });
  assert.deepEqual(await restarted('satellite', throttledLoad), {
    error: 'DMI HTTP 503', throttled: true
  });
  assert.equal(calls, 1);
});

test('process exit releases the SQLite lock but an interrupted request still fails closed', async (t) => {
  const dir = await directory(t);
  const moduleUrl = new URL('../src/lib/server/dmi-site-cache.js', import.meta.url).href;
  const script = `import {createDmiSiteCache} from ${JSON.stringify(moduleUrl)};
    await createDmiSiteCache({directory:process.argv[1]})('interrupted', async () => process.exit(23));`;
  const code = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', script, dir], { stdio: 'ignore' });
    child.on('error', reject);
    child.on('close', resolve);
  });
  assert.equal(code, 23);
  const lock = new DatabaseSync(path.join(dir, 'interrupted.lock.sqlite'));
  try {
    lock.exec('BEGIN IMMEDIATE');
    lock.exec('ROLLBACK');
  } finally {
    lock.close();
  }
  let calls = 0;
  const cache = createDmiSiteCache({ directory: dir });
  await assert.rejects(cache('interrupted', async () => { calls++; }), /interrupted attempt with unknown deadlines/);
  assert.equal(calls, 0);
});

test('legacy lock directories remain blocked until an administrator investigates them', async (t) => {
  const dir = await directory(t);
  await mkdir(path.join(dir, 'legacy.lock'));
  const cache = createDmiSiteCache({ directory: dir });
  let calls = 0;
  await assert.rejects(cache('legacy', async () => { calls++; }), /legacy lock/);
  assert.equal(calls, 0);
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
  await assert.rejects(stat(path.join(dir, 'old.json')), { code: 'ENOENT' });
  const db = new DatabaseSync(path.join(dir, 'cache.sqlite'));
  try {
    assert.equal(JSON.parse(db.prepare('SELECT record_json FROM cache_entries WHERE cache_key = ?')
      .get('old').record_json).result.data.old, true);
  } finally { db.close(); }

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

test('migration and cleanup retain future deadlines across restart', async (t) => {
  const dir = await directory(t);
  const day = 24 * 60 * 60_000;
  let now = Date.parse('2026-03-29T00:00:00Z');
  const completedAt = now - 31 * day;
  const legacy = { version: 1, completedAt, notBefore: now + day, result: { data: 'legacy' } };
  await writeFile(path.join(dir, 'legacy.json'), JSON.stringify(legacy));
  let calls = 0;
  const cache = createDmiSiteCache({ directory: dir, now: () => now });
  assert.deepEqual(await cache('legacy', () => { calls++; }), legacy.result);
  await assert.rejects(stat(path.join(dir, 'legacy.json')), { code: 'ENOENT' });
  const db = new DatabaseSync(path.join(dir, 'cache.sqlite'));
  try {
    const insert = db.prepare('INSERT INTO cache_entries (cache_key, updated_at, record_json) VALUES (?, ?, ?)');
    insert.run('interval', completedAt, JSON.stringify({
      version: 1, completedAt, cacheInterval: 32 * day, result: { data: 'interval' }
    }));
    insert.run('interrupted', completedAt, JSON.stringify({ version: 1, inProgress: true }));
    insert.run('invalid', completedAt, JSON.stringify({ version: 1 }));
    await cache('other', async () => ({ ok: true }));
    for (const key of ['legacy', 'interval', 'interrupted', 'invalid']) {
      assert.ok(db.prepare('SELECT 1 FROM cache_entries WHERE cache_key = ?').get(key));
    }
    const restarted = createDmiSiteCache({ directory: dir, now: () => now });
    assert.deepEqual(await restarted('legacy', () => { calls++; }), legacy.result);
    assert.deepEqual(await restarted('interval', () => { calls++; }), { data: 'interval' });
    await assert.rejects(restarted('interrupted', () => { calls++; }), /interrupted/);
    await assert.rejects(restarted('invalid', () => { calls++; }), /invalid/);
    assert.equal(calls, 0);
    now += day;
    await restarted('after-deadline', async () => ({ ok: true }));
    for (const key of ['legacy', 'interval']) {
      assert.equal(db.prepare('SELECT 1 FROM cache_entries WHERE cache_key = ?').get(key), undefined);
    }
    for (const key of ['interrupted', 'invalid']) {
      assert.ok(db.prepare('SELECT 1 FROM cache_entries WHERE cache_key = ?').get(key));
    }
  } finally { db.close(); }
});

test('conflicting SQLite and legacy records fail closed without deleting either', async (t) => {
  const dir = await directory(t);
  const now = Date.parse('2026-03-29T00:00:00Z');
  const cache = createDmiSiteCache({ directory: dir, now: () => now });
  await cache('shared', async () => ({ value: 'sqlite' }));
  const legacy = { version: 1, completedAt: now, notBefore: now + 3_600_000, result: { data: 'legacy' } };
  const file = path.join(dir, 'shared.json');
  await writeFile(file, JSON.stringify(legacy));
  let calls = 0;
  await assert.rejects(cache('shared', () => { calls++; }), /conflicting/);
  const restarted = createDmiSiteCache({ directory: dir, now: () => now });
  await assert.rejects(restarted('shared', () => { calls++; }), /conflicting/);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), legacy);
  const db = new DatabaseSync(path.join(dir, 'cache.sqlite'));
  try {
    assert.equal(JSON.parse(db.prepare('SELECT record_json FROM cache_entries WHERE cache_key = ?')
      .get('shared').record_json).result.data.value, 'sqlite');
  } finally { db.close(); }
  assert.equal(calls, 0);
});

test('only identical legacy duplicates are removed; invalid legacy records remain', async (t) => {
  const dir = await directory(t);
  const now = Date.parse('2026-03-29T00:00:00Z');
  const cache = createDmiSiteCache({ directory: dir, now: () => now });
  const expected = await cache('shared', async () => ({ value: 'same' }));
  const db = new DatabaseSync(path.join(dir, 'cache.sqlite'));
  try {
    const stored = db.prepare('SELECT record_json FROM cache_entries WHERE cache_key = ?').get('shared').record_json;
    await writeFile(path.join(dir, 'shared.json'), stored);
    assert.deepEqual(await cache('shared', () => { throw new Error('unexpected request'); }), expected);
    await assert.rejects(stat(path.join(dir, 'shared.json')), { code: 'ENOENT' });
    const invalid = JSON.stringify({ version: 1, inProgress: true });
    await writeFile(path.join(dir, 'invalid.json'), invalid);
    await assert.rejects(cache('invalid', () => { throw new Error('unexpected request'); }), /interrupted/);
    assert.equal(await readFile(path.join(dir, 'invalid.json'), 'utf8'), invalid);
    assert.equal(db.prepare('SELECT 1 FROM cache_entries WHERE cache_key = ?').get('invalid'), undefined);
  } finally { db.close(); }
});

test('legacy file is retained if SQLite import cannot be verified', async (t) => {
  const dir = await directory(t);
  const now = Date.parse('2026-03-29T00:00:00Z');
  const cache = createDmiSiteCache({ directory: dir, now: () => now });
  await cache('seed', async () => ({ ok: true }));
  const db = new DatabaseSync(path.join(dir, 'cache.sqlite'));
  try {
    db.exec(`CREATE TRIGGER ignore_import BEFORE INSERT ON cache_entries
      WHEN NEW.cache_key = 'legacy' BEGIN SELECT RAISE(IGNORE); END`);
    const legacy = { version: 1, completedAt: now, result: { data: 'legacy' } };
    const file = path.join(dir, 'legacy.json');
    await writeFile(file, JSON.stringify(legacy));
    let calls = 0;
    await assert.rejects(cache('legacy', () => { calls++; }), /import could not be verified/);
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), legacy);
    assert.equal(db.prepare('SELECT 1 FROM cache_entries WHERE cache_key = ?').get('legacy'), undefined);
    assert.equal(calls, 0);
  } finally { db.close(); }
});

test('persists request URLs in SQLite, redacts credentials and prunes completed JSON after 30 days', async (t) => {
  const dir = await directory(t);
  let now = Date.parse('2026-03-29T00:00:00Z');
  const cache = createDmiSiteCache({ directory: dir, now: () => now });
  await cache('forecast', async (policy) => {
    policy.setRequestUrl('https://api.example.test/forecast?api_key=secret&offset=20');
    policy.setRequestUrl('https://api.example.test/forecast?api_key=secret&offset=40');
    return { complete: true };
  });
  const db = new DatabaseSync(path.join(dir, 'cache.sqlite'));
  try {
    const row = db.prepare('SELECT request_url, record_json FROM cache_entries WHERE cache_key = ?').get('forecast');
    assert.equal(row.request_url, 'https://api.example.test/forecast?api_key=%5BREDACTED%5D&offset=40');
    assert.equal(row.record_json.includes('secret'), false);
    const urls = db.prepare('SELECT request_url FROM cache_request_urls WHERE cache_key = ? ORDER BY request_url')
      .all('forecast').map(({ request_url }) => request_url);
    assert.deepEqual(urls, [
      'https://api.example.test/forecast?api_key=%5BREDACTED%5D&offset=20',
      'https://api.example.test/forecast?api_key=%5BREDACTED%5D&offset=40'
    ]);
    now += 30 * 24 * 60 * 60_000 + 1;
    await cache('new-resource', async () => ({ fresh: true }));
    assert.equal(db.prepare('SELECT 1 FROM cache_entries WHERE cache_key = ?').get('forecast'), undefined);
  } finally { db.close(); }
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
