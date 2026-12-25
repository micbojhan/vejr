import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createMetClient } from '../src/lib/server/met.js';
import { createMetCacheStore } from '../src/lib/server/met-cache-store.js';

async function createCacheDirectory(t) {
  const directory = await mkdtemp(path.resolve('.env.met-cache-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test('overholder udløbstid, deler samtidige kald og genvaliderer med Last-Modified', async (t) => {
  let now = 1_000_000;
  const directory = await createCacheDirectory(t);
  const requests = [];
  const getJson = createMetClient(async (url, options) => {
    requests.push(options);
    if (requests.length === 1) {
      return new Response(JSON.stringify({ value: 42 }), {
        headers: {
          'Last-Modified': 'Sat, 19 Dec 2026 12:00:00 GMT',
          Expires: new Date(now + 3_600_000).toUTCString()
        }
      });
    }
    return new Response(null, { status: 304 });
  }, () => now, { directory });
  const url = new URL('https://api.met.no/weatherapi/locationforecast/2.0/complete?lat=56.1572&lon=10.2108');

  assert.deepEqual(await Promise.all([getJson(url), getJson(url)]), [{ value: 42 }, { value: 42 }]);
  assert.equal(requests.length, 1);
  now += 3_599_999;
  assert.deepEqual(await getJson(url), { value: 42 });
  assert.equal(requests.length, 1);
  now++;
  assert.deepEqual(await getJson(url), { value: 42 });
  assert.equal(requests.length, 2);
  assert.equal(requests[1].headers['If-Modified-Since'], 'Sat, 19 Dec 2026 12:00:00 GMT');
  now += 1_799_999;
  await getJson(url);
  assert.equal(requests.length, 2);
  now++;
  await getJson(url);
  assert.equal(requests.length, 3);
});

test('hentetid følger det faktiske MET-svar gennem cache, genstart og 304', async (t) => {
  const directory = await createCacheDirectory(t);
  let now = Date.parse('2026-12-19T12:00:00Z');
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    return calls === 2 ? new Response(null, { status: 304 }) : Response.json({ value: calls });
  };
  const url = new URL('https://api.met.no/weatherapi/locationforecast/2.0/complete');
  const first = createMetClient(fetchImpl, () => now, { directory });
  const initial = await first.withMetadata(url);
  assert.equal(initial.retrievedAt, '2026-12-19T12:00:00.000Z');
  now += 1_000;
  const restarted = createMetClient(fetchImpl, () => now, { directory });
  assert.deepEqual(await restarted.withMetadata(url), initial);
  assert.equal(calls, 1);
  now += 1_799_000;
  assert.deepEqual(await restarted.withMetadata(url), initial);
  assert.equal(calls, 2);
  now += 1_800_000;
  const next = await restarted.withMetadata(url);
  assert.equal(next.retrievedAt, '2026-12-19T13:00:00.000Z');
  assert.deepEqual(next.data, { value: 3 });
});

test('arkivets hentetid bevares frem for tidspunktet for cacheopslag', async (t) => {
  const directory = await createCacheDirectory(t);
  const client = createMetClient(async () => Response.json({ value: 1 }, {
    headers: { 'x-weather-source-fetched-at': '2026-12-18T10:00:00Z' }
  }), () => Date.parse('2026-12-19T12:00:00Z'), { directory });
  const result = await client.withMetadata(new URL('https://api.met.no/weatherapi/subseasonal/1.0/complete'));
  assert.equal(result.retrievedAt, '2026-12-18T10:00:00Z');
});

test('venter efter et fejlsvar og genoptager derefter MET-forespørgsler', async (t) => {
  const directory = await createCacheDirectory(t);
  let now = 0;
  let calls = 0;
  const getJson = createMetClient(async () => {
    calls++;
    return calls === 1
      ? new Response('', { status: 503 })
      : new Response(JSON.stringify({ ok: true }));
  }, () => now, { directory });
  const url = new URL('https://api.met.no/weatherapi/subseasonal/1.0/complete');
  await assert.rejects(getJson(url), /HTTP 503/);
  await assert.rejects(getJson(url), /cooldown/);
  assert.equal(calls, 1);
  now += 1_800_000;
  assert.deepEqual(await getJson(url), { ok: true });
  assert.equal(calls, 2);
});

