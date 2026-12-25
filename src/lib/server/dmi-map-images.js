import { mkdir, open } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { PNG } from 'pngjs';
import { climateMapIds, getClimateMaps } from '../climate-maps.js';
import { createDmiSiteCache } from './dmi-site-cache.js';

const retention = 24 * 60 * 60 * 1000;
const currentMapInterval = 15 * 60 * 1000;
const climateMapRetryInterval = 6 * 60 * 60 * 1000;
const maxImageBytes = 5 * 1024 * 1024;
const maxImageDimension = 4096;
const dmiOrigin = 'https://www.dmi.dk';
const currentMaps = Object.freeze({
  pressure: `${dmiOrigin}/dmidk_byvejrWS/rest/image/png/Lufttryk`,
  radar: `${dmiOrigin}/dmidk_byvejrWS/rest/image/gif/Radar/`,
  satellite: `${dmiOrigin}/dmidk_byvejrWS/rest/image/png/polarsat`
});
const backgroundMaps = Object.freeze(Object.fromEntries(
  ['osm', 'states'].map((layer) => [`base-${layer}`, `${dmiOrigin}/mapcache/?${new URLSearchParams({
    REQUEST: 'GetMap', SERVICE: 'WMS', VERSION: '1.1.1', FORMAT: 'image/png', STYLES: '',
    TRANSPARENT: 'TRUE', LAYERS: `${layer}_dmidk`, WIDTH: '512', HEIGHT: '512',
    SRS: 'EPSG:3575', BBOX: '-300000,-4050000,400000,-3350000'
  })}`])
));
const climateIds = new Set(climateMapIds);
const validKinds = new Set(['satellite', 'pressure', 'climate', 'radar', ...Object.keys(backgroundMaps)]);

function validateKey(kind, key) {
  if (!validKinds.has(kind)) throw new TypeError('Invalid map image type');
  if (kind === 'climate') {
    const match = /^(\d{3})-(\d{8})$/.exec(key);
    if (!match || !climateIds.has(match[1])) throw new TypeError('Invalid climate map key');
    const [, , date] = match;
    const year = Number(date.slice(0, 4));
    const month = Number(date.slice(4, 6));
    const day = Number(date.slice(6, 8));
    const candidate = new Date(Date.UTC(year, month - 1, day));
    if (candidate.getUTCFullYear() !== year || candidate.getUTCMonth() !== month - 1 ||
        candidate.getUTCDate() !== day) throw new TypeError('Invalid climate map date');
    return;
  }
  if (key !== 'current') throw new TypeError('Invalid current map key');
}

function validateImage(input) {
  if (!(Buffer.isBuffer(input) || input instanceof Uint8Array)) throw new TypeError('Invalid map image');
  const image = Buffer.from(input);
  if (image.length > maxImageBytes) throw new Error('DMI returnerede et kortbillede, der er for stort');
  if (image.length >= 13 && /^GIF8[79]a$/.test(image.toString('ascii', 0, 6))) {
    const width = image.readUInt16LE(6);
    const height = image.readUInt16LE(8);
    if (width < 1 || height < 1 || width > maxImageDimension || height > maxImageDimension) {
      throw new Error('DMI returnerede et kortbillede med uventet størrelse');
    }
    return image;
  }
  let png;
  try { png = PNG.sync.read(image); }
  catch { throw new Error('DMI returnerede et ugyldigt PNG-kort'); }
  if (png.width < 1 || png.height < 1 || png.width > maxImageDimension || png.height > maxImageDimension) {
    throw new Error('DMI returnerede et kortbillede med uventet størrelse');
  }
  return image;
}

