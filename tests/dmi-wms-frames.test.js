import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import test from 'node:test';
import { PNG } from 'pngjs';
import { createDmiWmsFrameCollector, createDmiWmsFrameStore } from '../src/lib/server/dmi-wms-frames.js';

async function directory(t) {
  const dir = path.resolve(`.env.dmi-wms-test-${randomUUID()}`);
  await mkdir(dir);
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function png() {
  return PNG.sync.write(new PNG({ width: 512, height: 512 }));
}

function capabilities(now) {
  const instant = new Date(now).toISOString();
  const earlier = new Date(now - 5 * 60_000).toISOString();
  const older = new Date(now - 60 * 60_000).toISOString();
  const future = new Date(now + 60 * 60_000).toISOString();
  return `<WMT_MS_Capabilities><Capability><Layer>
    <Layer><Name>radar</Name><Extent name="time">${older},${earlier},${instant},${future}</Extent></Layer>
    <Layer><Name>precip_eu</Name>
      <Extent name="time">${older},${instant},${future}</Extent>
      <Extent name="reference_time" default="${new Date(now - 2 * 60 * 60_000).toISOString()}">latest</Extent>
    </Layer>
  </Layer></Capability></WMT_MS_Capabilities>`;
}

test('stores DMI WMS frames per layer and model run for 24 hours', async (t) => {
  let now = Date.parse('2026-12-24T20:00:00Z');
  const store = createDmiWmsFrameStore({ directory: await directory(t), now: () => now });
  const image = png();
  assert.deepEqual(await store.save({ layer: 'radar', time: now, image }), { saved: true });
  assert.deepEqual(await store.save({ layer: 'radar', time: now, image }), { saved: false });
  await store.save({ layer: 'precip_eu', time: now, referenceTime: now - 60_000, image });
  assert.deepEqual(await store.listRecent('radar'), [{
    time: now, referenceTime: 0, capturedAt: now, url: `/api/dmi-wms-frames/radar/0-${now}`
  }]);
  assert.deepEqual(await store.get('precip_eu', now, now - 60_000), image);
  assert.equal(await store.get('precip_eu', now, now), null);
  await assert.rejects(store.save({ layer: 'bad', time: now, image }), /Invalid DMI WMS layer/);
  now += 24 * 60 * 60_000;
  assert.equal((await store.listRecent('radar')).length, 1);
  now++;
  assert.deepEqual(await store.cleanup(), { deleted: 2 });
});

test('collects every advertised forecast time, including future frames, and deduplicates them', async (t) => {
  const now = Date.parse('2026-12-24T20:00:00Z');
  const store = createDmiWmsFrameStore({ directory: await directory(t), now: () => now });
  const requests = [];
  const collect = createDmiWmsFrameCollector({
    now: () => now, store, archiveOnly: () => false, wait: async () => {},
    getCapabilities: async () => ({ xml: capabilities(now)
      .replaceAll(new Date(now).toISOString(), new Date(now + 30 * 60_000).toISOString()) }),
    fetchImpl: async (url, options) => {
      requests.push({ url: new URL(url), options });
      return new Response(png(), { headers: { 'Content-Type': 'image/png' } });
    }
  });
  const future = now + 30 * 60_000;
  assert.deepEqual(await collect(undefined, undefined, 'precip_eu'), { saved: 3, attempts: 3 });
  assert.equal(requests[0].url.searchParams.get('LAYERS'), 'precip_eu');
  assert.deepEqual(requests.map(({ url }) => url.searchParams.get('TIME')), [
    now - 60 * 60_000, future, now + 60 * 60_000
  ].map((time) => new Date(time).toISOString()));
  assert.equal(requests[0].url.searchParams.get('REFERENCE_TIME'), new Date(now - 2 * 60 * 60_000).toISOString());
  assert.equal(requests[0].url.searchParams.get('BBOX'), '-300000,-4050000,400000,-3350000');
  assert.equal(requests[0].options.redirect, 'error');
  assert.deepEqual(await collect(undefined, undefined, 'precip_eu'), { saved: 0, attempts: 0 });
  assert.equal(requests.length, 3);
});

test('collects observations without model reference times and rejects stale forecasts', async (t) => {
  const now = Date.parse('2026-12-24T20:00:00Z');
  const store = createDmiWmsFrameStore({ directory: await directory(t), now: () => now });
  let time;
  const collect = createDmiWmsFrameCollector({
    now: () => now, store, archiveOnly: () => false, wait: async () => {},
    getCapabilities: async () => ({ xml: capabilities(now) }),
    fetchImpl: async (url) => {
      time = new URL(url).searchParams.get('TIME');
      return new Response(png(), { headers: { 'Content-Type': 'image/png' } });
    }
  });
  assert.deepEqual(await collect(undefined, undefined, 'radar'), { saved: 3, attempts: 3 });
  assert.equal(time, new Date(now - 60 * 60_000).toISOString());
  const stale = capabilities(now).replace(
    new Date(now - 2 * 60 * 60_000).toISOString(),
    new Date(now - 13 * 60 * 60_000).toISOString()
  );
  const rejectStale = createDmiWmsFrameCollector({
    now: () => now, store, archiveOnly: () => false,
    getCapabilities: async () => ({ xml: stale }), fetchImpl: async () => { throw new Error('unexpected request'); }
  });
  await assert.rejects(rejectStale(undefined, undefined, 'precip_eu'), /aktuel WMS-prognose/);
});

test('backfills at most 24 missing observations per round, newest first, and lists by source time', async (t) => {
  const now = Date.parse('2026-12-24T20:00:00Z');
  const store = createDmiWmsFrameStore({ directory: await directory(t), now: () => now });
  const times = Array.from({ length: 50 }, (_, index) => now - index * 5 * 60_000);
  const metadata = `<WMT_MS_Capabilities><Capability><Layer><Layer><Name>radar</Name>
    <Extent name="time">${[...times, now + 60_000, now - 25 * 60 * 60_000]
      .map((time) => new Date(time).toISOString()).join(',')}</Extent>
    </Layer></Layer></Capability></WMT_MS_Capabilities>`;
  const requested = [];
  const collect = createDmiWmsFrameCollector({
    now: () => now, store, archiveOnly: () => false, wait: async () => {},
    getCapabilities: async () => ({ xml: metadata }),
    fetchImpl: async (url) => {
      requested.push(Date.parse(new URL(url).searchParams.get('TIME')));
      return new Response(png(), { headers: { 'Content-Type': 'image/png' } });
    }
  });
  assert.deepEqual(await collect(undefined, undefined, 'radar'), { saved: 24, attempts: 24 });
  assert.deepEqual(requested, times.slice(0, 24));
  assert.deepEqual(await collect(undefined, undefined, 'radar'), { saved: 24, attempts: 24 });
  assert.deepEqual(await collect(undefined, undefined, 'radar'), { saved: 2, attempts: 2 });
  assert.deepEqual((await store.listRecent('radar')).map(({ time }) => time), [...times].reverse());
  assert.deepEqual(await collect(undefined, undefined, 'radar'), { saved: 0, attempts: 0 });
});

test('preserves successful WMS frames after one image fails and honors provider throttling', async (t) => {
  const now = Date.parse('2026-12-24T20:00:00Z');
  const store = createDmiWmsFrameStore({ directory: await directory(t), now: () => now });
  let calls = 0;
  const options = { now: () => now, store, archiveOnly: () => false, wait: async () => {},
    getCapabilities: async () => ({ xml: capabilities(now) }) };
  const collect = createDmiWmsFrameCollector({
    ...options,
    fetchImpl: async () => {
      calls++;
      return new Response(calls === 2 ? 'invalid' : png(), { headers: { 'Content-Type': 'image/png' } });
    }
  });
  await assert.rejects(collect(undefined, undefined, 'radar'), /Ugyldigt DMI WMS-billede/);
  assert.equal(calls, 3);
  assert.equal((await store.listRecent('radar')).length, 2);
  let delay;
  const throttled = createDmiWmsFrameCollector({
    ...options,
    fetchImpl: async () => new Response('', { status: 429, headers: { 'Retry-After': '3600' } })
  });
  await assert.rejects(throttled({ setMinimumDelay: (value) => { delay = value; } }, undefined, 'radar'), /HTTP 429/);
  assert.equal(delay, 3_600_000);
});

test('local routes list and serve archived WMS frames without upstream requests', async (t) => {
  const dir = await directory(t);
  const storeUrl = new URL('../src/lib/server/dmi-wms-frames.js', import.meta.url).href;
  const listUrl = new URL('../src/routes/api/dmi-wms-frames/[layer]/+server.js', import.meta.url).href;
  const imageUrl = new URL('../src/routes/api/dmi-wms-frames/[layer]/[key]/+server.js', import.meta.url).href;
  const script = `
    import assert from 'node:assert/strict';
    import { PNG } from 'pngjs';
    process.chdir(process.argv[1]);
    globalThis.fetch = () => { throw new Error('unexpected upstream'); };
    const { dmiWmsFrameStore: store } = await import(${JSON.stringify(storeUrl)});
    const { GET: list } = await import(${JSON.stringify(listUrl)});
    const { GET: image } = await import(${JSON.stringify(imageUrl)});
    const time = Date.now();
    await store.save({ layer: 'radar', time, image: PNG.sync.write(new PNG({ width: 512, height: 512 })) });
    const result = await list({ params: { layer: 'radar' } });
    assert.deepEqual(await result.json(), { frames: [{
      time, referenceTime: 0, capturedAt: (await store.listRecent('radar'))[0].capturedAt,
      url: '/api/dmi-wms-frames/radar/0-' + time
    }] });
    assert.equal((await list({ params: { layer: 'bad' } })).status, 400);
    const response = await image({ params: { layer: 'radar', key: '0-' + time } });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'image/png');
    assert.equal((await image({ params: { layer: 'radar', key: 'broken' } })).status, 400);
    assert.equal((await image({ params: { layer: 'radar', key: '0-' + (time + 1) } })).status, 404);
  `;
  const result = spawn(process.execPath, ['--input-type=module', '-e', script, dir], {
    cwd: process.cwd(), encoding: 'utf8', timeout: 30_000
  });
  const exited = new Promise((resolve, reject) => {
    result.on('error', reject);
    result.on('close', resolve);
  });
  let stdout = '';
  let stderr = '';
  for await (const chunk of result.stdout) stdout += chunk;
  for await (const chunk of result.stderr) stderr += chunk;
  const code = await exited;
  assert.equal(code, 0, `${stdout}\n${stderr}`);
});