test('fejl-cooldown overholder både Retry-After og Expires efter genstart', async (t) => {
  const directory = await createCacheDirectory(t);
  let now = 1_000_000;
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    return calls === 1
      ? new Response('', {
        status: 429,
        headers: {
          'Retry-After': new Date(now + 7_200_000).toUTCString(),
          Expires: new Date(now + 3_600_000).toUTCString()
        }
      })
      : Response.json({ ok: true });
  };
  const url = new URL('https://api.met.no/weatherapi/subseasonal/1.0/complete');
  await assert.rejects(createMetClient(fetchImpl, () => now, { directory })(url), /HTTP 429/);
  const restarted = createMetClient(fetchImpl, () => now, { directory });
  now += 7_199_999;
  await assert.rejects(restarted(url), /cooldown/);
  assert.equal(calls, 1);
  now++;
  assert.deepEqual(await restarted(url), { ok: true });
  assert.equal(calls, 2);
});

test('ugyldige cacheheaders blokerer genforsøg på ubestemt tid, også efter genstart', async (t) => {
  const directory = await createCacheDirectory(t);
  let now = 1_000_000;
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    return calls === 1
      ? Response.json({ value: 42 }, { headers: { Expires: 'invalid', 'Retry-After': 'invalid' } })
      : Response.json({ value: 7 });
  };
  const url = new URL('https://api.met.no/weatherapi/locationforecast/2.0/complete');
  await assert.rejects(createMetClient(fetchImpl, () => now, { directory })(url), /invalid Expires or Retry-After/);
  const restarted = createMetClient(fetchImpl, () => now, { directory });
  now += 30 * 24 * 60 * 60 * 1000;
  await assert.rejects(restarted(url), /unknown deadlines/);
  assert.equal(calls, 1);
});

test('ugyldig Retry-After blokerer selv med gyldig Expires', async (t) => {
  const directory = await createCacheDirectory(t);
  let now = 1_000_000;
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    return new Response('', {
      status: 503,
      headers: { Expires: new Date(now + 7_200_000).toUTCString(), 'Retry-After': 'invalid' }
    });
  };
  const url = new URL('https://api.met.no/weatherapi/subseasonal/1.0/complete');
  await assert.rejects(createMetClient(fetchImpl, () => now, { directory })(url), /invalid Expires or Retry-After/);
  now += 30 * 24 * 60 * 60 * 1000;
  await assert.rejects(createMetClient(fetchImpl, () => now, { directory })(url), /unknown deadlines/);
  assert.equal(calls, 1);
});

test('ikke-HTTP-datoer og normaliserede ugyldige datoer blokerer genforsøg', async (t) => {
  for (const expires of ['0', 'Sun, 30 Feb 2020 00:00:00 GMT']) {
    const directory = await createCacheDirectory(t);
    let calls = 0;
    const client = createMetClient(async () => {
      calls++;
      return Response.json({ ok: true }, { headers: { Expires: expires } });
    }, () => 1_000_000, { directory });
    const url = new URL('https://api.met.no/weatherapi/subseasonal/1.0/complete');
    await assert.rejects(client(url), /invalid Expires or Retry-After/);
    await assert.rejects(client(url), /unknown deadlines/);
    assert.equal(calls, 1);
  }
});

test('accepterer begge ældre HTTP-datoformater uden tidligt genforsøg', async (t) => {
  for (const expires of ['Sunday, 06-Nov-94 08:49:37 GMT', 'Sun Nov  6 08:49:37 1994']) {
    const directory = await createCacheDirectory(t);
    let now = Date.parse('Sun, 06 Nov 1994 07:00:00 GMT');
    let calls = 0;
    const client = createMetClient(async () => {
      calls++;
      return Response.json({ ok: true }, { headers: { Expires: expires } });
    }, () => now, { directory });
    const url = new URL('https://api.met.no/weatherapi/subseasonal/1.0/complete');
    await client(url);
    now = Date.parse('Sun, 06 Nov 1994 08:49:36 GMT');
    await client(url);
    assert.equal(calls, 1);
  }
});