export function getDmiMapImageContentType(image) {
  if (Buffer.from(image).subarray(0, 3).toString('ascii') === 'GIF') return 'image/gif';
  if (Buffer.from(image).subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png';
  throw new Error('Unknown DMI map image format');
}

function currentTime(now) {
  const value = now();
  if (!Number.isFinite(value)) throw new RangeError('Invalid archive date');
  return value;
}

export function createDmiMapImageStore({ directory = path.resolve('.env.dmi-map-images'), now = Date.now } = {}) {
  if (typeof directory !== 'string' || !directory || directory.includes('\0')) {
    throw new TypeError('Invalid directory');
  }
  if (typeof now !== 'function') throw new TypeError('Invalid clock');
  const root = path.resolve(directory);

  async function withDatabase(callback) {
    await mkdir(root, { recursive: true, mode: 0o700 });
    const databasePath = path.join(root, 'map-images.sqlite');
    const file = await open(databasePath, 'a', 0o600);
    await file.close();
    const db = new DatabaseSync(databasePath);
    try {
      db.exec(`
        PRAGMA busy_timeout = 10000;
        PRAGMA auto_vacuum = INCREMENTAL;
        CREATE TABLE IF NOT EXISTS dmi_map_images (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          kind TEXT NOT NULL,
          image_key TEXT NOT NULL,
          captured_at INTEGER NOT NULL,
          image BLOB NOT NULL
        );
        CREATE INDEX IF NOT EXISTS dmi_map_images_key_latest
          ON dmi_map_images(kind, image_key, captured_at DESC, id DESC);
        CREATE INDEX IF NOT EXISTS dmi_map_images_captured_at
          ON dmi_map_images(captured_at);
      `);
      return callback(db);
    } finally {
      db.close();
    }
  }

  function prune(db, cutoff) {
    const deleted = Number(db.prepare('DELETE FROM dmi_map_images WHERE captured_at < ?').run(cutoff).changes);
    if (deleted) db.exec('PRAGMA incremental_vacuum');
    return deleted;
  }

  async function cleanup() {
    const cutoff = currentTime(now) - retention;
    return withDatabase((db) => ({ deleted: prune(db, cutoff) }));
  }

  async function save({ kind, key, capturedAt = currentTime(now), image } = {}) {
    validateKey(kind, key);
    if (!Number.isFinite(capturedAt)) throw new TypeError('Invalid capture time');
    const archiveTime = currentTime(now);
    if (capturedAt < archiveTime - retention || capturedAt > archiveTime) throw new TypeError('Invalid capture time');
    const bytes = validateImage(image);
    return withDatabase((db) => {
      prune(db, archiveTime - retention);
      const result = db.prepare(`INSERT INTO dmi_map_images (kind, image_key, captured_at, image)
        VALUES (?, ?, ?, ?)`).run(kind, key, capturedAt, bytes);
      return { id: Number(result.lastInsertRowid), capturedAt: new Date(capturedAt).toISOString() };
    });
  }

  async function has(kind, key) {
    validateKey(kind, key);
    const cutoff = currentTime(now) - retention;
    return withDatabase((db) => {
      prune(db, cutoff);
      return Boolean(db.prepare(`SELECT 1 FROM dmi_map_images
        WHERE kind = ? AND image_key = ? AND captured_at >= ? LIMIT 1`).get(kind, key, cutoff));
    });
  }

  async function listRecent(kind) {
    if (!['satellite', 'pressure', 'radar'].includes(kind)) throw new TypeError('Invalid frame type');
    const cutoff = currentTime(now) - retention;
    return withDatabase((db) => {
      prune(db, cutoff);
      return db.prepare(`SELECT id, captured_at FROM dmi_map_images
        WHERE kind = ? AND image_key = 'current' AND captured_at >= ?
        ORDER BY captured_at, id`).all(kind, cutoff).map((row) => ({
        id: row.id,
        time: row.captured_at,
        url: `/api/dmi-map-images/${kind}/frame-${row.id}`
      }));
    });
  }

  async function get(id, kind) {
    if (!Number.isSafeInteger(id) || id < 1) return null;
    if (!['satellite', 'pressure', 'radar'].includes(kind)) return null;
    const cutoff = currentTime(now) - retention;
    return withDatabase((db) => {
      prune(db, cutoff);
      const row = db.prepare(`SELECT image FROM dmi_map_images
        WHERE id = ? AND kind = ? AND image_key = 'current' AND captured_at >= ?`).get(id, kind, cutoff);
      return row ? Buffer.from(row.image) : null;
    });
  }

  async function latest(kind, key) {
    validateKey(kind, key);
    const cutoff = currentTime(now) - retention;
    return withDatabase((db) => {
      prune(db, cutoff);
      const row = db.prepare(`SELECT id, captured_at, image FROM dmi_map_images
        WHERE kind = ? AND image_key = ? AND captured_at >= ?
        ORDER BY captured_at DESC, id DESC LIMIT 1`).get(kind, key, cutoff);
      return row ? {
        id: row.id, capturedAt: new Date(row.captured_at).toISOString(), image: Buffer.from(row.image)
      } : null;
    });
  }

  return { cleanup, save, has, listRecent, get, latest };
}

function climateUrl(id, date) {
  if (!climateIds.has(id) || !/^\d{8}$/.test(date)) throw new Error('Unknown DMI climate map');
  const year = date.slice(0, 4);
  const month = date.slice(4, 6);
  const day = date.slice(6, 8);
  const validDay = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  if (validDay.getUTCFullYear() !== Number(year) || validDay.getUTCMonth() !== Number(month) - 1 ||
      validDay.getUTCDate() !== Number(day)) throw new Error('Unknown DMI climate map date');
  const expected = getClimateMaps(new Date(`${year}-${month}-${day}T12:00:00Z`))
    .maps.find((map) => map.id === id)?.url;
  if (!expected) throw new Error('Unknown DMI climate map');
  const url = new URL(expected);
  const allowedPath = new RegExp(`^/fileadmin/tkdata/KlGridDK/grid_maps/day/${id}/interpolated_1/${year}/${month}/${year}${month}${day}\\.png$`);
  if (url.origin !== dmiOrigin || !allowedPath.test(url.pathname)) throw new Error('Unknown DMI climate map URL');
  return url;
}

async function fetchMapImage(fetchImpl, url) {
  const response = await fetchImpl(url, {
    headers: { Accept: 'image/png, image/gif' },
    signal: AbortSignal.timeout(10_000),
    redirect: 'error'
  });
  const contentLength = Number(response.headers.get('content-length'));
  if (!response.ok || !/^image\/(?:png|gif)\b/i.test(response.headers.get('content-type') ?? '') ||
      (Number.isFinite(contentLength) && contentLength > maxImageBytes)) {
    throw new Error(`DMI returnerede ikke et gyldigt kortbillede (HTTP ${response.status})`);
  }
  return validateImage(Buffer.from(await response.arrayBuffer()));
}

export function createDmiMapImageClient({
  fetchImpl = (...args) => fetch(...args),
  store = dmiMapImageStore,
  cache = createDmiSiteCache({ directory: path.resolve('.env.weather-collector-cache') }),
  wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
  spacing = 5_000,
  random = Math.random,
  now = Date.now
} = {}) {
  let lastRequestAt;

  async function fetchImage(url, shouldStop) {
    if (lastRequestAt !== undefined) {
      const requestGap = spacing * (1 + random());
      const remaining = requestGap - (now() - lastRequestAt);
      if (remaining > 0) await wait(remaining);
    }
    if (shouldStop()) throw new Error('DMI map collection interrupted by shutdown');
    lastRequestAt = now();
    return fetchMapImage(fetchImpl, url);
  }

  async function collectCurrentMaps(shouldStop = () => false, selectedKind) {
    if (selectedKind !== undefined && !Object.hasOwn(currentMaps, selectedKind) &&
        !Object.hasOwn(backgroundMaps, selectedKind)) {
      throw new TypeError('Invalid current map image type');
    }
    await store.cleanup();
    const failures = [];
    const maps = selectedKind && Object.hasOwn(backgroundMaps, selectedKind) ? backgroundMaps : currentMaps;
    for (const [kind, url] of Object.entries(maps)) {
      if (selectedKind !== undefined && selectedKind !== kind) continue;
      if (shouldStop()) throw new Error('DMI map collection interrupted by shutdown');
      try {
        if (Object.hasOwn(backgroundMaps, kind) && await store.has(kind, 'current')) continue;
        const result = await cache(`collector-dmi-image-${kind}`, async (policy) => {
          policy.setMinimumDelay(currentMapInterval);
          policy.setRequestUrl?.(url);
          const image = await fetchImage(new URL(url), shouldStop);
          await store.save({ kind, key: 'current', capturedAt: now(), image });
          return { saved: true };
        });
        if (result.error) failures.push(`${kind}: ${result.error}`);
      } catch (error) {
        failures.push(`${kind}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    if (shouldStop()) throw new Error('DMI map collection interrupted by shutdown');
    if (failures.length) throw new AggregateError(failures.map((message) => new Error(message)), failures.join('; '));
  }

  async function collectClimateMaps(shouldStop = () => false) {
    await store.cleanup();
    const { date, maps } = getClimateMaps(new Date(now()));
    const dayKey = date.replaceAll('-', '');
    const failures = [];
    for (const { id } of maps) {
      if (shouldStop()) throw new Error('DMI map collection interrupted by shutdown');
      const key = `${id}-${dayKey}`;
      try {
        const result = await cache(`collector-dmi-climate-${key}`, async (policy) => {
          policy.setMinimumDelay(climateMapRetryInterval);
          if (await store.has('climate', key)) return { saved: false };
          const url = climateUrl(id, dayKey);
          policy.setRequestUrl?.(url);
          const image = await fetchImage(url, shouldStop);
          await store.save({ kind: 'climate', key, capturedAt: now(), image });
          return { saved: true };
        });
        if (result.error) failures.push(`${id}: ${result.error}`);
      } catch (error) {
        failures.push(`${id}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    if (failures.length) throw new AggregateError(failures.map((message) => new Error(message)), failures.join('; '));
  }

  return { collectCurrentMaps, collectClimateMaps };
}

export const dmiMapImageStore = createDmiMapImageStore();
const defaultClient = createDmiMapImageClient();
export const collectDmiMapImages = defaultClient.collectCurrentMaps;
export const collectDmiMapImage = (_policy, shouldStop, kind) => defaultClient.collectCurrentMaps(shouldStop, kind);
export const collectDmiClimateMaps = defaultClient.collectClimateMaps;
