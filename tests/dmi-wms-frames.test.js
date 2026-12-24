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

test('collects only the nearest current forecast frame and deduplicates it', async (t) => {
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
  assert.deepEqual(await collect(undefined, undefined, 'precip_eu'), { saved: 1, attempts: 1 });
  assert.equal(requests[0].url.searchParams.get('LAYERS'), 'precip_eu');
  assert.equal(requests[0].url.searchParams.get('TIME'), new Date(future).toISOString());
  assert.equal(requests[0].url.searchParams.get('REFERENCE_TIME'), new Date(now - 2 * 60 * 60_000).toISOString());
  assert.equal(requests[0].url.searchParams.get('BBOX'), '-300000,-4050000,400000,-3350000');
  assert.equal(requests[0].options.redirect, 'error');
  assert.deepEqual(await collect(undefined, undefined, 'precip_eu'), { saved: 0, attempts: 0 });
  assert.equal(requests.length, 1);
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
  assert.deepEqual(await collect(undefined, undefined, 'radar'), { saved: 1, attempts: 1 });
  assert.equal(time, new Date(now).toISOString());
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
