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

test('cacher ikke et ugyldigt radarsvar', async (t) => {
  const directory = await createCacheDirectory(t);
  let now = 1_000_000;
  let calls = 0;
  const client = createNordicRadarClient(async () => {
    calls++;
    return calls === 1
      ? new Response('not a gif', { headers: { 'Content-Type': 'image/gif' } })
      : new Response(gif, { headers: { 'Content-Type': 'image/gif' } });
  }, () => now, { directory });

  await assert.rejects(client(), /ugyldigt GIF-radarbillede/);
  await assert.rejects(client(), /cooldown is active/);
  assert.equal(calls, 1);
  now += 5 * 60_000;
  assert.deepEqual((await client()).image, gif);
  assert.equal(calls, 2);
});

test('et gyldigt GIF med ugyldig Expires fejler lukket', async (t) => {
  const directory = await createCacheDirectory(t);
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    return new Response(gif, {
      headers: { 'Content-Type': 'image/gif', Expires: 'not-a-date' }
    });
  };
  const firstClient = createNordicRadarClient(fetchImpl, () => 1_000_000, { directory });
  await assert.rejects(firstClient(), /did not establish valid upstream cache deadlines/);

  const restartedClient = createNordicRadarClient(fetchImpl, () => 10_000_000_000, { directory });
  await assert.rejects(restartedClient(), /upstream deadlines could not be established/);
  assert.equal(calls, 1);
});

test('radarens Retry-After-cooldown deles efter genstart', async (t) => {
  let now = 1_000_000;
  const directory = await createCacheDirectory(t);
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    return calls === 1
      ? new Response('', {
        status: 429,
        headers: {
          'Retry-After': '600',
          Expires: new Date(now + 300_000).toUTCString()
        }
      })
      : new Response(gif, { headers: { 'Content-Type': 'image/gif' } });
  };
  const firstClient = createNordicRadarClient(fetchImpl, () => now, { directory });
  await assert.rejects(firstClient(), /HTTP 429/);

  const restartedClient = createNordicRadarClient(fetchImpl, () => now, { directory });
  now += 600_000 - 1;
  await assert.rejects(restartedClient(), /cooldown is active/);
  assert.equal(calls, 1);
  now++;
  assert.deepEqual((await restartedClient()).image, gif);
  assert.equal(calls, 2);
});
