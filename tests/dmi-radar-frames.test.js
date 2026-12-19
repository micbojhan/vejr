import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { PNG } from 'pngjs';
import { createDmiRadarFrameCollector, createDmiRadarFrameStore } from '../src/lib/server/dmi-radar-frames.js';

async function directory(t) {
  const dir = await mkdtemp(path.resolve('.env.dmi-radar-frames-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function png() {
  const image = new PNG({ width: 512, height: 512 });
  image.data.fill(255);
  return PNG.sync.write(image);
}

test('stores unique DMI image frames for exactly 24 hours', async (t) => {
  const dir = await directory(t);
  let time = Date.parse('2026-12-19T13:00:00Z');
  const store = createDmiRadarFrameStore({ directory: dir, now: () => time });
  const image = png();
  const firstFrame = time - 3;
  const secondFrame = time - 2;
  const lastFrame = time - 1;
  await store.save({ time: firstFrame, image });
  time++;
  await store.save({ time: secondFrame, image });
  time++;
  await store.save({ time: lastFrame, image });
  assert.deepEqual(await store.get(firstFrame), image);
  assert.deepEqual(await store.save({ time: lastFrame, image }), { saved: false });

  time = Date.parse('2026-12-20T13:00:00.002Z');
  assert.deepEqual(await store.cleanup(), { deleted: 2 });
  assert.deepEqual((await store.listRecent()).map((frame) => frame.time), [lastFrame]);
  assert.deepEqual(await store.get(firstFrame), null);
  time++;
  assert.deepEqual(await store.cleanup(), { deleted: 1 });
  assert.deepEqual(await store.listRecent(), []);
});

test('collects only the latest current prectype PNG using the legacy DMI map extent', async () => {
  const now = Date.parse('2026-12-19T13:00:00Z');
  const observed = new Date(now - 5 * 60_000).toISOString();
  const xml = `<WMT_MS_Capabilities><Capability><Layer><Layer><Name>prectype</Name>
    <Extent name="time">${new Date(now - 10 * 60_000).toISOString()},${observed},${new Date(now + 5 * 60_000).toISOString()}</Extent>
    </Layer></Layer></Capability></WMT_MS_Capabilities>`;
  const image = png();
  const stored = [];
  let requested;
  const collect = createDmiRadarFrameCollector({
    now: () => now,
    store: {
      cleanup: async () => {},
      has: async () => false,
      save: async (frame) => { stored.push(frame); return { saved: true }; }
    },
    getCapabilities: async () => ({ xml }),
    fetchImpl: async (url, options) => {
      requested = { url: new URL(url), options };
      return new Response(image, { headers: { 'Content-Type': 'image/png' } });
    }
  });

  assert.deepEqual(await collect(), { saved: true, time: Date.parse(observed) });
  assert.equal(stored.length, 1);
  assert.equal(stored[0].time, Date.parse(observed));
  assert.equal(stored[0].capturedAt, now);
  assert.deepEqual(stored[0].image, image);
  assert.equal(requested.url.origin, 'https://www.dmi.dk');
  assert.equal(requested.url.pathname, '/ZoombareKort/map');
  assert.equal(requested.url.searchParams.get('REQUEST'), 'GetMap');
  assert.equal(requested.url.searchParams.get('LAYERS'), 'prectype');
  assert.equal(requested.url.searchParams.get('TIME'), observed);
  assert.equal(requested.url.searchParams.get('FORMAT'), 'image/png');
  assert.equal(requested.url.searchParams.get('TRANSPARENT'), 'false');
  assert.equal(requested.url.searchParams.get('WIDTH'), '512');
  assert.equal(requested.url.searchParams.get('HEIGHT'), '512');
  assert.equal(requested.url.searchParams.get('SRS'), 'EPSG:3575');
  assert.equal(requested.url.searchParams.get('BBOX'), '-130000,-3860000,220000,-3570000');
  assert.equal(requested.options.headers.Accept, 'image/png');
});

test('rejects transparent radar pixels so map frames keep their geographical base', async () => {
  const now = Date.parse('2026-12-19T13:00:00Z');
  const xml = `<WMT_MS_Capabilities><Capability><Layer><Layer><Name>prectype</Name>
    <Extent name="time">${new Date(now - 5 * 60_000).toISOString()}</Extent>
    </Layer></Layer></Capability></WMT_MS_Capabilities>`;
  const transparent = new PNG({ width: 512, height: 512 });
  transparent.data.fill(0);
  const collect = createDmiRadarFrameCollector({
    now: () => now,
    store: { cleanup: async () => {}, has: async () => false, save: async () => assert.fail('transparent image was saved') },
    getCapabilities: async () => ({ xml }),
    fetchImpl: async () => new Response(PNG.sync.write(transparent), {
      headers: { 'Content-Type': 'image/png' }
    })
  });
  await assert.rejects(collect(), /geografisk baggrund/);
});

test('does not make extra map requests when DMI has no recent observation image', async () => {
  let calls = 0;
  const collect = createDmiRadarFrameCollector({
    now: () => Date.parse('2026-12-19T13:00:00Z'),
    store: { cleanup: async () => {}, has: async () => false, save: async () => assert.fail('stale image was saved') },
    getCapabilities: async () => ({
      xml: '<WMT_MS_Capabilities><Capability><Layer><Layer><Name>prectype</Name><Extent name="time">2026-12-19T11:00:00Z</Extent></Layer></Layer></Capability></WMT_MS_Capabilities>'
    }),
    fetchImpl: async () => { calls++; return new Response(png(), { headers: { 'Content-Type': 'image/png' } }); }
  });
  await assert.rejects(collect(), /aktuelt observationstidspunkt/);
  assert.equal(calls, 0);
});

test('rejects non-PNG and oversized DMI image responses', async () => {
  const now = Date.parse('2026-12-19T13:00:00Z');
  const xml = `<WMT_MS_Capabilities><Capability><Layer><Layer><Name>prectype</Name>
    <Extent name="time">${new Date(now - 5 * 60_000).toISOString()}</Extent>
    </Layer></Layer></Capability></WMT_MS_Capabilities>`;
  const setup = (fetchImpl) => createDmiRadarFrameCollector({
    now: () => now, store: { cleanup: async () => {}, has: async () => false, save: async () => assert.fail('invalid image was saved') },
    getCapabilities: async () => ({ xml }), fetchImpl
  });
  await assert.rejects(setup(async () => new Response('bad', {
    headers: { 'Content-Type': 'text/html' }
  }))(), /gyldigt radarbillede/);
  await assert.rejects(setup(async () => new Response(Buffer.alloc(512), {
    headers: { 'Content-Type': 'image/png', 'Content-Length': String(2 * 1024 * 1024 + 1) }
  }))(), /gyldigt radarbillede/);
});

test('reuses an already archived DMI frame without fetching the same image again', async () => {
  const now = Date.parse('2026-12-19T13:00:00Z');
  const xml = `<WMT_MS_Capabilities><Capability><Layer><Layer><Name>prectype</Name>
    <Extent name="time">${new Date(now - 5 * 60_000).toISOString()}</Extent>
    </Layer></Layer></Capability></WMT_MS_Capabilities>`;
  let fetches = 0;
  const collect = createDmiRadarFrameCollector({
    now: () => now,
    store: { cleanup: async () => {}, has: async () => true, save: async () => assert.fail('duplicate was saved') },
    getCapabilities: async () => ({ xml }),
    fetchImpl: async () => { fetches++; return new Response(png(), { headers: { 'Content-Type': 'image/png' } }); }
  });
  assert.deepEqual(await collect(), {
    saved: false, time: now - 5 * 60_000, duplicate: true
  });
  assert.equal(fetches, 0);
});
