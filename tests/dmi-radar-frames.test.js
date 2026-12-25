import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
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

function capabilities(now, observations, forecasts, reference = now - 5 * 60_000) {
  const format = (values) => values.map((value) => new Date(value).toISOString()).join(',');
  return `<WMT_MS_Capabilities><Capability><Layer>
    <Layer><Name>prectype</Name><Extent name="time">${format(observations)}</Extent></Layer>
    <Layer><Name>nowcast_radar</Name><Extent name="time">${format(forecasts)}</Extent>
    <Extent name="reference_time" default="${new Date(reference).toISOString()}">${new Date(reference).toISOString()}</Extent></Layer>
    </Layer></Capability></WMT_MS_Capabilities>`;
}

test('stores observations and forecasts separately for 24 hours and selects current forecasts', async (t) => {
  const dir = await directory(t);
  let time = Date.parse('2026-12-19T13:00:00Z');
  const store = createDmiRadarFrameStore({ directory: dir, now: () => time });
  const image = png();
  const observed = time - 5 * 60_000;
  const forecast = time + 10 * 60_000;
  const reference = time - 5 * 60_000;
  await store.save({ time: observed, image });
  assert.deepEqual(await store.save({ time: observed, image }), { saved: false });
  await store.saveForecast({ time: forecast, referenceTime: reference, image });
  assert.deepEqual(await store.saveForecast({ time: forecast, referenceTime: reference, image }), { saved: false });
  assert.deepEqual(await store.get(observed), image);
  assert.deepEqual(await store.getForecast(forecast, reference), image);
  assert.equal(await store.hasForecast(forecast, reference), true);
  assert.deepEqual((await store.listRecent()).map(({ time, kind, referenceTime }) => ({ time, kind, referenceTime })), [
    { time: observed, kind: 'observation', referenceTime: undefined },
    { time: forecast, kind: 'forecast', referenceTime: reference }
  ]);
  time += 11 * 60_000;
  assert.deepEqual((await store.listRecent()).map((frame) => frame.kind), ['observation']);
  time = Date.parse('2026-12-20T13:00:00Z');
  assert.deepEqual(await store.cleanup(), { deleted: 0 });
  time++;
  assert.deepEqual(await store.cleanup(), { deleted: 2 });
  assert.equal(await store.getForecast(forecast, reference), null);
});

test('retrieves all advertised observation and forecast times beyond 90 minutes', async (t) => {
  const dir = await directory(t);
  const now = Date.parse('2026-12-19T13:00:00Z');
  const reference = now - 5 * 60_000;
  const observed = [now - 100 * 60_000, now - 90 * 60_000, now - 5 * 60_000];
  const forecast = [reference, now + 5 * 60_000, now + 10 * 60_000, now + 95 * 60_000];
  const store = createDmiRadarFrameStore({ directory: dir, now: () => now });
  const requests = [];
  const waits = [];
  const archivedUrls = [];
  const image = png();
  const collect = createDmiRadarFrameCollector({
    now: () => now, store, spacing: 5_000, random: () => 0.5,
    wait: async (delay) => waits.push(delay),
    getCapabilities: async () => ({ xml: capabilities(now, observed, forecast, reference) }),
    fetchImpl: async (input, options) => {
      requests.push({ url: new URL(input), options });
      return new Response(image, { headers: { 'Content-Type': 'image/png' } });
    }
  });
  assert.deepEqual(await collect({ setRequestUrl: (url) => archivedUrls.push(url.toString()) }), { saved: 7, attempts: 7 });
  assert.deepEqual(archivedUrls, requests.map(({ url }) => url.href));
  assert.deepEqual(requests.map(({ url }) => url.searchParams.get('TIME')), [
    ...forecast.map((time) => new Date(time).toISOString()),
    ...observed.toReversed().map((time) => new Date(time).toISOString())
  ]);
  assert.deepEqual(waits, Array(6).fill(10_000));
  assert.ok(requests.every(({ url, options }) => url.origin === 'https://www.dmi.dk' &&
    url.pathname === '/ZoombareKort/map' && url.searchParams.get('BBOX') === '-130000,-3860000,220000,-3570000' &&
    url.searchParams.get('TRANSPARENT') === 'false' && options.headers.Accept === 'image/png'));
  assert.deepEqual(requests.map(({ url }) => url.searchParams.get('LAYERS')),
    ['nowcast_radar', 'nowcast_radar', 'nowcast_radar', 'nowcast_radar', 'prectype', 'prectype', 'prectype']);
  assert.ok((await store.listRecent()).some((frame) => frame.kind === 'forecast' && frame.time === forecast.at(-1)));
  assert.equal(requests[0].url.searchParams.get('REFERENCE_TIME'), new Date(reference).toISOString());
  assert.deepEqual(await collect(), { saved: 0, attempts: 0 });
  assert.equal(requests.length, 7);
});

