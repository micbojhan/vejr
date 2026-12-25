import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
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
  assert.equal(product.timeseries[0].key, frameKey);
  assert.match(product.timeseries[0].tileUrl, /^https:\/\/weather-tiles\.files\.bbci\.co\.uk\//);

  assert.throws(() => validateBbcMapIndex({
    'uk-radar': {
      ...mapIndex['uk-radar'],
      timeseries: [{ ...mapIndex['uk-radar'].timeseries[0], tileUrl: 'https://example.com/{z}/{x}/{y}.png' }]
    }
  }), /unsupported map tile address/);
});

test('archives map JSON and images in SQLite and expires both after 24 hours', async (t) => {
  const dir = await directory(t);
  let time = Date.parse('2026-12-25T00:00:00Z');
  const store = createBbcMapStore({ directory: dir, now: () => time });
  await store.saveResource('index', { value: 1 });
  await store.saveTile('map:uk-radar/frame', png(), 'image/png');

  assert.deepEqual((await store.getResource('index')).payload, { value: 1 });
  assert.deepEqual((await store.getTile('map:uk-radar/frame')).image, png());
  time += 24 * 60 * 60 * 1000;
  assert.ok(await store.getResource('index'));
  time++;
  assert.equal(await store.getResource('index'), null);
  assert.equal(await store.getTile('map:uk-radar/frame'), null);
});

test('collects one seed tile per product, serves saved tiles, and archives requested observations', async (t) => {
  const dir = await directory(t);
  const now = Date.parse('2026-12-25T00:00:00Z');
  const store = createBbcMapStore({ directory: dir, now: () => now });
  const requests = [];
  const service = createBbcMapsService({
    store,
    now: () => now,
    wait: async () => {},
    fetchImpl: async (input, options) => {
      const url = new URL(input);
      requests.push({ url, options });
      if (url.pathname === '/en/maps/index') {
        return Response.json(mapIndex);
      }
      if (url.pathname === '/en/maps/forecasts-observations') {
        return Response.json({ type: 'FeatureCollection', features: [] });
      }
      return new Response(png(), { headers: { 'Content-Type': 'image/png' } });
    }
  });

  const result = await service.getIndex();
  assert.equal(result.products.length, 1);
  assert.equal('tileUrl' in result.products[0].timeseries[0], false);
  await service.collectBbcMapSeeds(validateBbcMapIndex(mapIndex));

  const seedTileCount = requests.filter(({ url }) => url.hostname === 'weather-tiles.files.bbci.co.uk').length;
  const saved = await service.getMapTile('uk-radar', frameKey, 5, 7, 10);
  assert.deepEqual(saved.image, png());
  assert.equal(requests.filter(({ url }) => url.hostname === 'weather-tiles.files.bbci.co.uk').length, seedTileCount);

  const observations = await service.getObservations(['456', '123', '123']);
  assert.deepEqual(observations.data, { type: 'FeatureCollection', features: [] });
  const observationRequest = requests.find(({ url }) => url.pathname === '/en/maps/forecasts-observations');
  assert.equal(observationRequest.url.search, '?locations=123%2C456');
  assert.deepEqual([...observationRequest.url.searchParams.keys()], ['locations']);
  assert.equal(observationRequest.options.redirect, 'error');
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
  await assert.rejects(service.getMapTile('uk-radar', frameKey, 5, 32, 0), /Invalid BBC map tile coordinates/);
});
