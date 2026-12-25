import { mkdir, open } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { isWeatherArchiveOnly } from './raw-weather-fetch.js';
import { normalizeArchivedRequestUrl } from './raw-weather-history.js';

const indexUrl = 'https://weather-broker-cdn.api.bbci.co.uk/en/maps/index';
const observationsUrl = 'https://weather-broker-cdn.api.bbci.co.uk/en/maps/forecasts-observations';
const tileHost = 'weather-tiles.files.bbci.co.uk';
const baseTileHost = 'weather-tiles-basemap.files.bbci.co.uk';
const baseTilePath = '/basemap-2018.11.05/global';
const retentionMs = 24 * 60 * 60 * 1000;
const jsonRetentionMs = 30 * retentionMs;
const indexFreshMs = 5 * 60 * 1000;
const observationsFreshMs = 10 * 60 * 1000;
const failureCooldownMs = 15 * 60 * 1000;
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
    if (url.protocol !== 'https:' || url.hostname !== tileHost || url.port || url.username || url.password || url.search || url.hash ||
        parts.length !== 8 || !/^\d{4}-\d{2}-\d{2}_\d{2}:\d{2}:\d{2}$/.test(parts[1]) ||
        parts[2] !== region || parts[3] !== slug ||
        !/^\d{4}-\d{2}-\d{2}-\d{4}$/.test(tileFrame) ||
        parts.slice(-3).join('/') !== '%7Bz%7D/%7Bx%7D/%7By%7D.png') {
      throw new Error('BBC returned an unsupported map tile address');
    }
    const run = createHash('sha256').update(url.href).digest('hex').slice(0, 12);
    return { timestamp: frame.timestamp, key: `${tileFrame}-${run}`, tileUrl: url.href };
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
  let boundingBox;
  if (product.boundingBox) {
    const sw = product.boundingBox.southWest;
    const ne = product.boundingBox.northEast;
    if (![sw?.lat, sw?.lng, ne?.lat, ne?.lng].every(Number.isFinite) ||
        sw.lat < -85 || ne.lat > 85 || sw.lat >= ne.lat ||
        sw.lng < -180 || ne.lng > 180 || sw.lng >= ne.lng) {
      throw new Error('BBC returned invalid map bounds');
    }
    boundingBox = { southWest: { lat: sw.lat, lng: sw.lng }, northEast: { lat: ne.lat, lng: ne.lng } };
  }
  return {
    id: productId,
    region,
    timeseries,
    tileType: typeof product.tileType === 'string' ? product.tileType : 'DATA',
    minZoom,
    minNativeZoom,
    maxZoom,
    ...(boundingBox ? { boundingBox } : {})
  };
}

function parseBbcMapIndex(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('BBC returned an invalid map index');
  }
  const entries = Object.entries(payload).filter(([id]) => id !== 'timeslider');
  if (!entries.length || entries.length > 100) throw new Error('BBC returned an invalid map index');
  const products = [];
  const omitted = [];
  for (const [id, product] of entries) {
    try { products.push(validateProduct(id, product)); }
    catch {
      omitted.push(/^[a-z0-9-]{1,54}$/.test(id) ? id : 'ukendt');
    }
  }
  if (!products.length) throw new Error('BBC returned no supported map products');
  return { products, omitted };
}

export function validateBbcMapIndex(payload) {
  return parseBbcMapIndex(payload).products;
}

function validateStoredIndex(payload) {
  const products = Array.isArray(payload) ? payload : payload?.products;
  const omitted = Array.isArray(payload) ? [] : payload?.omitted;
  if (!Array.isArray(products) || !products.length || products.length > 100 ||
      !Array.isArray(omitted) || omitted.length > 100 ||
      omitted.some((id) => typeof id !== 'string' || !/^[a-z0-9-]{1,54}$/.test(id))) {
    throw new Error('Corrupt BBC map index archive');
  }
  const checkedProducts = products.map((product) => {
    const checked = validateProduct(product?.id, product);
    if (checked.timeseries.some((frame, i) => frame.key !== product.timeseries[i]?.key)) {
      throw new Error('Corrupt BBC map index archive');
    }
    return checked;
  });
  return { products: checkedProducts, omitted };
}

