import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { createNordicRadarClient } from '../src/lib/server/nordic-radar.js';

const gif = Buffer.from('GIF89a');

async function createCacheDirectory(t) {
  const directory = await mkdtemp(path.resolve('.env.met-radar-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test('deler radarens persistente cache efter genstart og genvaliderer ved Expires', async (t) => {
  let now = 1_000_000;
  const directory = await createCacheDirectory(t);
  const requests = [];
  const fetchImpl = async (url, options) => {
    requests.push(options);
    if (requests.length === 1) {
      return new Response(gif, {
        headers: {
          'Content-Type': 'image/gif',
          'Last-Modified': 'Sat, 19 Dec 2026 12:00:00 GMT',
          Expires: new Date(now + 600_000).toUTCString()
        }
      });
    }
    return new Response(null, { status: 304 });
  };
  const firstClient = createNordicRadarClient(fetchImpl, () => now, { directory });
  assert.deepEqual((await firstClient()).image, gif);

  const restartedClient = createNordicRadarClient(fetchImpl, () => now, { directory });
  now += 599_999;
  assert.deepEqual((await restartedClient()).image, gif);
  assert.equal(requests.length, 1);
  now++;
  assert.deepEqual((await restartedClient()).image, gif);
  assert.equal(requests.length, 2);
  assert.equal(requests[1].headers['If-Modified-Since'], 'Sat, 19 Dec 2026 12:00:00 GMT');
  now += 299_999;
  await restartedClient();
  assert.equal(requests.length, 2);
  now++;
  await restartedClient();
  assert.equal(requests.length, 3);
});

test('genoptager radar efter et ugyldigt svar og cooldown', async (t) => {
  const directory = await createCacheDirectory(t);
  let now = 0;
  let calls = 0;
  const client = createNordicRadarClient(async () => {
    calls++;
    return calls === 1
      ? new Response('not a gif', { headers: { 'Content-Type': 'image/gif' } })
      : new Response(gif, { headers: { 'Content-Type': 'image/gif' } });
  }, () => now, { directory });

  await assert.rejects(client(), /ugyldigt GIF-radarbillede/);
  await assert.rejects(client(), /cooldown/);
  assert.equal(calls, 1);
  now += 300_000;
  assert.deepEqual((await client()).image, gif);
  assert.equal(calls, 2);
});

test('bevarer det seneste radarbillede til genvalidering efter en midlertidig fejl', async (t) => {
  const directory = await createCacheDirectory(t);
  let now = 0;
  let calls = 0;
  const client = createNordicRadarClient(async (_url, options) => {
    calls++;
    if (calls === 1) return new Response(gif, {
      headers: { 'Content-Type': 'image/gif', 'Last-Modified': 'Sat, 19 Dec 2026 12:00:00 GMT' }
    });
    assert.equal(options.headers['If-Modified-Since'], 'Sat, 19 Dec 2026 12:00:00 GMT');
    return calls === 2 ? new Response('', { status: 503 }) : new Response(null, { status: 304 });
  }, () => now, { directory });

  assert.deepEqual((await client()).image, gif);
  now += 300_000;
  await assert.rejects(client(), /HTTP 503/);
  now += 300_000;
  const restarted = createNordicRadarClient(async (_url, options) => {
    calls++;
    assert.equal(options.headers['If-Modified-Since'], 'Sat, 19 Dec 2026 12:00:00 GMT');
    return new Response(null, { status: 304 });
  }, () => now, { directory });
  assert.deepEqual((await restarted()).image, gif);
  assert.equal(calls, 3);
});

test('radarens Retry-After-cooldown deles efter genstart', async (t) => {
  const directory = await createCacheDirectory(t);
  let now = 1_000_000;
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    return calls === 1
      ? new Response('', { status: 429, headers: { 'Retry-After': '600' } })
      : new Response(gif, { headers: { 'Content-Type': 'image/gif' } });
  };
  await assert.rejects(createNordicRadarClient(fetchImpl, () => now, { directory })(), /HTTP 429/);
  const restarted = createNordicRadarClient(fetchImpl, () => now, { directory });
  now += 599_999;
  await assert.rejects(restarted(), /cooldown/);
  assert.equal(calls, 1);
  now++;
  assert.deepEqual((await restarted()).image, gif);
  assert.equal(calls, 2);
});

test('radartimeout før headers blokerer genforsøg også efter genstart', async (t) => {
  const directory = await createCacheDirectory(t);
  let now = 0;
  let calls = 0;
  const client = createNordicRadarClient(async () => {
    calls++;
    if (calls === 1) throw new Error('request timeout');
    return new Response(gif, { headers: { 'Content-Type': 'image/gif' } });
  }, () => now, { directory });
  await assert.rejects(client(), /request timeout/);
  now += 30 * 24 * 60 * 60 * 1000;
  await assert.rejects(createNordicRadarClient(async () => {
    calls++;
    return new Response(gif, { headers: { 'Content-Type': 'image/gif' } });
  }, () => now, { directory })(), /unknown deadlines/);
  assert.equal(calls, 1);
});

test('ugyldig radarudløbstid blokerer selv med en gyldig Retry-After', async (t) => {
  const directory = await createCacheDirectory(t);
  let now = 0;
  let calls = 0;
  const client = createNordicRadarClient(async () => {
    calls++;
    return calls === 1
      ? new Response(gif, { headers: {
        'Content-Type': 'image/gif', Expires: 'invalid', 'Retry-After': '7200'
      } })
      : new Response(gif, { headers: { 'Content-Type': 'image/gif' } });
  }, () => now, { directory });
  await assert.rejects(client(), /invalid Expires or Retry-After/);
  now += 30 * 24 * 60 * 60 * 1000;
  await assert.rejects(client(), /unknown deadlines/);
  assert.equal(calls, 1);
});
