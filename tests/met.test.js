import assert from 'node:assert/strict';
import test from 'node:test';
import { createMetClient } from '../src/lib/server/met.js';

test('overholder udløbstid, deler samtidige kald og genvaliderer med Last-Modified', async () => {
  let now = 1_000_000;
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
  }, () => now);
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

test('cacher ikke et fejlsvar', async () => {
  let calls = 0;
  const getJson = createMetClient(async () => {
    calls++;
    return calls === 1
      ? new Response('', { status: 503 })
      : new Response(JSON.stringify({ ok: true }));
  });
  const url = new URL('https://api.met.no/weatherapi/subseasonal/1.0/complete');
  await assert.rejects(getJson(url), /HTTP 503/);
  assert.deepEqual(await getJson(url), { ok: true });
  assert.equal(calls, 2);
});

test('genbruger ikke en gammel Last-Modified efter et nyt svar uden headeren', async () => {
  let now = 0;
  const requests = [];
  const getJson = createMetClient(async (url, options) => {
    requests.push(options);
    return new Response(JSON.stringify({ value: requests.length }), {
      headers: requests.length === 1 ? { 'Last-Modified': 'Sat, 19 Dec 2026 12:00:00 GMT' } : {}
    });
  }, () => now);
  const url = new URL('https://api.met.no/weatherapi/locationforecast/2.0/complete');
  await getJson(url);
  now += 1_800_000;
  await getJson(url);
  now += 1_800_000;
  await getJson(url);
  assert.equal(requests[1].headers['If-Modified-Since'], 'Sat, 19 Dec 2026 12:00:00 GMT');
  assert.equal(requests[2].headers['If-Modified-Since'], undefined);
});