test('does not request radar observations older than 24 hours', async () => {
  const now = Date.parse('2026-12-24T20:00:00Z');
  const observations = [now - 25 * 60 * 60_000, now - 24 * 60 * 60_000, now];
  const requests = [];
  const collect = createDmiRadarFrameCollector({
    now: () => now,
    store: {
      cleanup: async () => {}, has: async () => false, hasForecast: async () => true,
      save: async () => ({ saved: true })
    },
    getCapabilities: async () => ({ xml: capabilities(now, observations, [now + 5 * 60_000]) }),
    wait: async () => {},
    fetchImpl: async (url) => {
      requests.push(Date.parse(new URL(url).searchParams.get('TIME')));
      return new Response(png(), { headers: { 'Content-Type': 'image/png' } });
    }
  });
  assert.deepEqual(await collect(), { saved: 2, attempts: 2 });
  assert.deepEqual(requests, [now, now - 24 * 60 * 60_000]);
});

test('shutdown saves the active radar frame and starts no further requests', async (t) => {
  const dir = await directory(t);
  const now = Date.parse('2026-12-19T13:00:00Z');
  const store = createDmiRadarFrameStore({ directory: dir, now: () => now });
  let stopping = false;
  let started;
  let release;
  const entered = new Promise((resolve) => { started = resolve; });
  let requests = 0;
  const collect = createDmiRadarFrameCollector({
    now: () => now, store, wait: async () => {},
    getCapabilities: async () => ({ xml: capabilities(now, [], [now + 5 * 60_000, now + 10 * 60_000]) }),
    fetchImpl: async () => {
      requests++;
      started();
      await new Promise((resolve) => { release = resolve; });
      return new Response(png(), { headers: { 'Content-Type': 'image/png' } });
    }
  });
  const collecting = collect(undefined, () => stopping);
  await entered;
  stopping = true;
  release();
  await assert.rejects(collecting, /interrupted by shutdown/);
  assert.equal(requests, 1);
  assert.equal((await store.listRecent()).length, 1);
});

test('collects all five-minute steps across both 90-minute windows', async () => {
  const now = Date.parse('2026-12-19T13:00:00Z');
  const observed = Array.from({ length: 19 }, (_, index) => now - (90 - index * 5) * 60_000);
  const forecast = Array.from({ length: 18 }, (_, index) => now + (index + 1) * 5 * 60_000);
  const image = png();
  const requests = [];
  const saved = [];
  const collect = createDmiRadarFrameCollector({
    now: () => now, wait: async () => {},
    store: {
      cleanup: async () => {}, has: async () => false, hasForecast: async () => false,
      save: async (frame) => { saved.push(frame); return { saved: true }; },
      saveForecast: async (frame) => { saved.push(frame); return { saved: true }; }
    },
    getCapabilities: async () => ({ xml: capabilities(now, observed, forecast) }),
    fetchImpl: async (url) => {
      requests.push(new URL(url));
      return new Response(image, { headers: { 'Content-Type': 'image/png' } });
    }
  });
  assert.deepEqual(await collect(), { saved: 37, attempts: 37 });
  assert.equal(requests.filter((url) => url.searchParams.get('LAYERS') === 'prectype').length, 19);
  assert.equal(requests.filter((url) => url.searchParams.get('LAYERS') === 'nowcast_radar').length, 18);
  assert.equal(saved.length, 37);
});