function validateObservations(payload) {
  if (!payload || payload.type !== 'FeatureCollection' || !Array.isArray(payload.features) ||
      payload.features.length > 500) throw new Error('BBC returned invalid map observations');
  return payload;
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

function sanitizeJson(value) {
  if (Array.isArray(value)) return value.map(sanitizeJson);
  if (typeof value === 'string') {
    if (/^(?:https?:)?\/\//i.test(value)) {
      try {
        const protocolRelative = value.startsWith('//');
        const url = new URL(protocolRelative ? `https:${value}` : value);
        if (!url.username && !url.password && !url.search && !url.hash) return value;
        url.username = '';
        url.password = '';
        url.search = '';
        url.hash = '';
        return protocolRelative ? url.href.slice('https:'.length) : url.href;
      } catch {
        return '';
      }
    }
    return value;
  }
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !/(?:api[_-]?key|token|secret|passw|authorization|cookie|tracking|credential|signature)/i.test(key) &&
      !/^(?:key|x[_-]?api[_-]?key)$/i.test(key))
    .map(([key, item]) => [key, sanitizeJson(item)]));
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
        CREATE TABLE IF NOT EXISTS bbc_map_json_history (
          id INTEGER PRIMARY KEY,
          resource TEXT NOT NULL,
          archived_at INTEGER NOT NULL,
          payload_json TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS bbc_map_json_history_archived_at
          ON bbc_map_json_history(archived_at);
        CREATE TABLE IF NOT EXISTS bbc_map_request_urls (
          request_url TEXT PRIMARY KEY,
          requested_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS bbc_map_request_urls_requested_at
          ON bbc_map_request_urls(requested_at);
      `);
      return callback(db);
    } finally {
      db.close();
    }
  }

  function prune(db, before) {
    const jsonBefore = before - (jsonRetentionMs - retentionMs);
    const deleted = Number(db.prepare('DELETE FROM bbc_map_resources WHERE archived_at < ?').run(jsonBefore).changes) +
      Number(db.prepare('DELETE FROM bbc_map_json_history WHERE archived_at < ?').run(jsonBefore).changes) +
      Number(db.prepare('DELETE FROM bbc_map_request_urls WHERE requested_at < ?').run(jsonBefore).changes) +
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

  async function saveResource(resource, payload, { archivePayload = payload } = {}) {
    if (typeof resource !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(resource)) {
      throw new TypeError('Invalid BBC map resource');
    }
    const json = JSON.stringify(payload);
    const archiveJson = JSON.stringify(archivePayload);
    if (typeof json !== 'string' || json.length > 20 * 1024 * 1024 ||
        typeof archiveJson !== 'string' || archiveJson.length > 20 * 1024 * 1024) {
      throw new TypeError('BBC map resource is too large');
    }
    const archivedAt = currentTimestamp(now);
    return withDatabase((db) => {
      prune(db, archivedAt - retentionMs);
      db.prepare(`INSERT INTO bbc_map_resources (resource, archived_at, payload_json) VALUES (?, ?, ?)
        ON CONFLICT(resource) DO UPDATE SET archived_at = excluded.archived_at, payload_json = excluded.payload_json`)
        .run(resource, archivedAt, json);
      if (resource === 'index' || resource.startsWith('observations-')) {
        db.prepare('INSERT INTO bbc_map_json_history (resource, archived_at, payload_json) VALUES (?, ?, ?)')
          .run(resource, archivedAt, archiveJson);
      }
      return { archivedAt };
    });
  }

  async function getResource(resource) {
    const time = currentTimestamp(now);
    return withDatabase((db) => {
      prune(db, time - retentionMs);
      const row = db.prepare(`SELECT archived_at, payload_json FROM bbc_map_resources
        WHERE resource = ? AND archived_at >= ?`).get(resource, time - jsonRetentionMs);
      if (!row) return null;
      try { return { archivedAt: row.archived_at, payload: JSON.parse(row.payload_json) }; }
      catch { throw new Error(`Corrupt BBC map archive resource: ${resource}`); }
    });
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
      return row ? normalizeTileImage(Buffer.from(row.image), row.content_type) : null;
    });
  }

  async function extendCooldown(resource, until, status) {
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(resource) || !Number.isSafeInteger(until) || ![429, 503].includes(status)) {
      throw new TypeError('Invalid BBC cooldown');
    }
    const archivedAt = currentTimestamp(now);
    return withDatabase((db) => {
      db.prepare(`INSERT INTO bbc_map_resources (resource, archived_at, payload_json) VALUES (?, ?, ?)
        ON CONFLICT(resource) DO UPDATE SET archived_at = excluded.archived_at, payload_json = excluded.payload_json
        WHERE json_extract(bbc_map_resources.payload_json, '$.until') < ?`)
        .run(resource, archivedAt, JSON.stringify({ until, status }), until);
    });
  }

  async function recordRequestUrl(url) {
    const requestUrl = normalizeArchivedRequestUrl(String(url));
    const requestedAt = currentTimestamp(now);
    return withDatabase((db) => {
      db.prepare(`INSERT INTO bbc_map_request_urls (request_url, requested_at) VALUES (?, ?)
        ON CONFLICT(request_url) DO UPDATE SET requested_at = excluded.requested_at`)
        .run(requestUrl, requestedAt);
    });
  }

  async function cleanup() {
    const time = currentTimestamp(now);
    return withDatabase((db) => ({ deleted: prune(db, time - retentionMs) }));
  }

  return { saveResource, getResource, saveTile, getTile, extendCooldown, recordRequestUrl, cleanup };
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
  archiveOnly = isWeatherArchiveOnly,
  wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
  spacing = 250
} = {}) {
  const pendingResources = new Map();
  const pendingTiles = new Map();
  let tileFetchChain = Promise.resolve();
  let collecting;

  async function fetchJson(url) {
    await store.recordRequestUrl(url);
    const response = await fetchImpl(url, {
      headers: { Accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(10_000)
    });
    if (!response.ok) throw new Error(`BBC map request failed (HTTP ${response.status})`);
    const payload = await response.json();
    return payload;
  }

  async function loadJson(resource, url, freshFor, validate, validateSaved = validate) {
    const saved = await store.getResource(resource);
    if (saved) saved.payload = validateSaved(saved.payload);
    if (archiveOnly()) {
      if (!saved) throw new Error('BBC kortarkiv er ikke tilgængeligt');
      const cooldown = await store.getResource(`cooldown-${resource}`);
      return { ...saved, stale: Boolean(cooldown?.payload?.until > now() || now() - saved.archivedAt >= freshFor), archiveOnly: true };
    }
    if (saved && now() - saved.archivedAt < freshFor) return { ...saved, stale: false };
    if (pendingResources.has(resource)) return pendingResources.get(resource);
    const pending = (async () => {
      try {
        const cooldown = await store.getResource(`cooldown-${resource}`);
        if (cooldown?.payload?.until > now()) {
          if (saved) return { ...saved, stale: true };
          throw new Error('BBC resource is cooling down');
        }
        let payload;
        let raw;
        try {
          raw = sanitizeJson(await fetchJson(url));
          payload = validate(raw);
        } catch (error) {
          await store.saveResource(`cooldown-${resource}`, { until: now() + failureCooldownMs });
          if (saved) return { ...saved, stale: true };
          throw error;
        }
        const { archivedAt } = await store.saveResource(resource, payload, { archivePayload: raw });
        await store.saveResource(`cooldown-${resource}`, { until: 0 });
        return { archivedAt, payload, stale: false };
      } finally {
        pendingResources.delete(resource);
      }
    })();
    pendingResources.set(resource, pending);
    return pending;
  }

  async function fetchTile(key, url, group) {
    const saved = await store.getTile(key);
    if (saved) return saved;
    if (pendingTiles.has(key)) return pendingTiles.get(key);
    const pending = tileFetchChain.then(async () => {
      try {
        const cached = await store.getTile(key);
        if (cached) return cached;
        const groupCooldown = resourceKey('cooldown-tile', group);
        for (const resource of ['cooldown-tiles', groupCooldown]) {
          const cooldown = await store.getResource(resource);
          if (cooldown?.payload?.until > now()) {
            const error = new Error('BBC kortfliser afventer genforsøg');
            error.status = cooldown.payload.status ?? 503;
            error.retryDelay = cooldown.payload.until - now();
            error.bbcUpstream = true;
            throw error;
          }
        }
        let tile;
        try {
          await store.recordRequestUrl(url);
          const response = await fetchImpl(url, {
            headers: { Accept: 'image/png, image/jpeg' },
            redirect: 'error',
            signal: AbortSignal.timeout(10_000)
          });
          if (!response.ok) {
            const error = new Error(`BBC map tile request failed (HTTP ${response.status})`);
            error.status = response.status;
            const retryAfter = response.headers.get('retry-after');
            const delay = /^\d+$/.test(retryAfter ?? '') ? Number(retryAfter) * 1000 : Date.parse(retryAfter) - now();
            error.retryDelay = Number.isFinite(delay) ? Math.min(retentionMs, Math.max(failureCooldownMs, delay)) : failureCooldownMs;
            throw error;
          }
          tile = normalizeTileImage(Buffer.from(await response.arrayBuffer()), response.headers.get('content-type'));
        } catch (cause) {
          const error = new Error('BBC kortflise kunne ikke hentes', { cause });
          error.status = cause.status === 429 ? 429 : 503;
          error.retryDelay = cause.retryDelay ?? failureCooldownMs;
          error.bbcUpstream = true;
          const resource = error.status === 429 ? 'cooldown-tiles' : groupCooldown;
          await store.extendCooldown(resource, now() + error.retryDelay, error.status);
          throw error;
        }
        await store.saveTile(key, tile.image, tile.contentType);
        return tile;
      } finally {
        pendingTiles.delete(key);
      }
    });
    pendingTiles.set(key, pending);
    tileFetchChain = pending.catch(() => {});
    return pending;
  }

  async function loadIndex() {
    return loadJson('index', indexUrl, indexFreshMs, parseBbcMapIndex, validateStoredIndex);
  }

  async function getIndex() {
    const result = await loadIndex();
    return {
      fetchedAt: new Date(result.archivedAt).toISOString(),
      stale: result.stale,
      archiveOnly: Boolean(result.archiveOnly),
      omitted: result.payload.omitted,
      products: result.payload.products.map(({ id, region, timeseries, tileType, minZoom, minNativeZoom, maxZoom, boundingBox }) => ({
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
    const result = await loadJson(resource, url, observationsFreshMs, validateObservations);
    return {
      fetchedAt: new Date(result.archivedAt).toISOString(),
      stale: result.stale, archiveOnly: Boolean(result.archiveOnly), data: result.payload
    };
  }

  async function getMapTile(productId, frameKey, z, x, y) {
    const { payload: { products } } = await loadIndex();
    const product = products.find((candidate) => candidate.id === productId);
    if (!product) throw new TypeError('Unknown BBC map product');
    const frame = checkTileCoordinates(product, frameKey, z, x, y);
    const key = tileKey('map', [productId, frameKey, z, x, y]);
    return fetchTile(key, tileUrl(frame.tileUrl, z, x, y), productId);
  }

  async function getBaseTile(z, x, y) {
    checkBaseCoordinates(z, x, y);
    const key = tileKey('base', [z, x, y]);
    const url = `https://${baseTileHost}${baseTilePath}/${z}/${x}/${y}.jpg`;
    return fetchTile(key, url, 'base');
  }

  function tilesForProduct(product) {
    const z = product.region === 'world'
      ? Math.min(product.maxZoom, Math.max(product.minZoom, product.minNativeZoom, 2))
      : Math.min(product.maxZoom, Math.max(product.minZoom, product.minNativeZoom));
    const scale = 2 ** Math.max(0, z - 1);
    const box = product.boundingBox ?? {
      southWest: { lat: -85, lng: -180 }, northEast: { lat: 85, lng: 180 }
    };
    const clamp = (value) => Math.max(0, Math.min(scale - 1, value));
    const x = (lng) => clamp(Math.floor((lng + 180) / 360 * scale));
    const y = (lat) => {
      const radians = lat * Math.PI / 180;
      return scale - 1 - clamp(Math.floor((1 - Math.asinh(Math.tan(radians)) / Math.PI) / 2 * scale));
    };
    const tiles = [];
    for (let column = x(box.southWest.lng); column <= x(box.northEast.lng); column++) {
      for (let row = y(box.southWest.lat); row <= y(box.northEast.lat); row++) {
        tiles.push({ z, x: column, y: row });
        if (tiles.length > 256) throw new Error('BBC map coverage exceeds collection limit');
      }
    }
    return tiles;
  }

  async function collect(options = {}) {
    if (collecting) return collecting;
    const { maxTiles = 12, locations = [], shouldStop = () => false } = options;
    if (!Number.isSafeInteger(maxTiles) || maxTiles < 1 || maxTiles > 100 ||
        typeof shouldStop !== 'function') throw new TypeError('Invalid BBC collection options');
    const ids = locations.length ? normalizeBbcLocations(locations) : [];
    collecting = (async () => {
      await store.cleanup();
      if (shouldStop()) return { attempted: 0, saved: 0, errors: [], stopped: true };
      const { payload: { products, omitted }, stale: indexStale } = await loadIndex();
      const errors = indexStale ? ['index:stale'] : [];
      if (omitted.length) errors.push(`index:omitted:${omitted.length}`);
      for (const id of ids) {
        if (shouldStop()) break;
        try {
          if ((await getObservations([id])).stale) errors.push(`observations:${id}:stale`);
        }
        catch { errors.push(`observations:${id}`); }
      }
      const cursors = await Promise.all(products.map(async (product) => {
        const resource = `queue-${product.id}`;
        const tiles = tilesForProduct(product);
        const signature = resourceKey('coverage', JSON.stringify(tiles));
        const previous = await store.getResource(resource);
        const sameRun = previous?.payload?.signature === signature;
        const anchor = sameRun ? previous.payload.anchor : now();
        const expiredCycle = sameRun && previous.payload.completedAt && now() - previous.payload.completedAt >= retentionMs / 2;
        const validKeys = new Set(product.timeseries.map((frame) => frame.key));
        const completed = sameRun && !expiredCycle && Array.isArray(previous.payload.completed)
          ? previous.payload.completed.filter((key) => validKeys.has(key)) : [];
        return {
          product, resource, signature, tiles, anchor,
          frames: [...product.timeseries].sort((a, b) =>
            Math.abs(Date.parse(a.timestamp) - anchor) - Math.abs(Date.parse(b.timestamp) - anchor)),
          completed,
          frameKey: sameRun && !expiredCycle && validKeys.has(previous.payload.frameKey)
            ? previous.payload.frameKey : null,
          tilePosition: sameRun && !expiredCycle && validKeys.has(previous.payload.frameKey) &&
            Number.isSafeInteger(previous.payload.tilePosition) && previous.payload.tilePosition >= 0 &&
            previous.payload.tilePosition < tiles.length ? previous.payload.tilePosition : 0,
          until: sameRun && !expiredCycle ? previous.payload.until : 0,
          completedAt: sameRun && !expiredCycle ? previous.payload.completedAt : 0
        };
      }));
      const tileCooldown = await store.getResource('cooldown-tiles');
      if (tileCooldown?.payload?.until > now()) return { attempted: 0, saved: 0, errors, stopped: shouldStop() };
      const rotation = await store.getResource('queue-rotation');
      let next = Number.isSafeInteger(rotation?.payload?.next) ? rotation.payload.next % cursors.length : 0;
      let attempted = 0;
      let saved = 0;
      let idle = 0;
      let requested = false;
      let throttled = false;
      while (attempted < maxTiles && idle < cursors.length && !shouldStop()) {
        const state = cursors[next];
        next = (next + 1) % cursors.length;
        const frame = state.frames.find((candidate) => candidate.key === state.frameKey &&
          !state.completed.includes(candidate.key)) ??
          state.frames.find((candidate) => !state.completed.includes(candidate.key));
        if (state.until > now() || !frame) {
          idle++;
          continue;
        }
        idle = 0;
        if (frame.key !== state.frameKey) {
          state.frameKey = frame.key;
          state.tilePosition = 0;
        }
        state.completedAt = 0;
        const { z, x, y } = state.tiles[state.tilePosition];
        const key = tileKey('map', [state.product.id, frame.key, z, x, y]);
        attempted++;
        try {
          const cached = await store.getTile(key);
          if (!cached) {
            if (requested) await wait(spacing);
            if (shouldStop()) break;
            requested = true;
            await fetchTile(key, tileUrl(frame.tileUrl, z, x, y), state.product.id);
            saved++;
          }
          state.tilePosition++;
          state.until = 0;
          if (state.tilePosition >= state.tiles.length) {
            state.completed.push(frame.key);
            state.frameKey = null;
            state.tilePosition = 0;
            if (state.completed.length === state.frames.length) state.completedAt = now();
          }
        } catch (error) {
          if (!error.bbcUpstream) throw error;
          state.until = now() + (error.retryDelay ?? failureCooldownMs);
          errors.push(`tile:${state.product.id}`);
          if (error.status === 429) {
            throttled = true;
          }
        }
        await store.saveResource(state.resource, {
          signature: state.signature, frameKey: state.frameKey, tilePosition: state.tilePosition,
          completed: state.completed, until: state.until,
          completedAt: state.completedAt, anchor: state.anchor
        });
        await store.saveResource('queue-rotation', { next });
        if (throttled) break;
      }
      return { attempted, saved, errors, stopped: shouldStop() };
    })().finally(() => { collecting = undefined; });
    return collecting;
  }

  async function cleanup() {
    return store.cleanup();
  }

  return { getIndex, getObservations, getMapTile, getBaseTile, collect, cleanup };
}

