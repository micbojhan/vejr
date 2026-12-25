import { mkdir, open } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const indexUrl = 'https://weather-broker-cdn.api.bbci.co.uk/en/maps/index';
const observationsUrl = 'https://weather-broker-cdn.api.bbci.co.uk/en/maps/forecasts-observations';
const tileHost = 'weather-tiles.files.bbci.co.uk';
const baseTileHost = 'weather-tiles-basemap.files.bbci.co.uk';
const baseTilePath = '/basemap-2018.11.05/global';
const retentionMs = 24 * 60 * 60 * 1000;
const indexFreshMs = 5 * 60 * 1000;
const observationsFreshMs = 10 * 60 * 1000;
const seedFreshMs = 15 * 60 * 1000;
const maxImageBytes = 2 * 1024 * 1024;
const maxArchivedTiles = 8_000;
const maxArchivedTileBytes = 256 * 1024 * 1024;
const dbFilename = 'bbc-maps.sqlite';

function currentTimestamp(now) {
  const value = now();
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError('Invalid BBC map archive time');
  return value;
}

function normalizeTileImage(image, contentType) {
  if (!(Buffer.isBuffer(image) || image instanceof Uint8Array)) {
    throw new TypeError('BBC tile must be binary data');
  }
  const bytes = Buffer.from(image);
  if (bytes.length === 0 || bytes.length > maxImageBytes) throw new Error('BBC tile has an invalid size');
  const type = contentType?.split(';', 1)[0].trim().toLowerCase();
  if (type === 'image/png' && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    return { image: bytes, contentType: 'image/png' };
  }
  if (type === 'image/jpeg' && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes.at(-2) === 0xff && bytes.at(-1) === 0xd9) {
    return { image: bytes, contentType: 'image/jpeg' };
  }
  throw new Error('BBC returned an invalid map tile');
}

function validateProduct(productId, product) {
  if (!/^(?:uk|world)-[a-z0-9-]{1,48}$/.test(productId) ||
      !product || typeof product !== 'object' || Array.isArray(product) ||
      !Array.isArray(product.timeseries) || product.timeseries.length === 0 ||
      product.timeseries.length > 1000) {
    throw new Error('BBC returned an invalid map product');
  }
  const region = productId.startsWith('uk-') ? 'uk' : 'world';
  const slug = productId.slice(region.length + 1);
  const timeseries = product.timeseries.map((frame) => {
    if (!frame || typeof frame.timestamp !== 'string' || !Number.isFinite(Date.parse(frame.timestamp)) ||
        typeof frame.tileUrl !== 'string') {
      throw new Error('BBC returned an invalid map timeline');
    }
    const url = new URL(frame.tileUrl.startsWith('//') ? `https:${frame.tileUrl}` : frame.tileUrl);
    const parts = url.pathname.split('/');
    const tileFrame = parts.at(-4);
    if (url.protocol !== 'https:' || url.hostname !== tileHost || url.search || url.hash ||
        parts.length < 8 || parts[2] !== region || parts[3] !== slug ||
        !/^\d{4}-\d{2}-\d{2}-\d{4}$/.test(tileFrame) ||
        parts.slice(-3).join('/') !== '%7Bz%7D/%7Bx%7D/%7By%7D.png') {
      throw new Error('BBC returned an unsupported map tile address');
    }
    return { timestamp: frame.timestamp, key: tileFrame, tileUrl: url.href };
  }).sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
  const minZoom = Number(product.minZoom);
  const maxZoom = Number(product.maxZoom);
  if (!Number.isSafeInteger(minZoom) || !Number.isSafeInteger(maxZoom) ||
      minZoom < 0 || maxZoom < minZoom || maxZoom > 10) {
    throw new Error('BBC returned invalid map zoom limits');
  }
  const minNativeZoom = product.minNativeZoom === undefined ? minZoom : Number(product.minNativeZoom);
  if (!Number.isSafeInteger(minNativeZoom) || minNativeZoom < 0 || minNativeZoom > maxZoom) {
    throw new Error('BBC returned invalid native map zoom limits');
  }
  return {
    id: productId,
    region,
    timeseries,
    tileType: typeof product.tileType === 'string' ? product.tileType : 'DATA',
    minZoom,
    minNativeZoom,
    maxZoom,
    ...(product.boundingBox ? { boundingBox: product.boundingBox } : {})
  };
}

export function validateBbcMapIndex(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('BBC returned an invalid map index');
  }
  const entries = Object.entries(payload).filter(([id]) => id !== 'timeslider');
  if (!entries.length || entries.length > 100) throw new Error('BBC returned an invalid map index');
  return entries.map(([id, product]) => validateProduct(id, product));
}