test('uses newer forecast runs for matching times without removing observations', async (t) => {
  const dir = await directory(t);
  let time = Date.parse('2026-12-19T13:00:00Z');
  const store = createDmiRadarFrameStore({ directory: dir, now: () => time });
  const target = time + 60 * 60_000;
  const oldReference = time - 10 * 60_000;
  await store.save({ time: time - 5 * 60_000, image: png() });
  await store.saveForecast({ time: target, referenceTime: oldReference, image: png() });
  time += 5 * 60_000;
  const reference = time - 5 * 60_000;
  await store.saveForecast({ time: target, referenceTime: reference, image: png() });
  const frames = await store.listRecent();
  assert.deepEqual(frames.map((frame) => frame.kind), ['observation', 'forecast']);
  assert.equal(frames[1].referenceTime, reference);
  assert.equal(frames[1].url, `/api/dmi-radar-frames/forecast-${reference}-${target}`);
  time += 26 * 60_000;
  assert.deepEqual((await store.listRecent()).map((frame) => frame.kind), ['observation']);
});

test('serves saved forecast images through their local URL', async (t) => {
  const dir = await directory(t);
  const storeUrl = new URL('../src/lib/server/dmi-radar-frames.js', import.meta.url).href;
  const routeUrl = new URL('../src/routes/api/dmi-radar-frames/[time]/+server.js', import.meta.url).href;
  const script = `
    import assert from 'node:assert/strict';
    import { PNG } from 'pngjs';
    process.chdir(process.argv[1]);
    const { dmiRadarFrameStore } = await import(${JSON.stringify(storeUrl)});
    const { GET } = await import(${JSON.stringify(routeUrl)});
    const reference = Date.now() - 300000;
    const time = reference + 600000;
    const png = new PNG({ width: 512, height: 512 });
    png.data.fill(255);
    await dmiRadarFrameStore.saveForecast({ time, referenceTime: reference, image: PNG.sync.write(png) });
    const response = await GET({ params: { time: 'forecast-' + reference + '-' + time } });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'image/png');
    assert.ok((await response.arrayBuffer()).byteLength > 0);
    assert.equal((await GET({ params: { time: 'forecast-invalid' } })).status, 400);
    assert.equal((await GET({ params: { time: 'forecast-' + reference + '-' + (time + 1) } })).status, 404);
  `;
  await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', script, dir], { cwd: process.cwd() });
    let stderr = '';
    child.stderr.on('data', (data) => { stderr += data; });
    child.on('error', reject);
    child.on('close', (code) => code === 0 ? resolve() : reject(new Error(stderr)));
  });
});

test('keeps successful frames and reports individual failures while continuing the series', async (t) => {
  const dir = await directory(t);
  const now = Date.parse('2026-12-19T13:00:00Z');
  const store = createDmiRadarFrameStore({ directory: dir, now: () => now });
  let calls = 0;
  const collect = createDmiRadarFrameCollector({
    now: () => now, store, wait: async () => {},
    getCapabilities: async () => ({ xml: capabilities(now, [now - 5 * 60_000], [now + 5 * 60_000]) }),
    fetchImpl: async () => {
      calls++;
      return calls === 1 ? new Response('bad', { headers: { 'Content-Type': 'text/html' } })
        : new Response(png(), { headers: { 'Content-Type': 'image/png' } });
    }
  });
  await assert.rejects(collect(), /forecast.*gyldigt radarbillede/);
  assert.equal(calls, 2);
  assert.deepEqual((await store.listRecent()).map((frame) => frame.kind), ['observation']);
});

