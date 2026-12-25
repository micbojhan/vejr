import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { runWithLiveWeather } from '../src/lib/server/raw-weather-fetch.js';
import {
  createBbcMapStore,
  createBbcMapsService,
  normalizeBbcLocations,
  validateBbcMapIndex
} from '../src/lib/server/bbc-maps.js';

async function directory(t) {
  const dir = await mkdtemp(path.resolve('.env.bbc-maps-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function png() {
  return Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 1, 2, 3]);
}

const frameKey = '2026-12-25-0000';
const mapIndex = {
  'uk-radar': {
    timeseries: [{
      timestamp: '2026-12-25T00:00+00:00',
      tileUrl: `//weather-tiles.files.bbci.co.uk/2026-12-24_23:40:33/uk/radar/${frameKey}/{z}/{x}/{y}.png`
    }],
    tileType: 'DATA',
    boundingBox: {
      southWest: { lat: 48.37, lng: -10.38 },
      northEast: { lat: 60.83, lng: 4.12 }
    },
    minZoom: 5,
    minNativeZoom: 5,
    maxZoom: 5
  },
  timeslider: { current: '2026-12-25T00:00+00:00' }
};

test('validates public map products and ignores the non-product timeslider entry', () => {
  const [product] = validateBbcMapIndex(mapIndex);
  assert.equal(product.id, 'uk-radar');
  assert.equal(product.region, 'uk');
  assert.match(product.timeseries[0].key, /^2026-12-25-0000-[a-f0-9]{12}$/);
  assert.match(product.timeseries[0].tileUrl, /^https:\/\/weather-tiles\.files\.bbci\.co\.uk\//);

  assert.throws(() => validateBbcMapIndex({
    'uk-radar': {
      ...mapIndex['uk-radar'],
      timeseries: [{ ...mapIndex['uk-radar'].timeseries[0], tileUrl: 'https://example.com/{z}/{x}/{y}.png' }]
    }
  }), /no supported map products/);
});

test('omits unsupported products without discarding valid products', async (t) => {
  const dir = await directory(t);
  const index = structuredClone(mapIndex);
  index['uk-broken'] = { timeseries: [] };
  const service = createBbcMapsService({
    store: createBbcMapStore({ directory: dir }), archiveOnly: () => false,
    fetchImpl: async () => Response.json(index)
  });
  const fresh = await service.getIndex();
  assert.deepEqual(fresh.products.map((product) => product.id), ['uk-radar']);
  assert.deepEqual(fresh.omitted, ['uk-broken']);
  const cached = await service.getIndex();
  assert.deepEqual(cached.omitted, ['uk-broken']);
});

test('archives JSON snapshots for 30 days and expires images after 24 hours', async (t) => {
  const dir = await directory(t);
  let time = Date.parse('2026-12-25T00:00:00Z');
  const store = createBbcMapStore({ directory: dir, now: () => time });
  await store.saveResource('index', { value: 1 });
  await store.saveResource('index', { value: 2 });
  await store.saveTile('map:uk-radar/frame', png(), 'image/png');
  await store.recordRequestUrl('https://example.test/observations?locations=123&api_key=secret');

  assert.deepEqual((await store.getResource('index')).payload, { value: 2 });
  assert.deepEqual((await store.getTile('map:uk-radar/frame')).image, png());
  time += 24 * 60 * 60 * 1000;
  assert.ok(await store.getResource('index'));
  time++;
  assert.ok(await store.getResource('index'));
  assert.equal(await store.getTile('map:uk-radar/frame'), null);
  const db = new DatabaseSync(path.join(dir, 'bbc-maps.sqlite'));
  try {
    assert.equal(db.prepare('SELECT count(*) AS n FROM bbc_map_json_history').get().n, 2);
    const url = db.prepare('SELECT request_url FROM bbc_map_request_urls').get().request_url;
    assert.match(url, /locations=123/);
    assert.ok(!url.includes('secret'));
    time += 29 * 24 * 60 * 60 * 1000;
    await store.cleanup();
    assert.equal(await store.getResource('index'), null);
    assert.equal(db.prepare('SELECT count(*) AS n FROM bbc_map_json_history').get().n, 0);
    assert.equal(db.prepare('SELECT count(*) AS n FROM bbc_map_request_urls').get().n, 0);
  } finally { db.close(); }
});

test('collects a bounded multi-tile, multi-frame batch without page requests', async (t) => {
  const dir = await directory(t);
  const now = Date.parse('2026-12-25T00:00:00Z');
  const store = createBbcMapStore({ directory: dir, now: () => now });
  const requests = [];
  const index = structuredClone(mapIndex);
  index['uk-radar'].timeseries.push({
    timestamp: '2026-12-25T01:00+00:00',
    tileUrl: index['uk-radar'].timeseries[0].tileUrl.replace(frameKey, '2026-12-25-0100')
  });
  const service = createBbcMapsService({
    store,
    now: () => now,
    wait: async () => {},
    fetchImpl: async (input, options) => {
      const url = new URL(input);
      requests.push({ url, options });
      if (url.pathname === '/en/maps/index') {
        return Response.json(index);
      }
      if (url.pathname === '/en/maps/forecasts-observations') {
        return Response.json({ type: 'FeatureCollection', features: [] });
      }
      return new Response(png(), { headers: { 'Content-Type': 'image/png' } });
    }
  });

  const batch = await service.collect({ maxTiles: 3, locations: ['123'] });
  assert.equal(batch.attempted, 3);
  assert.equal(batch.saved, 3);
  const result = await service.getIndex();
  assert.equal(result.products.length, 1);
  assert.equal('tileUrl' in result.products[0].timeseries[0], false);
  const tiles = requests.filter(({ url }) => url.hostname === 'weather-tiles.files.bbci.co.uk');
  assert.equal(new Set(tiles.map(({ url }) => url.pathname)).size, 3);
  const firstTile = tiles[0].url.pathname.match(/\/(\d+)\/(\d+)\/(\d+)\.png$/);
  const saved = await service.getMapTile('uk-radar', result.products[0].timeseries[0].key, ...firstTile.slice(1).map(Number));
  assert.deepEqual(saved.image, png());
  assert.equal(requests.filter(({ url }) => url.hostname === 'weather-tiles.files.bbci.co.uk').length, 3);
  await service.collect({ maxTiles: 20 });
  const paths = requests.filter(({ url }) => url.hostname === 'weather-tiles.files.bbci.co.uk').map(({ url }) => url.pathname);
  assert.ok(paths.some((pathname) => pathname.includes('2026-12-25-0100')));
  assert.ok(new Set(paths.filter((pathname) => pathname.includes(frameKey))).size > 1);

  const observations = await service.getObservations(['456', '123', '123']);
  assert.deepEqual(observations.data, { type: 'FeatureCollection', features: [] });
  const observationRequest = requests.find(({ url }) => url.searchParams.get('locations') === '123,456');
  assert.equal(observationRequest.url.search, '?locations=123%2C456');
  assert.deepEqual([...observationRequest.url.searchParams.keys()], ['locations']);
  assert.equal(observationRequest.options.redirect, 'error');
  const db = new DatabaseSync(path.join(dir, 'bbc-maps.sqlite'));
  try {
    const urls = db.prepare('SELECT request_url FROM bbc_map_request_urls').all().map(({ request_url }) => request_url);
    assert.ok(urls.includes('https://weather-broker-cdn.api.bbci.co.uk/en/maps/index'));
    assert.ok(urls.includes(observationRequest.url.href));
    assert.ok(urls.includes(tiles[0].url.href));
  } finally { db.close(); }
});

test('validates BBC location IDs and rejects out-of-range tile coordinates', async (t) => {
  assert.deepEqual(normalizeBbcLocations(['12', '12', '9']), ['12', '9']);
  assert.throws(() => normalizeBbcLocations(['12&api_key=bad']), /Invalid BBC location ID/);
  assert.throws(() => normalizeBbcLocations(Array.from({ length: 11 }, (_, index) => String(index))), /between 1 and 10/);

  const dir = await directory(t);
  const service = createBbcMapsService({
    store: createBbcMapStore({ directory: dir }),
    fetchImpl: async () => Response.json(mapIndex),
    wait: async () => {}
  });
  const key = validateBbcMapIndex(mapIndex)[0].timeseries[0].key;
  await assert.rejects(service.getMapTile('uk-radar', key, 5, 32, 0), /Invalid BBC map tile coordinates/);
});

test('persists independent product progress and cooldown without blocking other products', async (t) => {
  const dir = await directory(t);
  let time = Date.parse('2026-12-25T00:00:00Z');
  const index = structuredClone(mapIndex);
  index['uk-satellite'] = structuredClone(index['uk-radar']);
  index['uk-satellite'].timeseries[0].tileUrl = index['uk-satellite'].timeseries[0].tileUrl.replace('/radar/', '/satellite/');
  const requests = [];
  let failRadar = true;
  const store = createBbcMapStore({ directory: dir, now: () => time });
  const createService = () => createBbcMapsService({
    store, now: () => time, wait: async () => {},
    fetchImpl: async (input) => {
      const url = new URL(input);
      requests.push(url.pathname);
      if (url.pathname.endsWith('/maps/index')) return Response.json(index);
      if (url.pathname.includes('/uk/radar/') && failRadar) return new Response('', { status: 503 });
      return new Response(png(), { headers: { 'Content-Type': 'image/png' } });
    }
  });
  const first = await createService().collect({ maxTiles: 2 });
  assert.deepEqual(first.errors, ['tile:uk-radar']);
  assert.equal(first.saved, 1);
  const radarRequests = () => requests.filter((request) => request.includes('/uk/radar/')).length;
  const satelliteRequests = () => requests.filter((request) => request.includes('/uk/satellite/')).length;
  await createService().collect({ maxTiles: 2 });
  assert.equal(radarRequests(), 1);
  assert.ok(satelliteRequests() > 1);
  failRadar = false;
  time += 15 * 60 * 1000;
  await createService().collect({ maxTiles: 2 });
  assert.equal(radarRequests(), 2);
});

test('preserves independent frame runs and strips upstream credentials from observations', async (t) => {
  const dir = await directory(t);
  let time = Date.parse('2026-12-25T00:00:00Z');
  const index = structuredClone(mapIndex);
  const store = createBbcMapStore({ directory: dir, now: () => time });
  const service = createBbcMapsService({
    store, now: () => time, wait: async () => {},
    fetchImpl: async (input) => {
      const url = new URL(input);
      if (url.pathname.endsWith('/maps/index')) return Response.json(index);
      if (url.pathname.endsWith('/maps/forecasts-observations')) {
        return Response.json({ type: 'FeatureCollection', features: [], apiKey: 'secret', link: 'https://example.test/?token=secret' });
      }
      return new Response(png(), { headers: { 'Content-Type': 'image/png' } });
    }
  });
  const first = await service.getIndex();
  const observations = await service.getObservations(['123']);
  assert.equal(observations.data.apiKey, undefined);
  assert.equal(observations.data.link, 'https://example.test/');
  index['uk-radar'].timeseries[0].tileUrl = index['uk-radar'].timeseries[0].tileUrl.replace('23:40:33', '23:50:33');
  time += 6 * 60_000;
  const second = await service.getIndex();
  assert.notEqual(first.products[0].timeseries[0].key, second.products[0].timeseries[0].key);
});

test('honours shutdown and global BBC 429 cooldown', async (t) => {
  const dir = await directory(t);
  let time = Date.parse('2026-12-25T00:00:00Z');
  let tiles = 0;
  const store = createBbcMapStore({ directory: dir, now: () => time });
  const service = createBbcMapsService({
    store, now: () => time, wait: async () => {},
    fetchImpl: async (input) => {
      if (new URL(input).pathname.endsWith('/maps/index')) return Response.json(mapIndex);
      tiles++;
      return new Response('', { status: 429, headers: { 'Retry-After': '1800' } });
    }
  });
  assert.equal((await service.collect({ shouldStop: () => true })).stopped, true);
  assert.equal(tiles, 0);
  assert.deepEqual((await service.collect()).errors, ['tile:uk-radar']);
  time += 20 * 60_000;
  await service.collect();
  assert.equal(tiles, 1);
  time += 11 * 60_000;
  await service.collect();
  assert.equal(tiles, 2);
});

test('marks fallback JSON as stale and development serves the archive without network access', async (t) => {
  const dir = await directory(t);
  let time = Date.parse('2026-12-25T00:00:00Z');
  let offline = false;
  let requests = 0;
  const store = createBbcMapStore({ directory: dir, now: () => time });
  const live = createBbcMapsService({
    store, now: () => time, archiveOnly: () => false,
    fetchImpl: async (input) => {
      requests++;
      if (offline) throw new Error('offline');
      return new URL(input).pathname.endsWith('/maps/index')
        ? Response.json(mapIndex) : Response.json({ type: 'FeatureCollection', features: [] });
    }
  });
  assert.equal((await live.getIndex()).stale, false);
  assert.equal((await live.getObservations(['123'])).stale, false);
  time += 11 * 60_000;
  offline = true;
  assert.equal((await live.getIndex()).stale, true);
  assert.equal((await live.getObservations(['123'])).stale, true);
  const count = requests;
  assert.equal((await live.getIndex()).stale, true);
  assert.equal(requests, count);
  const archived = createBbcMapsService({
    store, now: () => time, archiveOnly: () => true,
    fetchImpl: async () => { throw new Error('unexpected network request'); }
  });
  assert.deepEqual([(await archived.getIndex()).stale, (await archived.getIndex()).archiveOnly], [true, true]);
  assert.equal((await archived.getObservations(['123'])).archiveOnly, true);
  await assert.rejects(archived.getObservations(['456']), /arkiv/);
});

test('development JSON access is archive-only except in the live collection context', async (t) => {
  const dir = await directory(t);
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = 'development';
  t.after(() => {
    if (previous === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous;
  });
  let requests = 0;
  const service = createBbcMapsService({
    store: createBbcMapStore({ directory: dir }),
    fetchImpl: async (input) => {
      requests++;
      return new URL(input).pathname.endsWith('/maps/index')
        ? Response.json(mapIndex) : Response.json({ type: 'FeatureCollection', features: [] });
    }
  });
  await assert.rejects(service.getIndex(), /arkiv/);
  await assert.rejects(service.getObservations(['123']), /arkiv/);
  assert.equal(requests, 0);
  await runWithLiveWeather(async () => {
    await service.getIndex();
    await service.getObservations(['123']);
  });
  assert.equal(requests, 2);
  assert.equal((await service.getIndex()).archiveOnly, true);
  assert.equal((await service.getObservations(['123'])).archiveOnly, true);
  assert.equal(requests, 2);
});

test('archives the complete sanitized raw index, including timeslider', async (t) => {
  const dir = await directory(t);
  const index = structuredClone(mapIndex);
  index.timeslider.extra = { visible: true, client_secret: 'hidden', link: '//example.test/a?token=hidden' };
  index['uk-radar'].timeseries[0].tileUrl += '?api_key=hidden';
  const service = createBbcMapsService({
    store: createBbcMapStore({ directory: dir }),
    archiveOnly: () => false,
    fetchImpl: async () => Response.json(index)
  });
  assert.equal((await service.getIndex()).products.length, 1);
  const db = new DatabaseSync(path.join(dir, 'bbc-maps.sqlite'));
  try {
    const raw = JSON.parse(db.prepare("SELECT payload_json FROM bbc_map_json_history WHERE resource = 'index'").get().payload_json);
    assert.equal(raw.timeslider.extra.visible, true);
    assert.equal(raw.timeslider.extra.client_secret, undefined);
    assert.equal(raw.timeslider.extra.link, '//example.test/a');
    assert.ok(raw['uk-radar'].timeseries[0].tileUrl.includes('/uk/radar/'));
    assert.ok(!JSON.stringify(raw).includes('hidden'));
  } finally { db.close(); }
});

test('rejects corrupt archived JSON and tile data instead of treating them as missing', async (t) => {
  const dir = await directory(t);
  const store = createBbcMapStore({ directory: dir });
  await store.saveResource('index', { value: 1 });
  await store.saveTile('test', png(), 'image/png');
  const db = new DatabaseSync(path.join(dir, 'bbc-maps.sqlite'));
  try {
    db.prepare("UPDATE bbc_map_resources SET payload_json = '{' WHERE resource = 'index'").run();
    db.prepare("UPDATE bbc_map_tiles SET image = ? WHERE tile_key = 'test'").run(Buffer.from('broken'));
    await assert.rejects(store.getResource('index'), /Corrupt/);
    await assert.rejects(store.getTile('test'), /invalid map tile/);
  } finally { db.close(); }
});

test('tile routes share persistent rate limiting and per-product failure cooldowns', async (t) => {
  const dir = await directory(t);
  let time = Date.parse('2026-12-25T00:00:00Z');
  let responseStatus = 429;
  let tileRequests = 0;
  const store = createBbcMapStore({ directory: dir, now: () => time });
  const service = () => createBbcMapsService({
    store, now: () => time, archiveOnly: () => false,
    fetchImpl: async (input) => {
      const url = new URL(input);
      if (url.pathname.endsWith('/maps/index')) return Response.json(mapIndex);
      tileRequests++;
      if (responseStatus) return new Response('', { status: responseStatus, headers: { 'Retry-After': '1800' } });
      return new Response(png(), { headers: { 'Content-Type': 'image/png' } });
    }
  });
  const key = validateBbcMapIndex(mapIndex)[0].timeseries[0].key;
  await assert.rejects(service().getMapTile('uk-radar', key, 5, 7, 10), (error) => error.status === 429);
  await assert.rejects(service().getMapTile('uk-radar', key, 5, 8, 10), (error) => error.status === 429);
  await assert.rejects(service().getBaseTile(5, 15, 21), (error) => error.status === 429);
  assert.equal(tileRequests, 1);
  time += 31 * 60_000;
  responseStatus = 503;
  await assert.rejects(service().getMapTile('uk-radar', key, 5, 7, 10), (error) => error.status === 503);
  await assert.rejects(service().getMapTile('uk-radar', key, 5, 8, 10), (error) => error.status === 503);
  assert.equal(tileRequests, 2);
  responseStatus = 0;
  assert.deepEqual((await service().getBaseTile(5, 15, 21)).image, png());
  time += 31 * 60_000;
  assert.deepEqual((await service().getMapTile('uk-radar', key, 5, 7, 10)).image, png());
});

test('queued simultaneous tile requests stop when the first request is throttled', async (t) => {
  const dir = await directory(t);
  let requests = 0;
  const service = createBbcMapsService({
    store: createBbcMapStore({ directory: dir }), archiveOnly: () => false,
    fetchImpl: async (input) => {
      if (new URL(input).pathname.endsWith('/maps/index')) return Response.json(mapIndex);
      requests++;
      return new Response('', { status: 429, headers: { 'Retry-After': '1800' } });
    }
  });
  const key = validateBbcMapIndex(mapIndex)[0].timeseries[0].key;
  const results = await Promise.allSettled([
    service.getMapTile('uk-radar', key, 5, 7, 10),
    service.getMapTile('uk-radar', key, 5, 8, 10),
    service.getBaseTile(5, 15, 21)
  ]);
  assert.ok(results.every((result) => result.status === 'rejected' && result.reason.status === 429));
  assert.equal(requests, 1);
});

test('keeps per-frame tile progress when a new frame enters the index', async (t) => {
  const dir = await directory(t);
  let time = Date.parse('2026-12-25T00:00:00Z');
  const index = structuredClone(mapIndex);
  const paths = [];
  const service = createBbcMapsService({
    store: createBbcMapStore({ directory: dir, now: () => time }),
    now: () => time, archiveOnly: () => false, wait: async () => {},
    fetchImpl: async (input) => {
      const url = new URL(input);
      if (url.pathname.endsWith('/maps/index')) return Response.json(index);
      paths.push(url.pathname);
      return new Response(png(), { headers: { 'Content-Type': 'image/png' } });
    }
  });
  await service.collect({ maxTiles: 2 });
  assert.equal(paths.length, 2);
  index['uk-radar'].timeseries.unshift({
    timestamp: '2026-12-24T23:00+00:00',
    tileUrl: index['uk-radar'].timeseries[0].tileUrl.replace(frameKey, '2026-12-24-2300')
  });
  time += 6 * 60_000;
  await service.collect({ maxTiles: 2 });
  assert.equal(paths.length, 4);
  assert.equal(new Set(paths).size, 4);
  await service.collect({ maxTiles: 20 });
  assert.ok(paths.some((value) => value.includes('2026-12-24-2300')));
});