export function normalizeBbcLocations(locations) {
  const values = Array.isArray(locations) ? locations : String(locations ?? '').split(',');
  if (!values.length || values.length > 10) throw new TypeError('Provide between 1 and 10 BBC location IDs');
  const ids = values.map((value) => String(value).trim());
  if (ids.some((value) => !/^\d{1,10}$/.test(value))) throw new TypeError('Invalid BBC location ID');
  return [...new Set(ids)].sort();
}

function resourceKey(prefix, value) {
  const digest = createHash('sha256').update(value).digest('hex').slice(0, 32);
  return `${prefix}-${digest}`;
}

export function createBbcMapStore({ directory = path.resolve('.env.bbc-maps'), now = Date.now } = {}) {
  if (typeof directory !== 'string' || !directory || directory.includes('\0')) throw new TypeError('Invalid directory');
  if (typeof now !== 'function') throw new TypeError('Invalid clock');
  const root = path.resolve(directory);

  async function withDatabase(callback) {
    await mkdir(root, { recursive: true, mode: 0o700 });
    const filename = path.join(root, dbFilename);
    const file = await open(filename, 'a', 0o600);
    await file.close();
    const db = new DatabaseSync(filename);
    try {
      db.exec(`
        PRAGMA busy_timeout = 10000;
        PRAGMA auto_vacuum = INCREMENTAL;
        CREATE TABLE IF NOT EXISTS bbc_map_resources (
          resource TEXT PRIMARY KEY,
          archived_at INTEGER NOT NULL,
          payload_json TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS bbc_map_tiles (
          tile_key TEXT PRIMARY KEY,
          archived_at INTEGER NOT NULL,
          content_type TEXT NOT NULL,
          image BLOB NOT NULL
        );
        CREATE INDEX IF NOT EXISTS bbc_map_tiles_archived_at
          ON bbc_map_tiles(archived_at);
      `);
      return callback(db);
    } finally {
      db.close();
    }
  }

  function cutoff() {
    return currentTimestamp(now) - retentionMs;
  }

  function prune(db, before) {
    const deleted = Number(db.prepare('DELETE FROM bbc_map_resources WHERE archived_at < ?').run(before).changes) +
      Number(db.prepare('DELETE FROM bbc_map_tiles WHERE archived_at < ?').run(before).changes);
    const extra = Number(db.prepare(`DELETE FROM bbc_map_tiles WHERE tile_key IN (
      SELECT tile_key FROM bbc_map_tiles ORDER BY archived_at DESC, tile_key LIMIT -1 OFFSET ?
    )`).run(maxArchivedTiles).changes);
    const oversized = Number(db.prepare(`DELETE FROM bbc_map_tiles WHERE tile_key IN (
      SELECT tile_key FROM (
        SELECT tile_key, SUM(length(image)) OVER (ORDER BY archived_at DESC, tile_key) AS total_bytes
        FROM bbc_map_tiles
      ) WHERE total_bytes > ?
    )`).run(maxArchivedTileBytes).changes);
    if (deleted || extra || oversized) db.exec('PRAGMA incremental_vacuum');
    return deleted + extra + oversized;
  }

  async function saveResource(resource, payload) {
    if (typeof resource !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(resource)) {
      throw new TypeError('Invalid BBC map resource');
    }
    const json = JSON.stringify(payload);
    if (typeof json !== 'string' || json.length > 20 * 1024 * 1024) {
      throw new TypeError('BBC map resource is too large');
    }
    const archivedAt = currentTimestamp(now);
    return withDatabase((db) => {
      prune(db, archivedAt - retentionMs);
      db.prepare(`INSERT INTO bbc_map_resources (resource, archived_at, payload_json) VALUES (?, ?, ?)
        ON CONFLICT(resource) DO UPDATE SET archived_at = excluded.archived_at, payload_json = excluded.payload_json`)
        .run(resource, archivedAt, json);
      return { archivedAt };
    });
  }

  async function getResource(resource) {
    const time = currentTimestamp(now);
    return withDatabase((db) => {
      prune(db, time - retentionMs);
      const row = db.prepare(`SELECT archived_at, payload_json FROM bbc_map_resources
        WHERE resource = ? AND archived_at >= ?`).get(resource, time - retentionMs);
      if (!row) return null;
      try {
        return { archivedAt: row.archived_at, payload: JSON.parse(row.payload_json) };
      } catch {
        return null;
      }
    });
  }

  async function hasFreshResource(resource, duration) {
    const saved = await getResource(resource);
    return Boolean(saved && currentTimestamp(now) - saved.archivedAt < duration);
  }

  async function saveTile(tileKey, image, contentType) {
    if (typeof tileKey !== 'string' || tileKey.length > 1024) throw new TypeError('Invalid BBC tile key');
    const tile = normalizeTileImage(image, contentType);
    const archivedAt = currentTimestamp(now);
    return withDatabase((db) => {
      prune(db, archivedAt - retentionMs);
      db.prepare(`INSERT INTO bbc_map_tiles (tile_key, archived_at, content_type, image) VALUES (?, ?, ?, ?)
        ON CONFLICT(tile_key) DO UPDATE SET archived_at = excluded.archived_at,
          content_type = excluded.content_type, image = excluded.image`)
        .run(tileKey, archivedAt, tile.contentType, tile.image);
      prune(db, archivedAt - retentionMs);
      return { archivedAt };
    });
  }

  async function getTile(tileKey) {
    const time = currentTimestamp(now);
    return withDatabase((db) => {
      prune(db, time - retentionMs);
      const row = db.prepare(`SELECT content_type, image FROM bbc_map_tiles
        WHERE tile_key = ? AND archived_at >= ?`).get(tileKey, time - retentionMs);
      return row ? { contentType: row.content_type, image: Buffer.from(row.image) } : null;
    });
  }

  async function cleanup() {
    const time = currentTimestamp(now);
    return withDatabase((db) => ({ deleted: prune(db, time - retentionMs) }));
  }

  return { saveResource, getResource, hasFreshResource, saveTile, getTile, cleanup };
}

