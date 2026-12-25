import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createDmiSiteCache } from '../src/lib/server/dmi-site-cache.js';
import { createRawWeatherHistory } from '../src/lib/server/raw-weather-history.js';
import { createArchivedWeatherFetch, runWithLiveWeather } from '../src/lib/server/raw-weather-fetch.js';
import { createYrSiteClient, parseYrSiteForecast, projectYrSiteForecast, parseYrSiteWarnings, parseYrSiteLocation, parseYrSiteCelestial } from '../src/lib/server/yr-site.js';
import { GET } from '../src/routes/api/yr-site/+server.js';

async function directory(t) {
  const dir = await mkdtemp(path.resolve('.env.yr-site-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
const forecast = {
  status: { code: 'Ok' },
  shortIntervals: [{ start: '2026-12-20T01:00:00+01:00', end: '2026-12-20T02:00:00+01:00', temperature: { value: 5 } }],
  longIntervals: [], dayIntervals: []
};
const afterHold = () => Date.parse('2026-12-20T00:00:00Z');
const warnings = { warnings: [], status: { code: 'Ok' } };
const location = (id) => ({ id: `2-${id}`, name: 'Example', position: { lat: 56, lon: 10 }, timeZone: 'Europe/Copenhagen' });
const celestial = { days: [{ date: '2026-12-20T00:00:00+01:00', sun: { events: [{}] }, moon: { events: [] } }] };

test('only an observed empty warning array is interpreted', () => {
  assert.deepEqual(parseYrSiteWarnings(warnings), { warnings: [] });
  for (const payload of [null, [], {}, { warnings: [] }, { ...warnings, warnings: [{}] }, { ...warnings, status: { code: 'Error' } }]) {
    assert.throws(() => parseYrSiteWarnings(payload), /not verified/);
  }
});

test('location and celestial expose only evidenced fields', () => {
  assert.deepEqual(parseYrSiteLocation(location('2624652'), '2624652'), location('2624652'));
  assert.throws(() => parseYrSiteLocation(location('1'), '2624652'), /schema/);
  assert.throws(() => parseYrSiteLocation({ ...location('1'), timeZone: 'bad' }, '1'), /timezone/);
  assert.deepEqual(parseYrSiteCelestial(celestial), {
    days: [{ date: '2026-12-20', sun: null, moon: null }]
  });
  assert.deepEqual(parseYrSiteCelestial({
    sun: { events: [
      { type: 'sunrise', time: '2026-12-20T08:50:00+01:00' },
      { type: 'sunset', time: '2026-12-20T15:45:00+01:00' },
      { type: 'sunrise', time: '<img src=x onerror=alert(1)>' },
      { type: 'max', time: '2026-12-20T12:00:00+01:00' }
    ] },
    moon: { events: [{ type: 'moonrise', time: '2026-12-20T12:20:00+01:00' }] }
  }), {
    days: [{
      date: '2026-12-20',
      sun: { sunrise: '2026-12-20T08:50:00+01:00', sunset: '2026-12-20T15:45:00+01:00' },
      moon: { moonrise: '2026-12-20T12:20:00+01:00', moonset: null }
    }]
  });
  assert.throws(() => parseYrSiteCelestial({ days: [{}] }), /schema/);
  assert.throws(() => parseYrSiteCelestial({ days: [{ date: '2026-02-31T00:00:00Z' }] }), /schema/);
});

test('forecast is structurally checked without interpreting its fields', () => {
  assert.deepEqual(parseYrSiteForecast(forecast), forecast);
  for (const payload of [null, [], {}, { ...forecast, shortIntervals: [null] }]) {
    assert.throws(() => parseYrSiteForecast(payload), /schema/);
  }
});

test('selective Yr resources isolate upstream requests and celestial archive reads', async () => {
  const calls = [];
  const archiveCalls = [];
  const cache = async (key, load) => {
    calls.push(key);
    return { data: await load({ setRequestUrl() {} }), retrievedAt: '2026-12-20T00:00:00Z' };
  };
  const client = createYrSiteClient({ cache, now: afterHold, fetchImpl: async (url) =>
    Response.json(url.includes('/forecast') ? forecast : url.includes('/warnings') ? warnings : location('2624652')),
    archive: { latest: async ({ resource }) => {
      archiveCalls.push(resource);
      return resource === 'celestial' ? { fetchedAt: '2026-12-20T00:00:00Z', payloadJson: JSON.stringify(celestial) } : null;
    } }
  });
  for (const resource of ['forecast', 'location', 'warnings']) {
    calls.length = 0;
    const result = await client('aarhus', { resource });
    assert.deepEqual(calls, [`${resource}-2624652`]);
    assert.deepEqual(Object.keys(result), [resource]);
    assert.deepEqual(archiveCalls, []);
  }
  calls.length = 0;
  const result = await client('aarhus', { resource: 'celestial' });
  assert.deepEqual(calls, []);
  assert.deepEqual(archiveCalls, ['celestial', 'celestial-single-day']);
  assert.ok(result.celestial.data);
  assert.equal(result.celestial.retrievedAt, undefined);
  await assert.rejects(client('aarhus', { resource: 'unknown' }), /Unknown Yr resource/);
  for (const query of ['?city=aarhus&resource=unknown', '?city=aarhus&resource=forecast&resource=warnings']) {
    assert.equal((await GET({ url: new URL(`http://localhost/${query}`) })).status, 400);
  }
});

test('projects only valid hourly intervals and never fabricates missing values', () => {
  const rows = [
    { start: '2026-03-29T01:00:00+01:00', end: '2026-03-29T03:00:00+02:00',
      temperature: { value: 0 }, precipitation: { value: 0.3 }, wind: { speed: 5 }, pressure: { value: 1013 } },
    { start: '2026-03-29T03:00:00+02:00', end: '2026-03-29T05:00:00+02:00', temperature: { value: 99 } },
    { start: '2026-03-29T05:00:00+02:00', end: '2026-03-29T06:00:00+02:00',
      temperature: { value: '2' }, precipitation: { value: -1 }, wind: { speed: 3 }, unknown: 9 },
    { start: '2026-03-29T06:00:00+02:00', end: '2026-03-29T07:00:00+02:00', unknown: 1 },
    { start: '2026-03-29T06:30:00+02:00', end: '2026-03-29T07:30:00+02:00', temperature: { value: 1 } },
    { start: '2026-02-31T00:00:00Z', end: '2026-02-31T01:00:00Z', temperature: { value: 1 } },
    { start: '2026-03-29T07:00:00', end: '2026-03-29T08:00:00', temperature: { value: 1 } }
  ];
  const result = projectYrSiteForecast({ ...forecast, shortIntervals: rows });
  assert.deepEqual(result.points, [
    { time: rows[0].start, temperature: 0, precipitation: 0.3, windSpeed: 5 },
    { time: rows[2].start, temperature: null, precipitation: null, windSpeed: 3 }
  ]);
  assert.equal(result.precipitationInterval, 'following-hour');
  assert.match(result.caveat, /ikke officielt dokumenteret/);
  assert.throws(() => projectYrSiteForecast({ ...forecast, shortIntervals: [rows[1], rows[3]] }), /no valid/);
  assert.throws(() => projectYrSiteForecast({ ...forecast, shortIntervals: [rows[2], rows[0]] }), /time order/);
  assert.throws(() => projectYrSiteForecast({ ...forecast, status: { code: 'Error' } }), /schema/);
});

test('client isolates unknown sections, known cities, and concurrent requests', async (t) => {
  const dir = await directory(t);
  const requests = [];
  const cache = createDmiSiteCache({ directory: dir });
  const fetchImpl = async (url) => {
    requests.push(url);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const id = /locations\/2-(\d+)/.exec(url)[1];
    const body = url.includes('/forecast') ? forecast
      : url.includes('/warnings') ? warnings
      : url.includes('/celestialeventsmultipledays') ? celestial : location(id);
    return new Response(JSON.stringify(body));
  };
  const archive = {
    latest: async ({ resource }) => resource === 'celestial'
      ? { fetchedAt: '2026-12-20T00:00:00Z', payloadJson: JSON.stringify(celestial) }
      : null
  };
  const client = createYrSiteClient({ cache, fetchImpl, archive, now: afterHold });
  const [a, b] = await Promise.all([client('aarhus'), client('aarhus')]);
  assert.deepEqual(a, b);
  assert.deepEqual(a.warnings.data, { warnings: [] });
  assert.ok(a.warnings.retrievedAt);
  assert.deepEqual(a.forecast.data.points, [
    { time: forecast.shortIntervals[0].start, temperature: 5, precipitation: null, windSpeed: null }
  ]);
  assert.equal(a.location.data.id, '2-2624652');
  assert.equal(a.celestial.data.days[0].sun, null);
  assert.deepEqual(requests.sort(), [
    'https://www.yr.no/api/v0/locations/2-2624652/forecast',
    'https://www.yr.no/api/v0/locations/2-2624652/warnings?language=nb',
    'https://www.yr.no/api/v0/locations/2-2624652?language=nb'
  ]);
  const db = new DatabaseSync(path.join(dir, 'cache.sqlite'));
  try {
    const stored = JSON.parse(db.prepare('SELECT record_json FROM cache_entries WHERE cache_key = ?')
      .get('forecast-2624652').record_json);
    assert.deepEqual(stored.result.data, forecast);
  } finally { db.close(); }
  assert.ok(a.forecast.retrievedAt);
  await client('silkeborg');
  assert.ok(requests.some((url) => url.includes('2-2614030/warnings')));
  await assert.rejects(client('__proto__'), /Unknown city/);
});

test('celestial times merge saved SQLite responses without a celestial upstream request', async (t) => {
  const dir = await directory(t);
  const archive = createRawWeatherHistory({ directory: dir });
  await archive.save({
    source: 'yr', resource: 'celestial', city: 'aarhus', fetchedAt: '2026-12-20T00:00:00Z',
    payload: { days: [
      { date: '2026-12-20T00:00:00+01:00', sun: { events: [
        { type: 'sunrise', time: '2026-12-20T08:50:00+01:00' },
        { type: 'sunset', time: '2026-12-20T15:45:00+01:00' }
      ] }, moon: { events: [{ type: 'moonrise', time: '2026-12-20T12:20:00+01:00' }] } },
      { date: '2026-12-21T00:00:00+01:00', sun: { events: [] }, moon: { events: [] } }
    ] }
  });
  await archive.save({
    source: 'yr', resource: 'celestial-single-day', city: 'aarhus', fetchedAt: '2026-12-20T01:00:00Z',
    payload: {
      sun: { events: [{ type: 'sunrise', time: '2026-12-20T08:51:00+01:00' }] },
      moon: { events: [{ type: 'moonset', time: '2026-12-20T02:00:00+01:00' }] }
    }
  });
  const requests = [];
  const cache = async (key, load) => ({ data: await load({ setMinimumDelay() {}, setExpiresAt() {} }), retrievedAt: '2026-12-20T02:00:00Z' });
  const client = createYrSiteClient({
    archive,
    cache,
    now: afterHold,
    fetchImpl: async (url) => {
      requests.push(url);
      const body = url.includes('/forecast') ? forecast : url.includes('/warnings') ? warnings : location('2624652');
      return new Response(JSON.stringify(body));
    }
  });
  const result = await client('aarhus');
  assert.deepEqual(result.celestial.data.days, [
    {
      date: '2026-12-20',
      sun: {
        sunrise: { time: '2026-12-20T08:51:00+01:00', retrievedAt: '2026-12-20T01:00:00Z', source: 'celestial-single-day' },
        sunset: { time: '2026-12-20T15:45:00+01:00', retrievedAt: '2026-12-20T00:00:00Z', source: 'celestial' }
      },
      moon: {
        moonrise: { time: '2026-12-20T12:20:00+01:00', retrievedAt: '2026-12-20T00:00:00Z', source: 'celestial' },
        moonset: { time: '2026-12-20T02:00:00+01:00', retrievedAt: '2026-12-20T01:00:00Z', source: 'celestial-single-day' }
      }
    },
    { date: '2026-12-21', sun: null, moon: null }
  ]);
  assert.equal(result.celestial.retrievedAt, undefined);
  assert.equal(requests.some((url) => url.includes('celestial')), false);
});

test('celestial grouping uses the city timezone and rejects events outside their declared local day', () => {
  const parsed = parseYrSiteCelestial({
    days: [{
      date: '2026-03-29T00:00:00+01:00',
      sun: { events: [
        { type: 'sunrise', time: '2026-03-29T01:30:00Z' },
        { type: 'sunset', time: '2026-03-29T23:30:00Z' }
      ] },
      moon: { events: [{ type: 'moonrise', time: '2026-03-28T23:30:00Z' }] }
    }]
  }, 'Europe/Copenhagen');
  assert.deepEqual(parsed.days, [{
    date: '2026-03-29',
    sun: { sunrise: '2026-03-29T01:30:00Z', sunset: null },
    moon: { moonrise: '2026-03-28T23:30:00Z', moonset: null }
  }]);
  const single = parseYrSiteCelestial({
    sun: { events: [{ type: 'sunrise', time: '2026-12-19T22:30:00Z' }] },
    moon: { events: [] }
  }, 'Africa/Cairo');
  assert.equal(single.days[0].date, '2026-12-20');
});

test('collector live context fetches and archives celestial data through the existing cache', async (t) => {
  const dir = await directory(t);
  const archive = createRawWeatherHistory({ directory: dir });
  let now = afterHold();
  const calls = [];
  const fetchImpl = createArchivedWeatherFetch({
    archive, now: () => now,
    fetchImpl: async (url) => {
      calls.push(url);
      const body = url.includes('/forecast') ? forecast : url.includes('/warnings') ? warnings
        : url.includes('/celestialeventsmultipledays') ? celestial : location('2624652');
      return Response.json(body);
    }
  });
  const client = createYrSiteClient({
    archive, fetchImpl, now: () => now,
    cache: createDmiSiteCache({ directory: dir, now: () => now })
  });
  await runWithLiveWeather(() => client('aarhus'));
  await runWithLiveWeather(() => client('aarhus'));
  assert.equal(calls.filter((url) => url.includes('celestialeventsmultipledays')).length, 1);
  assert.deepEqual(JSON.parse((await archive.latest({ source: 'yr', resource: 'celestial', city: 'aarhus' })).payloadJson), celestial);
  await client('aarhus');
  assert.equal(calls.filter((url) => url.includes('celestialeventsmultipledays')).length, 1);
  now += 600_000;
  await runWithLiveWeather(() => client('aarhus', { forecastOnly: true }));
  assert.equal(calls.filter((url) => url.includes('celestialeventsmultipledays')).length, 1);
});

test('archive database and JSON failures are logged and surfaced instead of silently falling back', async () => {
  const original = console.error;
  const logs = [];
  console.error = (...args) => logs.push(args);
  try {
    for (const fail of ['database', 'json', 'schema']) {
      const client = createYrSiteClient({
        now: afterHold,
        cache: async () => ({ error: 'unrelated' }),
        archive: { latest: async ({ resource }) => {
          if (resource === 'celestial') return { fetchedAt: '2026-12-20T00:00:00Z', payloadJson: JSON.stringify(celestial) };
          if (fail === 'database') throw new Error('database failed');
          return { fetchedAt: '2026-12-20T00:00:00Z', payloadJson: fail === 'json' ? '{' : '{}' };
        } }
      });
      const result = await client('aarhus');
      assert.match(result.celestial.error, /ikke læses eller fortolkes/);
      assert.equal(result.celestial.data, undefined);
    }
    assert.equal(logs.length, 3);
    assert.ok(logs.every(([message]) => message.includes('celestial-single-day')));
  } finally {
    console.error = original;
  }
});

test('invalid forecast projection remains an error without retrying the cached raw response', async (t) => {
  const dir = await directory(t);
  let forecastCalls = 0;
  const client = createYrSiteClient({
    now: afterHold,
    cache: createDmiSiteCache({ directory: dir }),
    fetchImpl: async (url) => {
      if (url.includes('/forecast')) {
        forecastCalls++;
        return new Response(JSON.stringify({ ...forecast, shortIntervals: [] }));
      }
      return new Response('{}', { status: 503 });
    }
  });
  assert.match((await client('aarhus')).forecast.error, /no valid hourly points/);
  assert.match((await client('aarhus')).forecast.error, /no valid hourly points/);
  assert.equal(forecastCalls, 1);
});

test('forecast-only collection avoids requests for unrelated Yr sections', async () => {
  const keys = [];
  const client = createYrSiteClient({
    now: afterHold,
    cache: async (key) => {
      keys.push(key);
      return { data: forecast };
    }
  });
  const result = await client('aarhus', { forecastOnly: true });
  assert.deepEqual(keys, ['forecast-2624652']);
  assert.equal(result.forecast.data.points[0].temperature, 5);
});

test('cache failure is logged and never triggers upstream requests', async () => {
  const original = console.error;
  const logs = [];
  const failure = new Error('synthetic cache failure');
  console.error = (...args) => logs.push(args);
  try {
    const client = createYrSiteClient({
      now: afterHold,
      cache: async () => { throw failure; },
      fetchImpl: () => { throw new Error('unexpected network call'); }
    });
    const result = await client('aarhus');
    assert.match(result.forecast.error, /cache unavailable/);
    assert.equal(logs.length, 3);
    assert.ok(logs.every((entry) => entry[1] === failure));
  } finally {
    console.error = original;
  }
});

test('response cache lifetime survives errors and restart and exceeds ten minutes', async (t) => {
  const dir = await directory(t);
  let now = afterHold();
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    return new Response('bad', { status: 503, headers: { 'cache-control': 'public, max-age=1200' } });
  };
  const client = () => createYrSiteClient({ fetchImpl, now: () => now, cache: createDmiSiteCache({ directory: dir, now: () => now }) });
  assert.match((await client()('aarhus')).warnings.error, /503/);
  now += 1_199_999;
  assert.match((await client()('aarhus')).warnings.error, /503/);
  assert.equal(calls, 3);
  now++;
  await client()('aarhus');
  assert.equal(calls, 6);
});

test('Expires and Date impose a conservative delay after completion', async (t) => {
  const dir = await directory(t);
  let now = afterHold();
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    return new Response('[]', { headers: {
      date: 'Sun, 20 Dec 2026 00:00:00 GMT',
      expires: 'Sun, 20 Dec 2026 00:20:00 GMT'
    } });
  };
  const client = createYrSiteClient({ fetchImpl, now: () => now, cache: createDmiSiteCache({ directory: dir, now: () => now }) });
  await client('aarhus');
  now += 1_199_999;
  await client('aarhus');
  assert.equal(calls, 3);
  now++;
  await client('aarhus');
  assert.equal(calls, 6);
});

test('the ten-minute minimum starts after failed response parsing completes', async (t) => {
  const dir = await directory(t);
  let now = afterHold();
  const start = now;
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    return {
      ok: true, headers: new Headers({ 'cache-control': 'max-age=9' }),
      json: async () => { now = Math.max(now, start + 10_000); throw new Error('invalid'); }
    };
  };
  const client = createYrSiteClient({ fetchImpl, now: () => now, cache: createDmiSiteCache({ directory: dir, now: () => now }) });
  assert.match((await client('aarhus')).warnings.error, /invalid JSON/);
  const completed = now;
  now = completed + 589_999;
  await client('aarhus');
  assert.equal(calls, 3);
  now = completed + 600_000;
  await client('aarhus');
  assert.equal(calls, 6);
});

