import { mkdir, open } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { XMLParser } from 'fast-xml-parser';
import { PNG } from 'pngjs';
import { createDmiCapabilitiesClient, getDmiCapabilities } from './dmi-capabilities.js';
import { isWeatherArchiveOnly } from './raw-weather-fetch.js';

export const satelliteLayers = Object.freeze(['msg_hrv', 'msg_ir', 'cloud_top', 'sattest', 'hr_overview']);
const retention = 24 * 60 * 60_000;
const maxSourceAge = 60 * 60_000;
const maxFramesPerLayer = 24;
const maxImageBytes = 2 * 1024 * 1024;
const serviceUrl = 'https://www.dmi.dk/ZoombareKort/map';

export function isSatelliteLayer(layer) {
  return satelliteLayers.includes(layer);
}

function validatePng(image) {
  if (!(image instanceof Uint8Array) || image.length < 24 || image.length > maxImageBytes) throw new Error('Ugyldigt satellitbillede');
  const bytes = Buffer.from(image);
  if (!bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ||
      bytes.readUInt32BE(8) !== 13 || bytes.toString('ascii', 12, 16) !== 'IHDR' ||
      bytes.readUInt32BE(16) !== 512 || bytes.readUInt32BE(20) !== 512) {
    throw new Error('Ugyldigt satellitbillede eller uventet størrelse');
  }
  let png;
  try { png = PNG.sync.read(bytes); }
  catch { throw new Error('Ugyldigt satellitbillede'); }
  if (png.width !== 512 || png.height !== 512) throw new Error('Uventet størrelse på satellitbillede');
  return bytes;
}

async function readImage(response) {
  if (!response.body) throw new Error('DMI returnerede et tomt satellitbillede');
  const reader = response.body.getReader();
  const chunks = [];
  let length = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > maxImageBytes) {
        await reader.cancel();
        throw new Error('DMI returnerede et for stort satellitbillede');
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  return validatePng(Buffer.concat(chunks, length));
}

export function createDmiSatelliteFrameStore({ directory = path.resolve('.env.dmi-satellite-frames'), now = Date.now } = {}) {
  if (typeof directory !== 'string' || !directory || directory.includes('\0')) throw new TypeError('Invalid directory');
  if (typeof now !== 'function') throw new TypeError('Invalid clock');
  const root = path.resolve(directory);
  function currentTime() {
    const time = now();
    if (!Number.isSafeInteger(time) || time < 0) throw new RangeError('Invalid archive date');
    return time;
  }
  async function database(callback) {
    await mkdir(root, { recursive: true, mode: 0o700 });
    const filename = path.join(root, 'satellite-frames.sqlite');
    const file = await open(filename, 'a', 0o600);
    await file.close();
    const db = new DatabaseSync(filename);
    try {
      db.exec(`PRAGMA busy_timeout = 10000;
        PRAGMA auto_vacuum = INCREMENTAL;
        CREATE TABLE IF NOT EXISTS dmi_satellite_frames (
          layer TEXT NOT NULL, source_time INTEGER NOT NULL, captured_at INTEGER NOT NULL,
          image BLOB NOT NULL, PRIMARY KEY (layer, source_time)
        );
        CREATE INDEX IF NOT EXISTS dmi_satellite_frames_captured_at ON dmi_satellite_frames(captured_at);`);
      return callback(db);
    } finally { db.close(); }
  }
  function prune(db, cutoff) {
    const deleted = Number(db.prepare('DELETE FROM dmi_satellite_frames WHERE captured_at < ?').run(cutoff).changes);
    if (deleted) db.exec('PRAGMA incremental_vacuum');
    return deleted;
  }
  async function cleanup() {
    const cutoff = currentTime() - retention;
    return database((db) => ({ deleted: prune(db, cutoff) }));
  }
  async function save({ layer, time, capturedAt = currentTime(), image } = {}) {
    if (!isSatelliteLayer(layer)) throw new TypeError('Invalid satellite layer');
    if (!Number.isSafeInteger(time) || time < 0) throw new TypeError('Invalid frame time');
    const archiveTime = currentTime();
    if (!Number.isSafeInteger(capturedAt) || capturedAt < archiveTime - retention || capturedAt > archiveTime) {
      throw new TypeError('Invalid capture time');
    }
    const bytes = validatePng(image);
    return database((db) => {
      prune(db, archiveTime - retention);
      const saved = db.prepare(`INSERT OR IGNORE INTO dmi_satellite_frames
        (layer, source_time, captured_at, image) VALUES (?, ?, ?, ?)`).run(layer, time, capturedAt, bytes);
      return { saved: Number(saved.changes) === 1 };
    });
  }
  async function listRecent(layer) {
    if (!isSatelliteLayer(layer)) throw new TypeError('Invalid satellite layer');
    const cutoff = currentTime() - retention;
    return database((db) => {
      prune(db, cutoff);
      return db.prepare(`SELECT source_time, captured_at FROM dmi_satellite_frames
        WHERE layer = ? AND captured_at >= ? ORDER BY source_time`).all(layer, cutoff)
        .map(({ source_time: time, captured_at: capturedAt }) => ({
          time, capturedAt, url: `/api/dmi-satellite-frames/${layer}/${time}`
        }));
    });
  }
  async function lookup(layer, time, image) {
    if (!isSatelliteLayer(layer) || !Number.isSafeInteger(time) || time < 0) return null;
    const cutoff = currentTime() - retention;
    return database((db) => {
      prune(db, cutoff);
      const row = db.prepare(`SELECT ${image ? 'image' : '1'} FROM dmi_satellite_frames
        WHERE layer = ? AND source_time = ? AND captured_at >= ?`).get(layer, time, cutoff);
      return row ? (image ? Buffer.from(row.image) : true) : null;
    });
  }
  return { cleanup, save, listRecent, get: (layer, time) => lookup(layer, time, true),
    has: async (layer, time) => Boolean(await lookup(layer, time, false)) };
}

