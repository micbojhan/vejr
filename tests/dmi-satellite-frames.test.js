import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import test from 'node:test';
import { PNG } from 'pngjs';
import { createDmiSatelliteFrameCollector, createDmiSatelliteFrameStore, satelliteLayers } from '../src/lib/server/dmi-satellite-frames.js';

async function directory(t) {
  const dir = path.resolve(`.env.dmi-satellite-test-${randomUUID()}`);
  await mkdir(dir);
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function png(width = 512) {
  return PNG.sync.write(new PNG({ width, height: 512 }));
}

function capabilities(now, missing = '') {
  const times = [now - 15 * 60_000, now, now - 15 * 60_000, now + 60_000]
    .map((time) => new Date(time).toISOString()).join(',');
  return `<WMT_MS_Capabilities><Capability><Layer>${satelliteLayers.filter((layer) => layer !== missing)
    .map((layer) => `<Layer><Name>${layer}</Name><Extent name="time">${times}</Extent></Layer>`).join('')}
    </Layer></Capability></WMT_MS_Capabilities>`;
}

test('archives per-layer observation times, deduplicates, sorts and expires by capture time', async (t) => {
  let now = Date.parse('2026-12-19T13:00:00Z');
  const store = createDmiSatelliteFrameStore({ directory: await directory(t), now: () => now });
  const image = png();
  await store.save({ layer: 'msg_ir', time: now, capturedAt: now, image });
  assert.deepEqual(await store.save({ layer: 'msg_ir', time: now, capturedAt: now, image }), { saved: false });
  await store.save({ layer: 'msg_ir', time: now - 1, capturedAt: now, image });
  await store.save({ layer: 'msg_hrv', time: now, image });
  assert.deepEqual(await store.listRecent('msg_ir'), [
    { time: now - 1, capturedAt: now, url: `/api/dmi-satellite-frames/msg_ir/${now - 1}` },
    { time: now, capturedAt: now, url: `/api/dmi-satellite-frames/msg_ir/${now}` }
  ]);
  assert.deepEqual(await store.get('msg_hrv', now), image);
  assert.equal(await store.get('sattest', now), null);
  await assert.rejects(store.save({ layer: '../foo', time: now, image }), /Invalid satellite layer/);
  await assert.rejects(store.save({ layer: 'msg_ir', time: now, image: png(10) }), /størrelse/);
  await assert.rejects(store.save({ layer: 'msg_ir', time: now, image: Buffer.from('not png') }), /satellitbillede/);
  now += 24 * 60 * 60_000;
  assert.equal((await store.listRecent('msg_ir')).length, 2);
  now++;
  assert.deepEqual(await store.cleanup(), { deleted: 3 });
  assert.equal(await store.get('msg_ir', now - 1), null);
});

test('backfills recent nonfuture frames per layer with fixed WMS requests', async (t) => {
  const now = Date.parse('2026-12-19T13:00:00Z');
  const store = createDmiSatelliteFrameStore({ directory: await directory(t), now: () => now });
  const requests = [], waits = [];
  const archivedUrls = [];
  const collect = createDmiSatelliteFrameCollector({
    now: () => now, store, archiveOnly: () => false, random: () => 0.5,
    wait: async (ms) => waits.push(ms), getCapabilities: async () => ({ xml: capabilities(now) }),
    fetchImpl: async (url, options) => {
      requests.push({ url: new URL(url), options });
      return new Response(png(), { headers: { 'Content-Type': 'image/png' } });
    }
  });
  assert.deepEqual(await collect({ setRequestUrl: (url) => archivedUrls.push(url.toString()) }), { saved: 10, attempts: 10 });
  assert.deepEqual(archivedUrls, requests.map(({ url }) => url.href));
  assert.deepEqual([...new Set(requests.map(({ url }) => url.searchParams.get('LAYERS')))], satelliteLayers);
  assert.deepEqual(waits, Array(9).fill(10_000));
  for (const { url, options } of requests) {
    assert.equal(url.origin + url.pathname, 'https://www.dmi.dk/ZoombareKort/map');
    assert.ok([new Date(now - 15 * 60_000).toISOString(), new Date(now).toISOString()]
      .includes(url.searchParams.get('TIME')));
    assert.equal(url.searchParams.get('SRS'), 'EPSG:3575');
    assert.equal(url.searchParams.get('BBOX'), '-300000,-4050000,400000,-3350000');
    assert.equal(url.searchParams.get('WIDTH'), '512');
    assert.equal(url.searchParams.get('HEIGHT'), '512');
    assert.equal(options.redirect, 'error');
  }
  assert.deepEqual(await collect(), { saved: 0, attempts: 0 });
  assert.equal(requests.length, 10);
});

test('backfills an entire advertised satellite sequence over bounded rounds without duplicate downloads', async (t) => {
  const now = Date.parse('2026-12-24T20:00:00Z');
  const store = createDmiSatelliteFrameStore({ directory: await directory(t), now: () => now });
  const times = Array.from({ length: 60 }, (_, index) => now - index * 5 * 60_000);
  const metadata = `<WMT_MS_Capabilities><Capability><Layer><Layer><Name>msg_ir</Name>
    <Extent name="time">${times.map((time) => new Date(time).toISOString()).join(',')}</Extent>
    </Layer></Layer></Capability></WMT_MS_Capabilities>`;
  const requested = [];
  const collect = createDmiSatelliteFrameCollector({
    now: () => now, store, archiveOnly: () => false, wait: async () => {},
    getCapabilities: async () => ({ xml: metadata }),
    fetchImpl: async (url) => {
      requested.push(Date.parse(new URL(url).searchParams.get('TIME')));
      return new Response(png(), { headers: { 'Content-Type': 'image/png' } });
    }
  });
  assert.deepEqual(await collect(undefined, undefined, 'msg_ir'), { saved: 24, attempts: 24 });
  assert.deepEqual(requested, times.slice(0, 24));
  assert.deepEqual(await collect(undefined, undefined, 'msg_ir'), { saved: 24, attempts: 24 });
  assert.deepEqual(await collect(undefined, undefined, 'msg_ir'), { saved: 12, attempts: 12 });
  assert.deepEqual((await store.listRecent('msg_ir')).map(({ time }) => time), [...times].reverse());
  assert.deepEqual(await collect(undefined, undefined, 'msg_ir'), { saved: 0, attempts: 0 });
});

test('collects one satellite layer for its independent job key', async (t) => {
  const now = Date.parse('2026-12-19T13:00:00Z');
  const store = createDmiSatelliteFrameStore({ directory: await directory(t), now: () => now });
  const requestedLayers = [];
  const collect = createDmiSatelliteFrameCollector({
    now: () => now, store, archiveOnly: () => false, wait: async () => {},
    getCapabilities: async () => ({ xml: capabilities(now) }),
    fetchImpl: async (url) => {
      requestedLayers.push(new URL(url).searchParams.get('LAYERS'));
      return new Response(png(), { headers: { 'Content-Type': 'image/png' } });
    }
  });
  assert.deepEqual(await collect(undefined, undefined, 'msg_ir'), { saved: 2, attempts: 2 });
  assert.deepEqual(requestedLayers, ['msg_ir', 'msg_ir']);
  await assert.rejects(collect(undefined, undefined, 'unknown'), /Invalid satellite layer/);
});

test('preserves successes on metadata or image errors and stops on provider throttling', async (t) => {
  const now = Date.parse('2026-12-19T13:00:00Z');
  const store = createDmiSatelliteFrameStore({ directory: await directory(t), now: () => now });
  let calls = 0;
  const collect = createDmiSatelliteFrameCollector({
    now: () => now, store, archiveOnly: () => false, wait: async () => {},
    getCapabilities: async () => ({ xml: capabilities(now, 'cloud_top') }),
    fetchImpl: async () => {
      calls++;
      return calls === 1 ? new Response('invalid', { headers: { 'Content-Type': 'image/png' } })
        : new Response(png(), { headers: { 'Content-Type': 'image/png' } });
    }
  });
  await assert.rejects(collect(), /msg_hrv.*satellitbillede.*cloud_top/);
  assert.equal(calls, 7);
  assert.equal((await store.listRecent('msg_ir')).length, 2);
  let delay;
  calls = 0;
  const throttled = createDmiSatelliteFrameCollector({
    now: () => now, store, archiveOnly: () => false, wait: async () => {},
    getCapabilities: async () => ({ xml: capabilities(now) }),
    fetchImpl: async () => { calls++; return new Response('', { status: 429, headers: { 'Retry-After': '3600' } }); }
  });
  await assert.rejects(throttled({ setMinimumDelay: (value) => { delay = value; } }), /HTTP 429/);
  assert.equal(calls, 1);
  assert.equal(delay, 3_600_000);
});

test('never fetches in archive-only mode and stops starting requests on shutdown', async () => {
  let calls = 0, saved = 0, stopping = false;
  const now = Date.parse('2026-12-19T13:00:00Z');
  const store = { cleanup: async () => {}, has: async () => false, save: async () => { saved++; return { saved: true }; } };
  const options = { now: () => now, store, getCapabilities: async () => ({ xml: capabilities(now) }),
    fetchImpl: async () => { calls++; stopping = true; return new Response(png(), { headers: { 'Content-Type': 'image/png' } }); } };
  await assert.rejects(createDmiSatelliteFrameCollector({ ...options, archiveOnly: () => true })(), /archive-only/);
  assert.equal(calls, 0);
  await assert.rejects(createDmiSatelliteFrameCollector({ ...options, archiveOnly: () => false })(undefined, () => stopping), /shutdown/);
  assert.equal(calls, 1);
  assert.equal(saved, 1);
});

test('rejects stale metadata and oversized images without archiving', async () => {
  const now = Date.parse('2026-12-19T13:00:00Z');
  let calls = 0, saved = 0;
  const store = { cleanup: async () => {}, has: async () => false, save: async () => { saved++; } };
  const base = { now: () => now, store, archiveOnly: () => false, wait: async () => {} };
  await assert.rejects(createDmiSatelliteFrameCollector({
    ...base, getCapabilities: async () => ({ xml: capabilities(now - 2 * 60 * 60_000) }),
    fetchImpl: async () => { calls++; }
  })(), /aktuelt satellittidspunkt/);
  assert.equal(calls, 0);
  await assert.rejects(createDmiSatelliteFrameCollector({
    ...base, getCapabilities: async () => ({ xml: capabilities(now) }),
    fetchImpl: async () => { calls++; return new Response(Buffer.alloc(2 * 1024 * 1024 + 1), {
      headers: { 'Content-Type': 'image/png' }
    }); }
  })(), /for stort satellitbillede/);
  assert.equal(calls, 5);
  assert.equal(saved, 0);
});

test('local routes list and serve archived frames with validation and no upstream requests', async (t) => {
  const dir = await directory(t);
  const storeUrl = new URL('../src/lib/server/dmi-satellite-frames.js', import.meta.url).href;
  const listUrl = new URL('../src/routes/api/dmi-satellite-frames/[layer]/+server.js', import.meta.url).href;
  const imageUrl = new URL('../src/routes/api/dmi-satellite-frames/[layer]/[time]/+server.js', import.meta.url).href;
  const script = `
    import assert from 'node:assert/strict';
    import { PNG } from 'pngjs';
    process.chdir(process.argv[1]);
    globalThis.fetch = () => { throw new Error('unexpected upstream'); };
    const { dmiSatelliteFrameStore: store } = await import(${JSON.stringify(storeUrl)});
    const { GET: list } = await import(${JSON.stringify(listUrl)});
    const { GET: image } = await import(${JSON.stringify(imageUrl)});
    const time = Date.now();
    await store.save({ layer: 'msg_ir', time, capturedAt: time, image: PNG.sync.write(new PNG({ width: 512, height: 512 })) });
    const result = await list({ params: { layer: 'msg_ir' } });
    assert.deepEqual(await result.json(), { frames: [{ time, capturedAt: time, url: '/api/dmi-satellite-frames/msg_ir/' + time }] });
    assert.equal((await list({ params: { layer: 'bad' } })).status, 400);
    const response = await image({ params: { layer: 'msg_ir', time: String(time) } });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'image/png');
    assert.equal((await image({ params: { layer: 'msg_ir', time: 'abc' } })).status, 400);
    assert.equal((await image({ params: { layer: 'msg_ir', time: String(time + 1) } })).status, 404);
  `;
  await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', script, dir], { cwd: process.cwd() });
    let stderr = '';
    child.stderr.on('data', (data) => { stderr += data; });
    child.on('error', reject);
    child.on('close', (code) => code === 0 ? resolve() : reject(new Error(stderr)));
  });
});