export const bbcMapStore = createBbcMapStore();
export const bbcMaps = createBbcMapsService({ store: bbcMapStore });
export const getBbcMapsIndex = (...args) => bbcMaps.getIndex(...args);
export const getBbcMapObservations = (...args) => bbcMaps.getObservations(...args);
/**
 * Schedule independently of UI requests: await runWithLiveWeather(() =>
 *   collectBbcMaps({ maxTiles: 12, locations: ['2624652'], shouldStop })).
 * maxTiles defaults to 12 (1–100); locations is an optional array of up to 10 BBC IDs;
 * shouldStop is an optional synchronous function. Returns { attempted, saved, errors, stopped };
 * index failures without an archived fallback throw. `attempted` counts queue entries, including cached tiles.
 *
 * Each call refreshes due JSON and advances persisted, per-product round-robin tile queues. UK coverage is
 * the advertised bounding box at minimum native zoom; world coverage is at zoom 2 (or the minimum native
 * zoom). Other areas/zooms and the basemap are fetched on demand. A failed product cools down for at least
 * 15 minutes; HTTP 429 pauses uncached tile requests (including API routes), respecting Retry-After up to 24 hours.
 *
 * SQLite retains successful sanitized index/observation JSON snapshots for 30 days and tile images for at
 * most 24 hours; the 8,000-tile/256 MiB cap can evict images sooner. Cleanup runs on archive access.
 * The latest unexpired JSON may be served on upstream failure with stale: true and its original fetchedAt.
 * In development JSON reads are archive-only unless called inside runWithLiveWeather.
 */
export const collectBbcMaps = (...args) => bbcMaps.collect(...args);