test('earlier probes prevent requests during the initial hold', async () => {
  const client = createYrSiteClient({
    now: () => Date.parse('2026-12-19T16:09:59Z'),
    fetchImpl: () => { throw new Error('unexpected network call'); }
  });
  const result = await client('aarhus');
  assert.match(result.forecast.error, /afventer/);
  assert.match(result.warnings.error, /afventer/);
});

test('Aarhus probe response expiry postpones each resource separately', async () => {
  let now = Date.parse('2026-12-19T16:11:24Z');
  const keys = [];
  const client = createYrSiteClient({
    now: () => now,
    cache: async (key) => { keys.push(key); return { error: 'synthetic' }; }
  });
  await client('aarhus');
  assert.deepEqual(keys.splice(0), ['forecast-2624652']);
  now = Date.parse('2026-12-19T16:23:26Z');
  await client('aarhus');
  assert.deepEqual(keys.splice(0), ['forecast-2624652', 'warnings-2624652']);
  now = Date.parse('2026-12-19T17:13:14Z');
  await client('aarhus');
  assert.deepEqual(keys.splice(0), ['forecast-2624652', 'location-2624652', 'warnings-2624652']);
  now = Date.parse('2026-12-19T23:29:23Z');
  await client('aarhus');
  assert.equal(keys.length, 3);
});

test('route rejects unknown and repeated city IDs without upstream access', async () => {
  for (const search of ['?city=unknown', '?city=aarhus&city=aarhus', '?city=__proto__']) {
    const response = await GET({ url: new URL(`http://localhost/${search}`) });
    assert.equal(response.status, 400);
    assert.equal(response.headers.get('cache-control'), 'no-store');
  }
});
