import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { createMetClient } from '../src/lib/server/met.js';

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

test('cacher ikke et fejlsvar', async (t) => {
  const directory = await createCacheDirectory(t);
  let calls = 0;
  const getJson = createMetClient(async () => {
    calls++;
    return calls === 1
      ? new Response('', { status: 503 })
      : new Response(JSON.stringify({ ok: true }));
  }, undefined, { directory });
  const url = new URL('https://api.met.no/weatherapi/subseasonal/1.0/complete');
  await assert.rejects(getJson(url), /HTTP 503/);
  assert.deepEqual(await getJson(url), { ok: true });
  assert.equal(calls, 2);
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