function findLayer(items, name) {
  for (const layer of Array.isArray(items) ? items : [items]) {
    if (!layer) continue;
    if (layer.Name === name) return layer;
    const found = findLayer(layer.Layer, name);
    if (found) return found;
  }
}

function availableTimes(root, name, now) {
  const extents = findLayer(root, name)?.Extent;
  const extent = (Array.isArray(extents) ? extents : [extents]).find((item) => item?.['@_name'] === 'time');
  if (typeof extent?.['#text'] !== 'string') throw new Error('DMI mangler satellittidspunkter');
  const entries = [...new Map(extent['#text'].split(',').map((item) => {
    const time = item.trim();
    const value = Date.parse(time);
    if (!Number.isFinite(value)) throw new Error('DMI returnerede ugyldige satellittidspunkter');
    return { time, value };
  }).filter((entry) => entry.value <= now && now - entry.value <= retention)
    .map((entry) => [entry.value, entry])).values()].sort((a, b) => a.value - b.value);
  const latest = entries.at(-1);
  if (!latest || now - latest.value > maxSourceAge) throw new Error('DMI mangler et aktuelt satellittidspunkt');
  return entries;
}

export function createDmiSatelliteFrameCollector({
  fetchImpl = (...args) => fetch(...args), store = dmiSatelliteFrameStore,
  getCapabilities = createDmiCapabilitiesClient({ fetchImpl }), now = Date.now,
  archiveOnly = isWeatherArchiveOnly,
  wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
  random = Math.random, spacing = 5_000
} = {}) {
  return async function collect(policy, shouldStop = () => false, selectedLayer) {
    const layers = selectedLayer === undefined ? satelliteLayers : [selectedLayer];
    if (layers.some((layer) => !isSatelliteLayer(layer))) throw new TypeError('Invalid satellite layer');
    await store.cleanup();
    if (archiveOnly()) throw new Error('Satellite collection unavailable in archive-only mode');
    if (shouldStop()) throw new Error('DMI satellite collection interrupted by shutdown');
    const { xml } = await getCapabilities();
    if (typeof xml !== 'string') throw new Error('DMI WMS capabilities er utilgængelige');
    const parsed = new XMLParser({ ignoreAttributes: false }).parse(xml);
    const root = (parsed.WMT_MS_Capabilities ?? parsed.WMS_Capabilities)?.Capability?.Layer;
    const failures = [];
    let attempts = 0;
    let saved = 0;
    for (const layer of layers) {
      if (shouldStop()) throw new Error('DMI satellite collection interrupted by shutdown');
      try {
        const frames = availableTimes(root, layer, now());
        const missing = [];
        for (const frame of frames) {
          if (!(await store.has(layer, frame.value))) missing.push(frame);
        }
        for (const frame of missing.slice(-maxFramesPerLayer).reverse()) {
          if (attempts) await wait(spacing * (1 + random() * 2));
          if (shouldStop()) throw new Error('DMI satellite collection interrupted by shutdown');
          attempts++;
          const url = new URL(serviceUrl);
          url.search = new URLSearchParams({
            SERVICE: 'WMS', VERSION: '1.1.1', REQUEST: 'GetMap', FORMAT: 'image/png',
            TRANSPARENT: 'false', TIME: frame.time, LAYERS: layer, WIDTH: '512', HEIGHT: '512',
            SRS: 'EPSG:3575', BBOX: '-300000,-4050000,400000,-3350000'
          });
          policy?.setRequestUrl?.(url);
          const response = await fetchImpl(url, {
            headers: { Accept: 'image/png' }, signal: AbortSignal.timeout(10_000), redirect: 'error'
          });
          if (response.status === 429 || response.status === 503) {
            const retryAfter = response.headers.get('retry-after');
            if (retryAfter && /^\d+$/.test(retryAfter)) policy?.setMinimumDelay(Number(retryAfter) * 1000);
            else if (retryAfter && Number.isFinite(Date.parse(retryAfter))) policy?.setExpiresAt(Date.parse(retryAfter));
            const error = new Error(`DMI afviste satellitforespørgslen midlertidigt (HTTP ${response.status})`);
            error.throttled = true;
            error.httpStatus = response.status;
            throw error;
          }
          const length = Number(response.headers.get('content-length'));
          if (!response.ok || !response.headers.get('content-type')?.toLowerCase().startsWith('image/png') ||
              (Number.isFinite(length) && length > maxImageBytes)) {
            throw new Error(`DMI returnerede ikke et gyldigt satellitbillede (HTTP ${response.status})`);
          }
          const image = await readImage(response);
          if ((await store.save({ layer, time: frame.value, capturedAt: now(), image })).saved) saved++;
        }
      } catch (error) {
        if (shouldStop()) throw new Error('DMI satellite collection interrupted by shutdown');
        if (error.throttled) throw error;
        failures.push(`${layer}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    if (failures.length) throw new AggregateError(failures.map((message) => new Error(message)), failures.join('; '));
    return { saved, attempts };
  };
}

export const dmiSatelliteFrameStore = createDmiSatelliteFrameStore();
export const collectDmiSatelliteFrames = createDmiSatelliteFrameCollector({ getCapabilities: getDmiCapabilities });
