import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { PNG } from 'pngjs';
import { climateMapIds, getClimateMaps } from '../src/lib/climate-maps.js';
import { createDmiSiteCache } from '../src/lib/server/dmi-site-cache.js';
import { createDmiMapImageClient, createDmiMapImageStore, getDmiMapImageContentType } from '../src/lib/server/dmi-map-images.js';

async function directory(t) {
  const dir = await mkdtemp(path.resolve('.env.dmi-map-images-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function png() {
  const image = new PNG({ width: 512, height: 512 });
  image.data.fill(255);
  return PNG.sync.write(image);
}

function gif() {
  return Buffer.from('47494638396101000100800000000000ffffff2c00000000010001000002024401003b', 'hex');
}

test('shutdown saves the current map and does not request the next one', async () => {
  let stopping = false;
  let requests = 0;
  let saved = 0;
  const client = createDmiMapImageClient({
    store: { cleanup: async () => {}, save: async () => { saved++; } },
    cache: async (_key, load) => ({ data: await load({ setMinimumDelay() {} }) }),
    fetchImpl: async () => {
      requests++;
      stopping = true;
      return new Response(png(), { headers: { 'Content-Type': 'image/png' } });
    }
  });
  await assert.rejects(client.collectCurrentMaps(() => stopping), /interrupted by shutdown/);
  assert.equal(requests, 1);
  assert.equal(saved, 1);
});

test('stores satellite, pressure and daily images locally for exactly 24 hours', async (t) => {
  const dir = await directory(t);
  let time = Date.parse('2026-12-19T13:00:00Z');
  const store = createDmiMapImageStore({ directory: dir, now: () => time });
  const image = png();
  const dailyKey = '601-20261219';
  const satellite = await store.save({ kind: 'satellite', key: 'current', image });
  time++;
  const pressure = await store.save({ kind: 'pressure', key: 'current', image });
  time++;
  const daily = await store.save({ kind: 'climate', key: dailyKey, image });
  assert.equal(await store.has('climate', dailyKey), true);
  assert.equal((await store.latest('satellite', 'current')).id, satellite.id);
  assert.deepEqual((await store.listRecent('pressure')).map((frame) => frame.id), [pressure.id]);
  assert.deepEqual(await store.get(pressure.id, 'satellite'), null);
  assert.deepEqual(await store.latest('climate', dailyKey).then(({ image: saved }) => saved), image);

  time = Date.parse('2026-12-20T13:00:00.002Z');
  assert.deepEqual(await store.cleanup(), { deleted: 2 });
  assert.equal(await store.has('climate', dailyKey), true);
  assert.deepEqual(await store.latest('satellite', 'current'), null);
  time++;
  assert.deepEqual(await store.cleanup(), { deleted: 1 });
  assert.equal(await store.has('climate', dailyKey), false);
  assert.deepEqual(daily.capturedAt, new Date(Date.parse('2026-12-19T13:00:00.002Z')).toISOString());
  await assert.rejects(store.save({ kind: 'climate', key: '999-20261219', image }), /Invalid climate map key/);
});

test('collects DMI pressure, radar and polarsat images while sniffing the real image format', async () => {
  const image = png();
  const gifImage = gif();
  const saved = [];
  const requests = [];
  const cooldowns = [];
  const cache = async (_key, load) => ({
    data: await load({ setMinimumDelay: (value) => cooldowns.push(value) })
  });
  const client = createDmiMapImageClient({
    now: () => Date.parse('2026-12-19T13:00:00Z'),
    store: { cleanup: async () => {}, save: async (value) => saved.push(value) },
    cache,
    wait: async () => {},
    fetchImpl: async (input, options) => {
      requests.push({ url: new URL(input), options });
      const isPng = new URL(input).pathname.endsWith('/Lufttryk');
      return new Response(isPng ? image : gifImage, {
        headers: { 'Content-Type': isPng || new URL(input).pathname.endsWith('/polarsat') ? 'image/png' : 'image/gif' }
      });
    }
  });
  await client.collectCurrentMaps();
  assert.deepEqual(requests.map(({ url }) => url.href), [
    'https://www.dmi.dk/dmidk_byvejrWS/rest/image/png/Lufttryk',
    'https://www.dmi.dk/dmidk_byvejrWS/rest/image/gif/Radar/',
    'https://www.dmi.dk/dmidk_byvejrWS/rest/image/png/polarsat'
  ]);
  assert.ok(requests.every(({ options }) => options.redirect === 'error' && options.headers.Accept === 'image/png, image/gif'));
  assert.deepEqual(saved.map(({ kind, key }) => [kind, key]), [
    ['pressure', 'current'], ['radar', 'current'], ['satellite', 'current']
  ]);
  assert.deepEqual(cooldowns, Array(3).fill(15 * 60_000));
  assert.equal(getDmiMapImageContentType(gifImage), 'image/gif');
  assert.equal(getDmiMapImageContentType(image), 'image/png');
});

test('collects only allowlisted daily map products and avoids fetching saved products again', async () => {
  const now = Date.parse('2026-12-19T13:00:00Z');
  const image = png();
  const savedKeys = new Set();
  const saved = [];
  const requests = [];
  const cooldowns = [];
  const cache = async (_key, load) => ({
    data: await load({ setMinimumDelay: (value) => cooldowns.push(value) })
  });

  const client = createDmiMapImageClient({
    now: () => now,
    store: {
      cleanup: async () => {},
      has: async (_kind, key) => savedKeys.has(key),
      save: async (record) => { saved.push(record); savedKeys.add(record.key); }
    },
    cache,
    wait: async () => {},
    fetchImpl: async (input) => {
      requests.push(new URL(input));
      return new Response(image, { headers: { 'Content-Type': 'image/png' } });
    }
  });
  await client.collectClimateMaps();
  assert.equal(requests.length, climateMapIds.length);
  assert.deepEqual(saved.map(({ key }) => key), climateMapIds.map((id) => `${id}-20261219`));
  assert.ok(requests.every((url) => url.origin === 'https://www.dmi.dk' &&
    /^\/fileadmin\/tkdata\/KlGridDK\/grid_maps\/day\/(?:601|212|101|112|122|201|401|301|302|305|371|504|680|906)\/interpolated_1\/2026\/12\/20261219\.png$/.test(url.pathname)));
  assert.deepEqual(cooldowns, Array(climateMapIds.length).fill(6 * 60 * 60_000));
  const daily = getClimateMaps(new Date(now));
  assert.equal(daily.date, '2026-12-19');

  await client.collectClimateMaps();
  assert.equal(requests.length, climateMapIds.length);
});

test('collects a newly added image independently of cached pressure results', async (t) => {
  const now = Date.parse('2026-12-19T13:00:00Z');
  const requests = [];
  const saved = [];
  const client = createDmiMapImageClient({
    now: () => now,
    cache: createDmiSiteCache({ directory: await directory(t), now: () => now }),
    store: { cleanup: async () => {}, save: async (record) => saved.push(record) },
    wait: async () => {},
    fetchImpl: async (url) => {
      requests.push(new URL(url).pathname);
      return new Response(gif(), { headers: { 'Content-Type': 'image/png' } });
    }
  });
  await client.collectCurrentMaps(undefined, 'pressure');
  await client.collectCurrentMaps(undefined, 'pressure');
  await client.collectCurrentMaps(undefined, 'radar');
  await client.collectCurrentMaps(undefined, 'satellite');
  assert.equal(requests.length, 3);
  assert.deepEqual(saved.map(({ kind }) => kind), ['pressure', 'radar', 'satellite']);
  await assert.rejects(client.collectCurrentMaps(undefined, 'unknown'), /Invalid current map image type/);
});

test('collects both DMI background layers for the existing map bounds and reuses them for 24 hours', async (t) => {
  let time = Date.parse('2026-12-24T20:00:00Z');
  const dir = await directory(t);
  const store = createDmiMapImageStore({ directory: dir, now: () => time });
  const requests = [];
  const client = createDmiMapImageClient({
    now: () => time, store,
    cache: createDmiSiteCache({ directory: dir, now: () => time }),
    wait: async () => {},
    fetchImpl: async (value) => {
      requests.push(new URL(value));
      return new Response(png(), { headers: { 'Content-Type': 'image/png' } });
    }
  });
  for (const kind of ['base-osm', 'base-states']) {
    await client.collectCurrentMaps(undefined, kind);
    await client.collectCurrentMaps(undefined, kind);
    assert.ok(await store.latest(kind, 'current'));
  }
  assert.equal(requests.length, 2);
  assert.deepEqual(requests.map((url) => url.searchParams.get('LAYERS')), ['osm_dmidk', 'states_dmidk']);
  assert.ok(requests.every((url) => url.pathname === '/mapcache/' &&
    url.searchParams.get('BBOX') === '-300000,-4050000,400000,-3350000' &&
    url.searchParams.get('SRS') === 'EPSG:3575'));
  time += 24 * 60 * 60_000 + 1;
  await client.collectCurrentMaps(undefined, 'base-osm');
  assert.equal(requests.length, 3);
});

test('a missing daily product is retried only after the persistent six-hour cooldown', async (t) => {
  const dir = await directory(t);
  let now = Date.parse('2026-12-19T13:00:00Z');
  let requests = 0;
  const store = { cleanup: async () => {}, has: async () => false };
  const createClient = () => createDmiMapImageClient({
    now: () => now,
    store,
    cache: createDmiSiteCache({ directory: dir, now: () => now }),
    wait: async () => {},
    fetchImpl: async () => {
      requests++;
      return new Response('not published', { status: 404, headers: { 'Content-Type': 'text/plain' } });
    }
  });
  await assert.rejects(createClient().collectClimateMaps(), AggregateError);
  assert.equal(requests, climateMapIds.length);
  now += 15 * 60_000;
  await assert.rejects(createClient().collectClimateMaps(), AggregateError);
  assert.equal(requests, climateMapIds.length);
});