test('genbruger ikke en gammel Last-Modified efter et nyt svar uden headeren', async (t) => {
  let now = 0;
  const directory = await createCacheDirectory(t);
  const requests = [];
  const getJson = createMetClient(async (url, options) => {
    requests.push(options);
    return new Response(JSON.stringify({ value: requests.length }), {
      headers: requests.length === 1 ? { 'Last-Modified': 'Sat, 19 Dec 2026 12:00:00 GMT' } : {}
    });
  }, () => now, { directory });
  const url = new URL('https://api.met.no/weatherapi/locationforecast/2.0/complete');
  await getJson(url);
  now += 1_800_000;
  await getJson(url);
  now += 1_800_000;
  await getJson(url);
  assert.equal(requests[1].headers['If-Modified-Since'], 'Sat, 19 Dec 2026 12:00:00 GMT');
  assert.equal(requests[2].headers['If-Modified-Since'], undefined);
});

test('genbruger diskcachen efter genstart og respekterer Expires ved genvalidering', async (t) => {
  let now = 1_000_000;
  const directory = await createCacheDirectory(t);
  const requests = [];
  const fetchImpl = async (url, options) => {
    requests.push(options);
    if (requests.length === 1) {
      return new Response(JSON.stringify({ value: 42 }), {
        headers: {
          'Last-Modified': 'Sat, 19 Dec 2026 12:00:00 GMT',
          Expires: new Date(now + 3_600_000).toUTCString()
        }
      });
    }
    return new Response(null, { status: 304 });
  };
  const url = new URL('https://api.met.no/weatherapi/subseasonal/1.0/complete?lat=56.1572&lon=10.2108');
  const firstClient = createMetClient(fetchImpl, () => now, { directory });
  assert.deepEqual(await firstClient(url), { value: 42 });
  const db = new DatabaseSync(path.join(directory, 'met-cache.sqlite'), { readOnly: true });
  try {
    const row = db.prepare('SELECT record FROM met_cache').get();
    assert.deepEqual(JSON.parse(row.record).payload, { value: 42 });
  } finally {
    db.close();
  }

  const restartedClient = createMetClient(fetchImpl, () => now, { directory });
  now += 3_599_999;
  assert.deepEqual(await restartedClient(url), { value: 42 });
  assert.equal(requests.length, 1);
  now++;
  assert.deepEqual(await restartedClient(url), { value: 42 });
  assert.equal(requests.length, 2);
  assert.equal(requests[1].headers['If-Modified-Since'], 'Sat, 19 Dec 2026 12:00:00 GMT');
  now += 1_799_999;
  await restartedClient(url);
  assert.equal(requests.length, 2);
  now++;
  await restartedClient(url);
  assert.equal(requests.length, 3);
});

test('importerer eksisterende JSON-cache til SQLite uden ekstra leverandørkald', async (t) => {
  const directory = await createCacheDirectory(t);
  const url = new URL('https://api.met.no/weatherapi/locationforecast/2.0/complete?lat=55.0&lon=12.0');
  const key = createHash('sha256').update(url.toString()).digest('hex');
  await writeFile(path.join(directory, `${key}.json`), JSON.stringify({
    version: 1, url: url.toString(), state: 'success',
    payload: { value: 42 }, expiresAt: 2_000_000, lastModified: null
  }));
  let calls = 0;
  const client = createMetClient(async () => {
    calls++;
    return Response.json({ value: 7 });
  }, () => 1_000_000, { directory });
  assert.deepEqual(await client(url), { value: 42 });
  assert.deepEqual(await client.withMetadata(url), { data: { value: 42 }, retrievedAt: null });
  const db = new DatabaseSync(path.join(directory, 'met-cache.sqlite'), { readOnly: true });
  try {
    const row = db.prepare('SELECT record FROM met_cache WHERE cache_key = ?').get(key);
    assert.deepEqual(JSON.parse(row.record).payload, { value: 42 });
  } finally {
    db.close();
  }
  await assert.rejects(access(path.join(directory, `${key}.json`)), { code: 'ENOENT' });
  assert.equal(calls, 0);
});

