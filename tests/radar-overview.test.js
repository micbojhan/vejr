import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { createRainviewerClient } from '../src/lib/server/rainviewer.js';
import { createNordicRadarClient } from '../src/lib/server/nordic-radar.js';

const now = Date.parse('2026-12-19T15:00:00Z');
const frames = Array.from({ length: 5 }, (_, i) => ({
  time: now / 1000 - (4 - i) * 600,
  path: `/v2/radar/frame${i}`
}));
const response = (data) => new Response(JSON.stringify(data));

async function createCacheDirectory(t) {
  const directory = await mkdtemp(path.resolve('.env.met-radar-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test('henter og deler RainViewer-tidslinjen og bevarer seneste tidspunkt', async () => {
  let calls = 0;
  const fetchTimeline = createRainviewerClient(async () => {
    calls++;
    return response({ host: 'https://tilecache.rainviewer.com', radar: { past: frames } });
  }, () => now);
  const [first, second] = await Promise.all([fetchTimeline(), fetchTimeline()]);
  assert.deepEqual(first, second);
  assert.deepEqual(first.frames, [frames[0], frames[2], frames[4]]);
  await fetchTimeline();
  assert.equal(calls, 1);
});

test('afviser gamle, fejlformede eller usikre radartidslinjer', async () => {
  const badHost = createRainviewerClient(async () => response({ host: 'https://other.example', radar: { past: frames } }), () => now);
  await assert.rejects(badHost(), /ugyldig/);
  const badPath = createRainviewerClient(async () => response({
    host: 'https://tilecache.rainviewer.com', radar: { past: [...frames, { time: now / 1000, path: '/v2/radar/../wrong' }] }
  }), () => now);
  await assert.rejects(badPath(), /ugyldigt/);
  const stale = createRainviewerClient(async () => response({
    host: 'https://tilecache.rainviewer.com', radar: { past: frames.slice(0, 2) }
  }), () => now + 60_000);
  await assert.rejects(stale(), /for gammel/);
});

test('cacher og genvaliderer MET Norways GIF efter udløb', async (t) => {
  let time = now;
  let calls = 0;
  const directory = await createCacheDirectory(t);
  const image = Buffer.from('GIF89a-test');
  const fetchRadar = createNordicRadarClient(async (url, options) => {
    calls++;
    assert.match(url, /area=nordic/);
    if (calls === 1) return new Response(image, {
      headers: { 'Content-Type': 'image/gif', 'Last-Modified': 'Sat, 19 Dec 2026 14:55:00 GMT' }
    });
    assert.equal(options.headers['If-Modified-Since'], 'Sat, 19 Dec 2026 14:55:00 GMT');
    return new Response(null, { status: 304 });
  }, () => time, { directory });
  const [first, second] = await Promise.all([fetchRadar(), fetchRadar()]);
  assert.deepEqual(first.image, image);
  assert.deepEqual(first, second);
  await fetchRadar();
  assert.equal(calls, 1);
  time += 5 * 60 * 1000;
  const revalidated = await fetchRadar();
  assert.deepEqual(revalidated.image, image);
  assert.equal(calls, 2);
});

test('afviser et MET-svar som ikke er et radarbillede', async (t) => {
  const directory = await createCacheDirectory(t);
  const fetchRadar = createNordicRadarClient(async () => new Response('error', {
    headers: { 'Content-Type': 'image/gif' }
  }), undefined, { directory });
  await assert.rejects(fetchRadar(), /ugyldigt/);
});