function tileKey(kind, values) {
  return `${kind}:${values.join('/')}`;
}

function getFrame(product, key) {
  const frame = product.timeseries.find((candidate) => candidate.key === key);
  if (!frame) throw new TypeError('Unknown BBC map frame');
  return frame;
}

function checkTileCoordinates(product, frameKey, z, x, y) {
  const tileCount = 2 ** Math.max(0, z - 1);
  if (![z, x, y].every((value) => Number.isSafeInteger(value)) ||
      z < product.minZoom || z > product.maxZoom || x < 0 || y < 0 ||
      x >= tileCount || y >= tileCount) {
    throw new TypeError('Invalid BBC map tile coordinates');
  }
  return getFrame(product, frameKey);
}

function checkBaseCoordinates(z, x, y) {
  if (![z, x, y].every((value) => Number.isSafeInteger(value)) ||
      z < 0 || z > 8 || x < 0 || y < 0 || x >= 2 ** z || y >= 2 ** z) {
    throw new TypeError('Invalid BBC basemap tile coordinates');
  }
}

function tileUrl(template, z, x, y) {
  const url = template.replaceAll('%7Bz%7D', String(z)).replaceAll('%7Bx%7D', String(x)).replaceAll('%7By%7D', String(y));
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' || parsed.hostname !== tileHost || parsed.search || parsed.hash) {
    throw new Error('Unsupported BBC map tile URL');
  }
  return parsed.href;
}