test('ældre cooldown med ukendt oprindelse kræver gennemgang efter import', async (t) => {
  const directory = await createCacheDirectory(t);
  const url = new URL('https://api.met.no/weatherapi/locationforecast/2.0/complete?lat=55.0&lon=12.0');
  const key = createHash('sha256').update(url.toString()).digest('hex');
  await writeFile(path.join(directory, `${key}.json`), JSON.stringify({
    version: 1, url: url.toString(), state: 'cooldown', retryAt: 2_000_000,
    hasPrevious: true, previousPayload: { value: 42 },
    previousLastModified: 'Sat, 19 Dec 2026 12:00:00 GMT'
  }));
  let now = 1_999_999;
  let calls = 0;
  const client = createMetClient(async (_url, options) => {
    calls++;
    assert.equal(options.headers['If-Modified-Since'], 'Sat, 19 Dec 2026 12:00:00 GMT');
    return new Response(null, { status: 304 });
  }, () => now, { directory });
  await assert.rejects(client(url), /unknown deadlines/);
  now += 30 * 24 * 60 * 60 * 1000;
  await assert.rejects(client(url), /unknown deadlines/);
  assert.equal(calls, 0);
});

test('bevarer en importeret blokeret tilstand til administratorgennemgang', async (t) => {
  const directory = await createCacheDirectory(t);
  const url = new URL('https://api.met.no/weatherapi/locationforecast/2.0/complete');
  const key = createHash('sha256').update(url.toString()).digest('hex');
  await writeFile(path.join(directory, `${key}.json`), JSON.stringify({
    version: 1, url: url.toString(), state: 'blocked', blockedAt: 1_000_000
  }));
  let calls = 0;
  const client = createMetClient(async () => {
    calls++;
    return Response.json({ value: 1 });
  }, () => 10_000_000, { directory });
  await assert.rejects(client(url), /legacy blocked state/);
  await assert.rejects(access(path.join(directory, `${key}.json`)), { code: 'ENOENT' });
  assert.equal(calls, 0);
});

test('koordinerer forskellige klienter via den delte cache under samtidige kald', async (t) => {
  const directory = await createCacheDirectory(t);
  const now = 1_000_000;
  let calls = 0;
  let markStarted;
  let completeFetch;
  const started = new Promise((resolve) => { markStarted = resolve; });
  const waiting = new Promise((resolve) => { completeFetch = resolve; });
  const fetchImpl = async () => {
    calls++;
    markStarted();
    await waiting;
    return new Response(JSON.stringify({ value: 7 }), {
      headers: { Expires: new Date(now + 3_600_000).toUTCString() }
    });
  };
  const url = new URL('https://api.met.no/weatherapi/locationforecast/2.0/complete?lat=55.0&lon=12.0');
  const first = createMetClient(fetchImpl, () => now, { directory });
  const second = createMetClient(fetchImpl, () => now, { directory });

  const firstRequest = first(url);
  await started;
  const secondRequest = second(url);
  completeFetch();
  assert.deepEqual(await Promise.all([firstRequest, secondRequest]), [{ value: 7 }, { value: 7 }]);
  assert.equal(calls, 1);
});

test('afviser en beskadiget persistent cache uden at omgå den med et leverandørkald', async (t) => {
  const directory = await createCacheDirectory(t);
  const url = new URL('https://api.met.no/weatherapi/locationforecast/2.0/complete?lat=55.0&lon=12.0');
  const key = createHash('sha256').update(url.toString()).digest('hex');
  await writeFile(path.join(directory, `${key}.json`), '{invalid');
  let calls = 0;
  const client = createMetClient(async () => {
    calls++;
    return Response.json({ value: 1 });
  }, undefined, { directory });

  await assert.rejects(client(url), /MET cache is unreadable/);
  assert.equal(calls, 0);
});

test('et ældre afbrudt kald uden sikre headers blokerer fortsat efter lang tid', async (t) => {
  const directory = await createCacheDirectory(t);
  const url = 'https://api.met.no/weatherapi/locationforecast/2.0/complete';
  const key = createHash('sha256').update(url).digest('hex');
  await writeFile(path.join(directory, `${key}.json`), JSON.stringify({
    version: 1, url, state: 'in-progress', startedAt: 1_000_000
  }));
  let now = 2_799_999;
  let calls = 0;
  const get = createMetCacheStore({ directory, now: () => now });
  const load = async () => {
    calls++;
    return { payload: 42, expiresAt: now + 60_000, lastModified: null };
  };
  await assert.rejects(get(url, load), /unknown deadlines/);
  assert.equal(calls, 0);
  now += 30 * 24 * 60 * 60 * 1000;
  await assert.rejects(createMetCacheStore({ directory, now: () => now })(url, load), /unknown deadlines/);
  assert.equal(calls, 0);
});

