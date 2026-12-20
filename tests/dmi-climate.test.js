import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { createDmiSiteCache } from '../src/lib/server/dmi-site-cache.js';
import { createDmiClimateClient } from '../src/lib/server/dmi-climate.js';

async function setup(t, initial = '2026-12-20T12:34:56Z') {
  const directory = await mkdtemp(path.resolve('.env.dmi-climate-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let time = Date.parse(initial);
  const now = () => time;
  return {
    directory,
    now,
    setTime: (value) => { time = value; },
    cache: () => createDmiSiteCache({ directory, now })
  };
}

function feature(municipalityId, parameterId, overrides = {}) {
  return { type: 'Feature', properties: {
    municipalityId, parameterId, timeResolution: 'hour',
    from: '2026-12-20T10:00:00Z', to: '2026-12-20T11:00:00Z', value: 0,
    qcStatus: 'valid', created: '2026-12-20T11:05:00Z', calculatedAt: '2026-12-20T11:04:00.311000',
    ...overrides
  } };
}

function collection(features) {
  return { type: 'FeatureCollection', numberReturned: features.length, features };
}

test('shutdown completes the active climate page and starts no further pages', async (t) => {
  const context = await setup(t);
  let stopping = false;
  let started;
  let release;
  const entered = new Promise((resolve) => { started = resolve; });
  let requests = 0;
  const client = createDmiClimateClient({
    now: context.now, cache: context.cache(), sleep: async () => {},
    fetchImpl: async (input) => {
      requests++;
      started();
      await new Promise((resolve) => { release = resolve; });
      const url = new URL(input);
      return Response.json(collection([feature('0710', url.searchParams.get('parameterId'), {
        timeResolution: '10years', from: '2011-01-01T00:00:00Z', to: '2020-12-31T23:59:59Z'
      })]));
    }
  });
  const collecting = client.collectDmiClimateDecades('hadsten', () => stopping);
  await entered;
  stopping = true;
  release();
  await assert.rejects(collecting, /interrupted by shutdown/);
  assert.equal(requests, 1);
  assert.equal((await readdir(context.directory)).filter((name) => name.endsWith('.lock')).length, 0);
});

test('collects supplied 10years references with real inclusive periods, metadata and daily throttle shared across cities', async (t) => {
  const context = await setup(t);
  const requests = [];
  const delays = [];
  const options = {
    now: context.now, cache: context.cache(), sleep: async (ms) => delays.push(ms), random: () => 0,
    fetchImpl: async (input) => {
      const url = new URL(input);
      requests.push(url);
      const properties = {
        timeResolution: '10years', from: '2011-01-01T00:00:00+00:00', to: '2020-12-31T23:59:59+00:00',
        timePeriod: 'March', normalOrReference: 'Reference value'
      };
      return Response.json(collection(url.searchParams.get('offset') === '0'
        ? [feature('0710', url.searchParams.get('parameterId'), properties)] : []));
    }
  };
  const client = createDmiClimateClient(options);
  const result = await client.collectDmiClimateDecades('hadsten');
  assert.deepEqual(Object.keys(result['10years']), ['acc_precip', 'mean_temp', 'bright_sunshine']);
  assert.equal(requests.length, 6);
  assert.equal(delays.length, 5);
  for (const url of requests) {
    assert.equal(url.pathname, '/v2/climateData/collections/municipalityValue/items');
    assert.equal(url.searchParams.get('municipalityId'), '0710');
    assert.equal(url.searchParams.get('timeResolution'), '10years');
    assert.equal(url.searchParams.get('limit'), '1000');
    assert.equal(url.searchParams.has('datetime'), false);
  }
  assert.equal(result['10years'].mean_temp.data.points[0].to, '2020-12-31T23:59:59+00:00');
  assert.equal(result['10years'].mean_temp.data.points[0].timePeriod, 'March');
  assert.equal(result['10years'].mean_temp.data.points[0].normalOrReference, 'Reference value');
  assert.deepEqual(await client.collectDmiClimateDecades('laurbjerg'), result);
  context.setTime(context.now() + 86_399_999);
  const restarted = createDmiClimateClient({ ...options, cache: context.cache() });
  assert.deepEqual(await restarted.collectDmiClimateDecades('hadsten'), result);
  assert.equal(requests.length, 6);
  context.setTime(context.now() + 1);
  await restarted.collectDmiClimateDecades('hadsten');
  assert.equal(requests.length, 12);
});

test('10years errors are explicit, bounded, and do not prevent the other supplied parameters', async () => {
  const requests = [];
  const client = createDmiClimateClient({
    now: () => Date.parse('2026-12-20T12:00:00Z'),
    cache: async (_key, callback) => {
      try { return { data: await callback({ setMinimumDelay: () => {} }) }; }
      catch (error) { return { error: error.message }; }
    },
    sleep: async () => {},
    fetchImpl: async (input) => {
      const url = new URL(input);
      requests.push(url.searchParams.get('parameterId'));
      return new Response('', { status: 503 });
    }
  });
  await assert.rejects(client.collectDmiClimateDecades('hadsten'), (error) => {
    assert.equal(error.errors.length, 3);
    assert.match(error.message, /0710\/acc_precip\/10years/);
    return true;
  });
  assert.deepEqual(requests, ['acc_precip', 'mean_temp', 'bright_sunshine']);
});

test('isolates parameters, preserves values and metadata, and sends the expected request', async (t) => {
  const context = await setup(t);
  const requests = [];
  const client = createDmiClimateClient({
    now: context.now, cache: context.cache(),
    fetchImpl: async (input, options) => {
      const url = new URL(input);
      requests.push({ url, options });
      if (url.searchParams.get('parameterId') === 'acc_precip') return new Response('', { status: 503 });
      if (url.searchParams.get('parameterId') === 'mean_wind_speed') {
        return Response.json(collection([feature('0751', 'mean_wind_speed')]));
      }
      return Response.json(collection([
        feature('0751', 'mean_temp'),
        feature('0751', 'mean_temp', { value: 2, qcStatus: 'revised' })
      ]));
    }
  });
  const result = await client('aarhus');
  assert.deepEqual(result.mean_temp, {
    data: { municipalityId: '0751', parameterId: 'mean_temp', points: [
      { from: '2026-12-20T10:00:00Z', to: '2026-12-20T11:00:00Z', value: 0, qcStatus: 'valid', created: '2026-12-20T11:05:00Z', calculatedAt: '2026-12-20T11:04:00.311000' },
      { from: '2026-12-20T10:00:00Z', to: '2026-12-20T11:00:00Z', value: 2, qcStatus: 'revised', created: '2026-12-20T11:05:00Z', calculatedAt: '2026-12-20T11:04:00.311000' }
    ] }, retrievedAt: '2026-12-20T12:34:56.000Z'
  });
  assert.match(result.acc_precip.error, /503/);
  assert.equal(result.mean_wind_speed.data.points[0].value, 0);
  assert.equal(requests.length, 3);
  for (const { url, options } of requests) {
    assert.equal(url.origin, 'https://opendataapi.dmi.dk');
    assert.equal(url.pathname, '/v2/climateData/collections/municipalityValue/items');
    assert.equal(url.searchParams.get('municipalityId'), '0751');
    assert.equal(url.searchParams.get('timeResolution'), 'hour');
    assert.equal(url.searchParams.get('datetime'), '2026-12-18T12:34:56.000Z/2026-12-20T12:34:56.000Z');
    assert.equal(url.searchParams.get('limit'), '200');
    assert.equal(options.headers.Accept, 'application/json');
    assert.ok(options.signal instanceof AbortSignal);
  }
});

test('persists and coalesces success and failure for at least 30 minutes per municipality and parameter', async (t) => {
  const context = await setup(t);
  let calls = 0;
  const fetchImpl = async (input) => {
    calls++;
    await new Promise((resolve) => setTimeout(resolve, 10));
    const url = new URL(input);
    if (url.searchParams.get('parameterId') === 'mean_temp') throw new Error('network');
    return Response.json(collection([feature(url.searchParams.get('municipalityId'), url.searchParams.get('parameterId'))]));
  };
  const client = createDmiClimateClient({ fetchImpl, now: context.now, cache: context.cache() });
  const [first, concurrent] = await Promise.all([client('silkeborg'), client('silkeborg')]);
  assert.deepEqual(first, concurrent);
  assert.match(first.mean_temp.error, /upstream request failed/);
  assert.equal(first.acc_precip.data.municipalityId, '0740');
  assert.equal(first.acc_precip.data.points[0].value, 0);
  assert.equal(calls, 3);
  const restarted = createDmiClimateClient({ fetchImpl, now: context.now, cache: context.cache() });
  context.setTime(context.now() + 1_799_999);
  assert.deepEqual(await restarted('silkeborg'), first);
  assert.equal(calls, 3);
  context.setTime(context.now() + 1);
  await restarted('silkeborg');
  assert.equal(calls, 6);
  await restarted('aarhus');
  assert.equal(calls, 9);
});

test('rejects unsupported and unsafe city IDs without touching the cache or upstream', async () => {
  let calls = 0;
  const client = createDmiClimateClient({
    cache: () => { calls++; throw new Error('unexpected'); },
    fetchImpl: () => { calls++; throw new Error('unexpected'); }
  });
  for (const city of ['unknown', '__proto__', 'constructor', null, 123]) {
    assert.match((await client(city)).error, /ikke tilknyttet/);
  }
  assert.equal(calls, 0);
});

test('byer bruger deres kommune og deler cache når kommunen er den samme', async (t) => {
  const context = await setup(t);
  const requests = [];
  const client = createDmiClimateClient({
    now: context.now, cache: context.cache(),
    fetchImpl: async (input) => {
      const url = new URL(input);
      requests.push(url);
      return Response.json(collection([
        feature(url.searchParams.get('municipalityId'), url.searchParams.get('parameterId'))
      ]));
    }
  });
  for (const [city, id, name] of [
    ['langaa', '0730', 'Randers'], ['laurbjerg', '0710', 'Favrskov'],
    ['hadsten', '0710', 'Favrskov'], ['sparkaer', '0791', 'Viborg']
  ]) {
    const result = await client(city);
    assert.deepEqual(result.municipality, { id, name });
    assert.equal(result.mean_temp.data.municipalityId, id);
    assert.equal(result.mean_wind_speed.data.municipalityId, id);
  }
  assert.equal(requests.length, 9);
});

test('Aarhus temperature probe embargo prevents upstream requests through the cutoff', async (t) => {
  const context = await setup(t, '2026-12-19T16:46:59.999Z');
  const requests = [];
  const fetchImpl = async (input) => {
    const url = new URL(input);
    requests.push(url.searchParams.get('parameterId'));
    return Response.json(collection([]));
  };
  const client = createDmiClimateClient({ fetchImpl, now: context.now, cache: context.cache() });
  const before = await client('aarhus');
  assert.match(before.mean_temp.error, /afventer.*17.47/);
  assert.deepEqual(requests.sort(), ['acc_precip', 'mean_wind_speed']);
  context.setTime(Date.parse('2026-12-19T16:47:00Z'));
  await client('aarhus');
  assert.deepEqual(requests.sort(), ['acc_precip', 'mean_temp', 'mean_wind_speed']);
  const boundary = await setup(t, '2026-12-19T16:47:00Z');
  await createDmiClimateClient({ fetchImpl, now: boundary.now, cache: boundary.cache() })('aarhus');
  assert.equal(requests.filter((name) => name === 'mean_temp').length, 2);
});

test('rejects malformed entire collections and features rather than dropping records', async (t) => {
  const context = await setup(t);
  const good = feature('0740', 'mean_temp');
  const badPayloads = [
    {}, { type: 'FeatureCollection', features: [] }, collection([good, null]),
    { ...collection([good]), numberReturned: 2 },
    ...[
      { municipalityId: '0751' }, { municipalityId: undefined }, { parameterId: 'acc_precip' },
      { timeResolution: 'day' }, { from: undefined }, { to: '2026-12-20T12:00:00Z' },
      { from: '2026-02-31T10:00:00Z' }, { to: '2026-12-20T11:00:00' },
      { value: undefined }, { value: null }, { value: '0' }, { value: Infinity },
      { qcStatus: 1 }, { created: 'bad' }, { calculatedAt: 'bad' }
    ].map((overrides) => collection([good, feature('0740', 'mean_temp', overrides)]))
  ];
  for (const payload of badPayloads) {
    const cache = async (_key, load) => {
      try { return { data: await load({ setMinimumDelay() {} }) }; }
      catch (error) { return { error: error.message }; }
    };
    const client = createDmiClimateClient({ now: context.now, cache, fetchImpl: async () => Response.json(payload) });
    const result = await client('silkeborg');
    assert.match(result.mean_temp.error, /Invalid DMI climate/, JSON.stringify(payload));
  }
});

test('accepts exact one-hour intervals across offsets without inventing optional metadata', async (t) => {
  const context = await setup(t);
  const properties = {
    municipalityId: '0740', parameterId: 'mean_temp', timeResolution: 'hour',
    from: '2026-03-29T01:00:00+01:00', to: '2026-03-29T03:00:00+02:00', value: 0
  };
  const cache = async (_key, load) => {
    try { return { data: await load({ setMinimumDelay() {} }) }; }
    catch (error) { return { error: error.message }; }
  };
  const client = createDmiClimateClient({
    now: context.now, cache,
    fetchImpl: async () => Response.json(collection([{ type: 'Feature', properties }]))
  });
  const result = await client('silkeborg');
  assert.deepEqual(result.mean_temp.data.points, [{ from: properties.from, to: properties.to, value: 0 }]);
  assert.match(result.acc_precip.error, /Invalid DMI climate feature/);
});

test('accepts DMI daily periods starting one millisecond after midnight without losing precision', async () => {
  const cache = async (_key, load) => {
    try { return { data: await load({ setMinimumDelay() {} }) }; }
    catch (error) { return { error: error.message }; }
  };
  const createClient = (start) => createDmiClimateClient({
    now: () => Date.parse('2026-12-20T12:34:56Z'), cache, sleep: async () => {},
    fetchImpl: async (input) => {
      const url = new URL(input);
      if (url.searchParams.get('offset') !== '0') return Response.json(collection([]));
      const resolution = url.searchParams.get('timeResolution');
      const overrides = resolution === 'day' ? {
        timeResolution: 'day', from: start, to: '2026-12-21T00:00:00+01:00'
      } : {};
      return Response.json(collection([feature('0791', url.searchParams.get('parameterId'), overrides)]));
    }
  });
  const start = '2026-12-20T00:00:00.001000+01:00';
  const result = await createClient(start).collectDmiClimateDetails('sparkaer');
  assert.equal(result.day.min_temp.data.points[0].from, start);
  for (const invalid of ['2026-12-20T00:00:00.002000+01:00', '2026-12-20T00:00:00.001001+01:00']) {
    await assert.rejects(createClient(invalid).collectDmiClimateDetails('sparkaer'), /Invalid DMI climate feature/);
  }
});

test('accepts empty collections and rejects potential truncation', async (t) => {
  const context = await setup(t);
  const cache = async (_key, load) => {
    try { return { data: await load({ setMinimumDelay() {} }) }; }
    catch (error) { return { error: error.message }; }
  };
  for (const [payload, expected] of [
    [collection([]), 'empty'],
    [{ ...collection([]), numberMatched: 1 }, 'truncated'],
    [collection(Array.from({ length: 200 }, () => feature('0740', 'mean_temp'))), 'truncated']
  ]) {
    const client = createDmiClimateClient({ now: context.now, cache, fetchImpl: async () => Response.json(payload) });
    const result = await client('silkeborg');
    if (expected === 'empty') assert.deepEqual(result.mean_temp.data.points, []);
    else assert.match(result.mean_temp.error, /truncated/);
  }
});

test('collects only documented additional hour/day resources sequentially with bounded jitter', async (t) => {
  const context = await setup(t);
  const requests = [];
  const delays = [];
  let active = 0;
  const client = createDmiClimateClient({
    now: context.now, cache: context.cache(), random: () => 0.5,
    sleep: async (ms) => { delays.push(ms); },
    fetchImpl: async (input) => {
      assert.equal(active++, 0);
      await Promise.resolve();
      const url = new URL(input);
      requests.push(url);
      active--;
      if (Number(url.searchParams.get('offset')) > 0) return Response.json(collection([]));
      const resolution = url.searchParams.get('timeResolution');
      return Response.json(collection([feature(
        url.searchParams.get('municipalityId'), url.searchParams.get('parameterId'),
        resolution === 'day' ? {
          timeResolution: 'day', from: '2026-12-19T23:00:00Z', to: '2026-12-20T23:00:00Z'
        } : {}
      )]));
    }
  });
  const result = await client.collectDmiClimateDetails('laurbjerg');
  const all = [
    'min_temp', 'max_temp_w_date', 'mean_temp', 'acc_precip', 'mean_relative_hum',
    'mean_pressure', 'mean_wind_speed', 'max_wind_speed_10min', 'max_wind_speed_3sec',
    'mean_wind_dir', 'bright_sunshine', 'no_lightning_strikes'
  ];
  assert.deepEqual(Object.keys(result.day), all);
  assert.deepEqual(Object.keys(result.hour), all.filter((p) => !['mean_temp', 'acc_precip', 'mean_wind_speed'].includes(p)));
  assert.equal(requests.length, 42);
  assert.deepEqual(delays, Array(41).fill(2000));
  for (const url of requests) {
    assert.equal(url.pathname, '/v2/climateData/collections/municipalityValue/items');
    assert.equal(url.searchParams.get('municipalityId'), '0710');
    assert.equal(url.searchParams.get('datetime'), url.searchParams.get('timeResolution') === 'day'
      ? '2026-11-20T12:34:56.000Z/2026-12-20T12:34:56.000Z'
      : '2026-12-18T12:34:56.000Z/2026-12-20T12:34:56.000Z');
    assert.equal(url.searchParams.get('limit'), '1000');
  }
  assert.equal(result.day.min_temp.data.timeResolution, 'day');
  assert.equal(result.hour.min_temp.data.points[0].value, 0);
  assert.deepEqual(await client.collectDmiClimateDetails('hadsten'), result);
  assert.equal(requests.length, 42);
  assert.equal(delays.length, 41);
  await client('hadsten');
  assert.equal(requests.length, 45);
});

test('detail failures persist independently by municipality, parameter and resolution for 30 minutes', async (t) => {
  const context = await setup(t);
  const requests = [];
  const options = {
    now: context.now, sleep: async () => {}, random: () => 0,
    fetchImpl: async (input) => {
      const url = new URL(input);
      requests.push(url);
      if (url.searchParams.get('timeResolution') === 'hour') throw new Error('offline');
      return new Response('', { status: 503 });
    }
  };
  const client = createDmiClimateClient({ ...options, cache: context.cache() });
  const [firstAttempt, otherAttempt] = await Promise.allSettled([
    client.collectDmiClimateDetails('hadsten'), client.collectDmiClimateDetails('laurbjerg')
  ]);
  assert.equal(firstAttempt.status, 'rejected');
  assert.equal(otherAttempt.status, 'rejected');
  const first = firstAttempt.reason.result;
  const other = otherAttempt.reason.result;
  assert.deepEqual(first, other);
  assert.equal(requests.length, 21);
  assert.match(first.hour.min_temp.error, /request failed/);
  assert.match(first.day.min_temp.error, /503/);
  assert.ok(firstAttempt.reason instanceof AggregateError);
  assert.equal(firstAttempt.reason.errors.length, 21);
  assert.match(firstAttempt.reason.message, /0710\/min_temp\/hour: DMI climate page offset 0: DMI upstream request failed/);
  assert.match(firstAttempt.reason.message, /0710\/min_temp\/day: DMI climate page offset 0: DMI upstream HTTP 503/);
  const restarted = createDmiClimateClient({ ...options, cache: context.cache() });
  context.setTime(context.now() + 1_799_999);
  await assert.rejects(restarted.collectDmiClimateDetails('hadsten'), (error) => {
    assert.deepEqual(error.result, first);
    return error instanceof AggregateError;
  });
  assert.equal(requests.length, 21);
  context.setTime(context.now() + 1);
  await assert.rejects(restarted.collectDmiClimateDetails('hadsten'), AggregateError);
  assert.equal(requests.length, 42);
  await assert.rejects(restarted.collectDmiClimateDetails('langaa'), AggregateError);
  assert.equal(requests.length, 63);
  assert.equal(requests[42].searchParams.get('municipalityId'), '0730');
});

test('details validate daily DST intervals, metadata and truncation without silently dropping invalid data', async (t) => {
  const context = await setup(t);
  const cache = async (_key, load) => {
    try { return { data: await load({ setMinimumDelay() {} }) }; }
    catch (error) { return { error: error.message }; }
  };
  for (const [overrides, expected] of [
    [{}, null],
    [{ from: '2026-03-28T23:00:00Z', to: '2026-03-29T22:00:00Z' }, null],
    [{ from: '2026-10-24T22:00:00Z', to: '2026-10-25T23:00:00Z' }, null],
    [{ to: '2026-12-21T01:00:00Z' }, /Invalid/],
    [{ timeResolution: 'hour' }, /Invalid/],
    [{ municipalityId: '0751' }, /Invalid/],
    [{ value: null }, /Invalid/],
    [{ created: 'invalid' }, /Invalid/]
  ]) {
    const client = createDmiClimateClient({
      now: context.now, cache, sleep: async () => {},
      fetchImpl: async (input) => {
        const url = new URL(input);
        if (Number(url.searchParams.get('offset')) > 0) return Response.json(collection([]));
        return Response.json(collection([feature('0740', url.searchParams.get('parameterId'), {
          timeResolution: url.searchParams.get('timeResolution'),
          from: '2026-12-19T23:00:00Z', to: '2026-12-20T23:00:00Z',
          created: '2026-12-20T23:05:00.123456+00:00', ...overrides
        })]));
      }
    });
    let result;
    await assert.rejects(client.collectDmiClimateDetails('silkeborg'), (error) => {
      result = error.result;
      return error instanceof AggregateError;
    });
    if (expected) assert.match(result.day.min_temp.error, expected);
    else assert.equal(result.day.min_temp.data.points.length, 1);
  }
  for (const payload of [
    { ...collection([]), numberMatched: 1 },
    { ...collection([feature('0740', 'min_temp')]), links: [{ rel: 'next', href: 'https://example.invalid' }] },
    { ...collection([]), numberReturned: 1 },
    collection(Array.from({ length: 1000 }, () => feature('0740', 'min_temp')))
  ]) {
    const client = createDmiClimateClient({
      now: context.now, cache, sleep: async () => {}, fetchImpl: async () => Response.json(payload)
    });
    await assert.rejects(client.collectDmiClimateDetails('silkeborg'), (error) => {
      assert.match(error.result.hour.min_temp.error, /truncated|Invalid|Unsafe/);
      assert.equal(error.errors.length, 21);
      return error instanceof AggregateError;
    });
  }
});

test('details refuse unsupported city IDs before cache, waits or upstream access', async () => {
  const refuse = () => { throw new Error('unexpected access'); };
  const client = createDmiClimateClient({ cache: refuse, sleep: refuse, fetchImpl: refuse });
  for (const city of ['unknown', '__proto__', 'constructor', null, 123]) {
    await assert.rejects(client.collectDmiClimateDetails(city), /ikke tilknyttet/);
  }
});

test('a partial detail failure throws only after collecting remaining resources and preserves successes', async (t) => {
  const context = await setup(t);
  const requests = [];
  const client = createDmiClimateClient({
    now: context.now, cache: context.cache(), sleep: async () => {},
    fetchImpl: async (input) => {
      const url = new URL(input);
      const parameter = url.searchParams.get('parameterId');
      const resolution = url.searchParams.get('timeResolution');
      requests.push(`${parameter}/${resolution}`);
      if (parameter === 'min_temp' && resolution === 'hour') return new Response('', { status: 503 });
      return Response.json(collection([]));
    }
  });
  await assert.rejects(client.collectDmiClimateDetails('aarhus'), (error) => {
    assert.equal(requests.length, 21);
    assert.equal(requests.at(-1), 'no_lightning_strikes/day');
    assert.ok(error instanceof AggregateError);
    assert.equal(error.errors.length, 1);
    assert.match(error.message, /0751\/min_temp\/hour: DMI climate page offset 0: DMI upstream HTTP 503/);
    assert.deepEqual(error.result.day.no_lightning_strikes.data.points, []);
    assert.deepEqual(error.result.hour.max_temp_w_date.data.points, []);
    return true;
  });
});

test('UI accepts realistic next links on short hourly responses without following them', async (t) => {
  const context = await setup(t);
  let calls = 0;
  const client = createDmiClimateClient({
    now: context.now, cache: context.cache(),
    fetchImpl: async (input) => {
      calls++;
      const url = new URL(input);
      const next = new URL(url);
      next.searchParams.set('offset', '200');
      return Response.json({
        ...collection([feature('0710', url.searchParams.get('parameterId'))]),
        links: [{ rel: 'next', href: next.toString() }]
      });
    }
  });
  const result = await client('hadsten');
  assert.equal(result.mean_temp.data.points.length, 1);
  assert.equal(result.acc_precip.data.points.length, 1);
  assert.equal(result.mean_wind_speed.data.points.length, 1);
  assert.equal(calls, 3);
});

test('follows short pages and stops at an empty page despite a same-offset next link', async (t) => {
  const context = await setup(t);
  const requests = [];
  const delays = [];
  const policies = [];
  const persistent = context.cache();
  const client = createDmiClimateClient({
    now: context.now, sleep: async (ms) => { delays.push(ms); }, random: () => 0,
    cache: (key, load) => persistent(key, (policy) => load({
      setMinimumDelay(ms) { policies.push([key, ms]); policy.setMinimumDelay(ms); }
    })),
    fetchImpl: async (input) => {
      const url = new URL(input);
      requests.push(url);
      if (url.searchParams.get('parameterId') !== 'min_temp' || url.searchParams.get('timeResolution') !== 'hour') {
        return Response.json(collection([]));
      }
      const offset = Number(url.searchParams.get('offset'));
      const count = offset === 0 ? 47 : offset === 47 ? 1 : 0;
      const next = new URL(url);
      next.searchParams.set('offset', String(offset + count));
      return Response.json({
        ...collection(Array.from({ length: count }, (_, index) => feature('0710', 'min_temp', {
          value: offset + index
        }))),
        numberMatched: 48,
        links: [{ rel: 'next', href: next.toString() }]
      });
    }
  });
  const result = await client.collectDmiClimateDetails('hadsten');
  assert.equal(result.hour.min_temp.data.points.length, 48);
  assert.equal(result.hour.min_temp.data.points.at(-1).value, 47);
  const pages = requests.filter((url) => url.searchParams.get('parameterId') === 'min_temp' &&
    url.searchParams.get('timeResolution') === 'hour');
  assert.deepEqual(pages.map((url) => url.searchParams.get('offset')), ['0', '47', '48']);
  assert.equal(new Set(pages.map((url) => url.searchParams.get('datetime'))).size, 1);
  assert.equal(requests.length, 23);
  assert.deepEqual(delays, Array(22).fill(1000));
  for (const offset of [0, 47, 48]) {
    assert.ok(policies.some(([key, ms]) =>
      key === `climate-details-0710-min-temp-hour-page-${offset}` && ms >= 1_800_000));
  }
  assert.deepEqual(await client.collectDmiClimateDetails('laurbjerg'), result);
  assert.equal(requests.length, 23);
});

test('archive pagination keeps current query while following links from the original collection time', async (t) => {
  const context = await setup(t);
  const previous = process.env.NODE_ENV;
  const requests = [];
  try {
    process.env.NODE_ENV = 'development';
    const client = createDmiClimateClient({
      now: context.now, cache: context.cache(),
      fetchImpl: async (input) => {
        const url = new URL(input);
        requests.push(url);
        if (url.searchParams.get('parameterId') !== 'min_temp' || url.searchParams.get('timeResolution') !== 'hour' ||
            url.searchParams.get('offset') !== '0') return Response.json(collection([]));
        const next = new URL(url);
        next.searchParams.set('datetime', '2026-12-17T00:00:00Z/2026-12-19T00:00:00Z');
        next.searchParams.set('offset', '1');
        return Response.json({ ...collection([feature('0710', 'min_temp')]), numberMatched: 1,
          links: [{ rel: 'next', href: next.toString() }] });
      }
    });
    const result = await client.collectDmiClimateDetails('hadsten');
    assert.equal(result.hour.min_temp.data.points.length, 1);
    const pages = requests.filter((url) => url.searchParams.get('parameterId') === 'min_temp' &&
      url.searchParams.get('timeResolution') === 'hour');
    assert.deepEqual(pages.map((url) => url.searchParams.get('offset')), ['0', '1']);
    assert.equal(pages[0].searchParams.get('datetime'), pages[1].searchParams.get('datetime'));
  } finally {
    if (previous === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous;
  }
});

test('rejects unsafe, changed-query and non-advancing next links before fetching them', async (t) => {
  const context = await setup(t);
  const changes = [
    (url) => { url.hostname = 'example.invalid'; },
    (url) => { url.protocol = 'http:'; },
    (url) => { url.pathname = '/v2/metObs/collections/observation/items'; },
    ...['municipalityId', 'parameterId', 'timeResolution', 'datetime', 'limit'].map((key) =>
      (url) => { url.searchParams.set(key, 'changed'); }),
    (url) => { url.searchParams.set('extra', '1'); },
    (url) => { url.searchParams.append('offset', '2000'); },
    (url) => { url.searchParams.set('offset', '0'); },
    (url) => { url.searchParams.set('offset', '2'); },
    (url) => { url.searchParams.set('offset', '-1'); },
    (url) => { url.searchParams.set('offset', '01'); },
    (url) => { url.searchParams.set('offset', '20001'); },
    (url) => { url.hash = '#unsafe'; },
    (url) => { url.username = 'user'; }
  ];
  for (const change of changes) {
    let calls = 0;
    const cache = async (_key, load) => {
      try { return { data: await load({ setMinimumDelay() {} }) }; }
      catch (error) { return { error: error.message }; }
    };
    const client = createDmiClimateClient({
      now: context.now, cache, sleep: async () => {},
      fetchImpl: async (input) => {
        calls++;
        const url = new URL(input);
        assert.equal(url.searchParams.get('offset'), '0');
        if (url.searchParams.get('parameterId') !== 'min_temp' || url.searchParams.get('timeResolution') !== 'hour') {
          return Response.json(collection([]));
        }
        const next = new URL(url);
        next.searchParams.set('offset', '1000');
        change(next);
        return Response.json({
          ...collection([feature('0710', 'min_temp')]), links: [{ rel: 'next', href: next.toString() }]
        });
      }
    });
    await assert.rejects(client.collectDmiClimateDetails('hadsten'), (error) => {
      assert.equal(error.errors.length, 1);
      assert.match(error.message, /Unsafe|Invalid/);
      assert.equal(calls, 21);
      return true;
    });
  }
});

test('retains pre-existing resource errors and does not bypass their cooldown to fetch new page keys', async (t) => {
  const context = await setup(t);
  const cache = context.cache();
  await cache('climate-details-0710-min-temp-hour', (policy) => {
    policy.setMinimumDelay(1_800_000);
    throw new Error('Previously cached truncation');
  });
  const requests = [];
  const client = createDmiClimateClient({
    now: context.now, cache, sleep: async () => {},
    fetchImpl: async (input) => { requests.push(new URL(input)); return Response.json(collection([])); }
  });
  context.setTime(context.now() + 1_799_999);
  await assert.rejects(client.collectDmiClimateDetails('hadsten'), /Previously cached truncation/);
  assert.equal(requests.length, 20);
  assert.ok(requests.every((url) =>
    url.searchParams.get('parameterId') !== 'min_temp' || url.searchParams.get('timeResolution') !== 'hour'));
  context.setTime(context.now() + 1);
  await client.collectDmiClimateDetails('hadsten');
  assert.equal(requests.length, 21);
});

test('page errors remain cached across restart and all page attempts obey the 30-minute cooldown', async (t) => {
  const context = await setup(t);
  const requests = [];
  let fail = true;
  const options = {
    now: context.now, sleep: async () => {},
    fetchImpl: async (input) => {
      const url = new URL(input);
      requests.push(url);
      if (url.searchParams.get('parameterId') !== 'min_temp' || url.searchParams.get('timeResolution') !== 'hour') {
        return Response.json(collection([]));
      }
      if (url.searchParams.get('offset') === '1') {
        return fail ? new Response('', { status: 503 }) : Response.json(collection([]));
      }
      const next = new URL(url);
      next.searchParams.set('offset', '1');
      return Response.json({
        ...collection([feature('0710', 'min_temp')]), links: [{ rel: 'next', href: next.toString() }]
      });
    }
  };
  await assert.rejects(createDmiClimateClient({ ...options, cache: context.cache() })
    .collectDmiClimateDetails('hadsten'), /page offset 1: DMI upstream HTTP 503/);
  assert.equal(requests.length, 22);
  fail = false;
  const restarted = createDmiClimateClient({ ...options, cache: context.cache() });
  context.setTime(context.now() + 1_799_999);
  await assert.rejects(restarted.collectDmiClimateDetails('laurbjerg'), /page offset 1/);
  assert.equal(requests.length, 22);
  context.setTime(context.now() + 1);
  const result = await restarted.collectDmiClimateDetails('hadsten');
  assert.equal(result.hour.min_temp.data.points.length, 1);
  assert.equal(requests.length, 44);
});

test('bounds pagination to 20 pages and ten minutes per resource', async (t) => {
  for (const timeout of [false, true]) {
    const context = await setup(t);
    let pages = 0;
    const client = createDmiClimateClient({
      now: context.now, cache: context.cache(), sleep: async () => {},
      fetchImpl: async (input) => {
        const url = new URL(input);
        if (url.searchParams.get('parameterId') !== 'min_temp' || url.searchParams.get('timeResolution') !== 'hour') {
          return Response.json(collection([]));
        }
        pages++;
        if (timeout) context.setTime(context.now() + 600_000);
        const next = new URL(url);
        next.searchParams.set('offset', String(Number(url.searchParams.get('offset')) + 1));
        return Response.json({
          ...collection([feature('0710', 'min_temp')]), links: [{ rel: 'next', href: next.toString() }]
        });
      }
    });

    await assert.rejects(client.collectDmiClimateDetails('hadsten'), timeout ? /10-minute/ : /20-page/);
    assert.equal(pages, timeout ? 1 : 20);
  }
});

test('terminal empty pages do not inspect or follow next URLs', async (t) => {
  const context = await setup(t);
  let calls = 0;
  const client = createDmiClimateClient({
    now: context.now, cache: context.cache(), sleep: async () => {},
    fetchImpl: async () => {
      calls++;
      return Response.json({
        ...collection([]), links: [{ rel: 'next', href: 'https://example.invalid/unsafe?offset=0' }]
      });
    }
  });
  const result = await client.collectDmiClimateDetails('hadsten');
  assert.equal(calls, 21);
  assert.deepEqual(result.hour.min_temp.data.points, []);
  assert.deepEqual(result.day.min_temp.data.points, []);
});

test('positive-page next offsets cannot skip observations', async (t) => {
  const context = await setup(t);
  let calls = 0;
  const client = createDmiClimateClient({
    now: context.now, cache: context.cache(), sleep: async () => {},
    fetchImpl: async (input) => {
      calls++;
      const url = new URL(input);
      assert.equal(url.searchParams.get('offset'), '0');
      if (url.searchParams.get('parameterId') !== 'min_temp' || url.searchParams.get('timeResolution') !== 'hour') {
        return Response.json(collection([]));
      }
      const next = new URL(url);
      next.searchParams.set('offset', '2');
      return Response.json({
        ...collection([feature('0710', 'min_temp')]), links: [{ rel: 'next', href: next.toString() }]
      });
    }
  });
  await assert.rejects(client.collectDmiClimateDetails('hadsten'), (error) => {
    assert.equal(calls, 21);
    assert.equal(error.errors.length, 1);
    assert.match(error.message, /Invalid DMI climate pagination offset/);
    return true;
  });
});