export function createBbcMapsService({
  fetchImpl = (...args) => fetch(...args),
  store = bbcMapStore,
  now = Date.now,
  wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
  seedSpacing = 250
} = {}) {
  const pendingResources = new Map();
  const pendingTiles = new Map();
  let seedCollection;

  async function fetchJson(url) {
    const response = await fetchImpl(url, {
      headers: { Accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(10_000)
    });
    if (!response.ok) throw new Error(`BBC map request failed (HTTP ${response.status})`);
    const payload = await response.json();
    return payload;
  }

  async function loadJson(resource, url, freshFor, validate) {
    const saved = await store.getResource(resource);
    if (saved && now() - saved.archivedAt < freshFor) return saved;
    if (pendingResources.has(resource)) return pendingResources.get(resource);
    const pending = (async () => {
      try {
        const payload = validate(await fetchJson(url));
        const { archivedAt } = await store.saveResource(resource, payload);
        return { archivedAt, payload };
      } catch (error) {
        if (saved) return saved;
        throw error;
      } finally {
        pendingResources.delete(resource);
      }
    })();
    pendingResources.set(resource, pending);
    return pending;
  }

  async function fetchTile(key, url) {
    const saved = await store.getTile(key);
    if (saved) return saved;
    if (pendingTiles.has(key)) return pendingTiles.get(key);
    const pending = (async () => {
      try {
        const response = await fetchImpl(url, {
          headers: { Accept: 'image/png, image/jpeg' },
          redirect: 'error',
          signal: AbortSignal.timeout(10_000)
        });
        if (!response.ok) throw new Error(`BBC map tile request failed (HTTP ${response.status})`);
        const tile = normalizeTileImage(Buffer.from(await response.arrayBuffer()), response.headers.get('content-type'));
        await store.saveTile(key, tile.image, tile.contentType);
        return tile;
      } finally {
        pendingTiles.delete(key);
      }
    })();
    pendingTiles.set(key, pending);
    return pending;
  }

  async function loadIndex() {
    return loadJson('index', indexUrl, indexFreshMs, validateBbcMapIndex);
  }

  async function getIndex() {
    const result = await loadIndex();
    void collectBbcMapSeeds(result.payload).catch(() => {});
    return {
      fetchedAt: new Date(result.archivedAt).toISOString(),
      products: result.payload.map(({ id, region, timeseries, tileType, minZoom, minNativeZoom, maxZoom, boundingBox }) => ({
        id, region,
        timeseries: timeseries.map(({ timestamp, key }) => ({ timestamp, key })),
        tileType, minZoom, minNativeZoom, maxZoom,
        ...(boundingBox ? { boundingBox } : {})
      }))
    };
  }

  async function getObservations(locations) {
    const ids = normalizeBbcLocations(locations);
    const resource = resourceKey('observations', ids.join(','));
    const url = new URL(observationsUrl);
    url.searchParams.set('locations', ids.join(','));
    const result = await loadJson(resource, url, observationsFreshMs, (payload) => {
      if (!payload || payload.type !== 'FeatureCollection' || !Array.isArray(payload.features) ||
          payload.features.length > 500) throw new Error('BBC returned invalid map observations');
      return payload;
    });
    return { fetchedAt: new Date(result.archivedAt).toISOString(), data: result.payload };
  }

  async function getMapTile(productId, frameKey, z, x, y) {
    const { payload: products } = await loadIndex();
    const product = products.find((candidate) => candidate.id === productId);
    if (!product) throw new TypeError('Unknown BBC map product');
    const frame = checkTileCoordinates(product, frameKey, z, x, y);
    const key = tileKey('map', [productId, frameKey, z, x, y]);
    return fetchTile(key, tileUrl(frame.tileUrl, z, x, y));
  }

  async function getBaseTile(z, x, y) {
    checkBaseCoordinates(z, x, y);
    const key = tileKey('base', [z, x, y]);
    const url = `https://${baseTileHost}${baseTilePath}/${z}/${x}/${y}.jpg`;
    return fetchTile(key, url);
  }

  function centerTile(product) {
    const z = Math.min(product.maxZoom, Math.max(product.minZoom, product.minNativeZoom));
    let latitude = 0;
    let longitude = 0;
    if (product.boundingBox?.southWest && product.boundingBox?.northEast) {
      latitude = (product.boundingBox.southWest.lat + product.boundingBox.northEast.lat) / 2;
      longitude = (product.boundingBox.southWest.lng + product.boundingBox.northEast.lng) / 2;
    } else if (product.region === 'world') {
      latitude = 20;
      longitude = 0;
    }
    const scale = 2 ** Math.max(0, z - 1);
    const x = Math.max(0, Math.min(scale - 1, Math.floor((longitude + 180) / 360 * scale)));
    const latitudeRadians = latitude * Math.PI / 180;
    const xyzY = Math.max(0, Math.min(scale - 1,
      Math.floor((1 - Math.asinh(Math.tan(latitudeRadians)) / Math.PI) / 2 * scale)));
    return { z, x, y: scale - 1 - xyzY };
  }

  async function collectProductSeed(product) {
    const resource = `seed-${product.id}`;
    if (await store.hasFreshResource(resource, seedFreshMs)) return false;
    const timestamp = now();
    const frame = product.timeseries.reduce((nearest, candidate) =>
      Math.abs(Date.parse(candidate.timestamp) - timestamp) < Math.abs(Date.parse(nearest.timestamp) - timestamp)
        ? candidate
        : nearest);
    const { z, x, y } = centerTile(product);
    await getMapTile(product.id, frame.key, z, x, y);
    await store.saveResource(resource, { frame: frame.key, z, x, y });
    return true;
  }

  async function collectBbcMapSeeds(products) {
    if (seedCollection) return seedCollection;
    const collection = (async () => {
      let next = 0;
      const workers = Array.from({ length: Math.min(3, products.length) }, async () => {
        while (next < products.length) {
          const product = products[next++];
          try {
            await collectProductSeed(product);
          } catch {
            // A product failing must not prevent other independent map products from being collected.
          }
          if (next < products.length) await wait(seedSpacing);
        }
      });
      await Promise.all(workers);
    })();
    seedCollection = collection.finally(() => {
      seedCollection = undefined;
    });
    return seedCollection;
  }

  async function cleanup() {
    return store.cleanup();
  }

  return { getIndex, getObservations, getMapTile, getBaseTile, collectBbcMapSeeds, cleanup };
}

export const bbcMapStore = createBbcMapStore();
export const bbcMaps = createBbcMapsService({ store: bbcMapStore });
export const getBbcMapsIndex = (...args) => bbcMaps.getIndex(...args);
export const getBbcMapObservations = (...args) => bbcMaps.getObservations(...args);