test('nedbrud før headers blokerer genforsøg efter genstart', async (t) => {
  const directory = await createCacheDirectory(t);
  const url = 'https://api.met.no/weatherapi/locationforecast/2.0/complete';
  const moduleUrl = new URL('../src/lib/server/met-cache-store.js', import.meta.url).href;
  const script = `
    import { createMetCacheStore } from ${JSON.stringify(moduleUrl)};
    const get = createMetCacheStore({ directory: process.argv[1], now: () => 1_000_000 });
    await get(${JSON.stringify(url)}, async () => {
      process.stdout.write('ready\\n');
      setInterval(() => {}, 1000);
      await new Promise(() => {});
    });
  `;
  const child = spawn(process.execPath, ['--input-type=module', '--eval', script, directory], {
    stdio: ['ignore', 'pipe', 'pipe']
  });
  t.after(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
  });
  const exit = once(child, 'exit');
  await Promise.race([
    once(child.stdout, 'data'),
    exit.then(([code]) => { throw new Error(`child exited before acquiring lock: ${code}`); })
  ]);
  child.kill();
  await exit;
  let calls = 0;
  const get = createMetCacheStore({ directory, now: () => 10_000_000_000 });
  await assert.rejects(get(url, async () => { calls++; }), /unknown deadlines/);
  assert.equal(calls, 0);
});

test('en loader uden registrerede headers kan ikke gemme et svar', async (t) => {
  const directory = await createCacheDirectory(t);
  const url = 'https://api.met.no/weatherapi/locationforecast/2.0/complete';
  const get = createMetCacheStore({ directory, now: () => 1_000_000 });
  await assert.rejects(get(url, async () => ({
    payload: 42, expiresAt: 2_000_000, lastModified: null
  })), /response deadlines are unknown/);
  let calls = 0;
  await assert.rejects(get(url, async () => { calls++; }), /unknown deadlines/);
  assert.equal(calls, 0);
});

test('frigiver låsen ved procesnedbrud og overholder gemt Expires før nyt kald', async (t) => {
  const directory = await createCacheDirectory(t);
  const url = 'https://api.met.no/weatherapi/locationforecast/2.0/complete';
  const moduleUrl = new URL('../src/lib/server/met-cache-store.js', import.meta.url).href;
  const script = `
    import { createMetCacheStore } from ${JSON.stringify(moduleUrl)};
    const get = createMetCacheStore({ directory: process.argv[1], now: () => 1_000_000 });
    await get(${JSON.stringify(url)}, async (_previous, policy) => {
      await policy.observeResponse(new Headers({ Expires: new Date(4_600_000).toUTCString() }));
      process.stdout.write('ready\\n');
      setInterval(() => {}, 1000);
      await new Promise(() => {});
    });
  `;
  const child = spawn(process.execPath, ['--input-type=module', '--eval', script, directory], {
    stdio: ['ignore', 'pipe', 'pipe']
  });
  t.after(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
  });
  const exit = once(child, 'exit');
  await Promise.race([
    once(child.stdout, 'data'),
    exit.then(([code]) => { throw new Error(`child exited before acquiring lock: ${code}`); })
  ]);

  let now = 2_800_000;
  let calls = 0;
  const get = createMetCacheStore({ directory, now: () => now });
  const load = async (_previous, policy) => {
    calls++;
    await policy.observeResponse(new Headers());
    return { payload: 42, expiresAt: now + 60_000, lastModified: null };
  };
  const pending = get(url, load);
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.equal(calls, 0);
  child.kill();
  await exit;
  await assert.rejects(pending, /interrupted request cooldown/);
  assert.equal(calls, 0);
  now = 4_600_000;
  assert.equal((await get(url, load)).payload, 42);
  assert.equal(calls, 1);
});