test('stops immediately when DMI throttles and honors Retry-After', async (t) => {
  const dir = await directory(t);
  const now = Date.parse('2026-12-19T13:00:00Z');
  const store = createDmiRadarFrameStore({ directory: dir, now: () => now });
  let calls = 0;
  let delay;
  const collect = createDmiRadarFrameCollector({
    now: () => now, store, wait: async () => assert.fail('must stop after throttling'),
    getCapabilities: async () => ({
      xml: capabilities(now, [now - 5 * 60_000], [now + 5 * 60_000, now + 10 * 60_000])
    }),
    fetchImpl: async () => {
      calls++;
      return new Response('busy', { status: 429, headers: { 'Retry-After': '3600' } });
    }
  });
  let error;
  try {
    await collect({ setMinimumDelay: (value) => { delay = value; } });
  } catch (caught) {
    error = caught;
  }
  assert.ok(error instanceof AggregateError);
  assert.match(error.message, /HTTP 429/);
  assert.equal(error.throttled, true);
  assert.equal(calls, 1);
  assert.equal(delay, 3_600_000);
  assert.deepEqual(await store.listRecent(), []);
});

test('rejects stale metadata without requesting images', async () => {
  const now = Date.parse('2026-12-19T13:00:00Z');
  let calls = 0;
  const collect = createDmiRadarFrameCollector({
    now: () => now, store: { cleanup: async () => {} },
    getCapabilities: async () => ({
      xml: capabilities(now, [now - 2 * 60 * 60_000], [now + 5 * 60_000], now - 60 * 60_000)
    }),
    fetchImpl: async () => { calls++; }
  });
  await assert.rejects(collect(), /aktuelt observationstidspunkt/);
  assert.equal(calls, 0);
});

test('preserves available observations when forecast metadata is unavailable', async (t) => {
  const dir = await directory(t);
  const now = Date.parse('2026-12-19T13:00:00Z');
  const store = createDmiRadarFrameStore({ directory: dir, now: () => now });
  const collect = createDmiRadarFrameCollector({
    now: () => now, store, wait: async () => {},
    getCapabilities: async () => ({
      xml: capabilities(now, [now - 5 * 60_000], [now + 5 * 60_000], now - 60 * 60_000)
    }),
    fetchImpl: async () => new Response(png(), { headers: { 'Content-Type': 'image/png' } })
  });
  await assert.rejects(collect(), /aktuel radarfremskrivning/);
  assert.deepEqual((await store.listRecent()).map((frame) => frame.kind), ['observation']);
});

test('rejects transparent radar pixels so map frames keep their geographical base', async (t) => {
  const dir = await directory(t);
  const now = Date.parse('2026-12-19T13:00:00Z');
  const store = createDmiRadarFrameStore({ directory: dir, now: () => now });
  const transparent = new PNG({ width: 512, height: 512 });
  const collect = createDmiRadarFrameCollector({
    now: () => now, store, wait: async () => {},
    getCapabilities: async () => ({ xml: capabilities(now, [now - 5 * 60_000], [now + 5 * 60_000]) }),
    fetchImpl: async () => new Response(PNG.sync.write(transparent), { headers: { 'Content-Type': 'image/png' } })
  });
  await assert.rejects(collect(), /geografisk baggrund/);
  assert.deepEqual(await store.listRecent(), []);
});

test('rejects oversized radar images without archiving them', async (t) => {
  const dir = await directory(t);
  const now = Date.parse('2026-12-19T13:00:00Z');
  const store = createDmiRadarFrameStore({ directory: dir, now: () => now });
  const collect = createDmiRadarFrameCollector({
    now: () => now, store, wait: async () => {},
    getCapabilities: async () => ({ xml: capabilities(now, [now - 5 * 60_000], [now + 5 * 60_000]) }),
    fetchImpl: async () => new Response(Buffer.alloc(512), {
      headers: { 'Content-Type': 'image/png', 'Content-Length': String(2 * 1024 * 1024 + 1) }
    })
  });
  await assert.rejects(collect(), /gyldigt radarbillede/);
  assert.deepEqual(await store.listRecent(), []);
});
