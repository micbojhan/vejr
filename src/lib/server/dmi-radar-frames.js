import { mkdir, open } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { XMLParser } from 'fast-xml-parser';
import { PNG } from 'pngjs';
import { createDmiCapabilitiesClient, getDmiCapabilities } from './dmi-capabilities.js';

const serviceUrl = 'https://www.dmi.dk/ZoombareKort/map';
const frameRetention = 24 * 60 * 60 * 1000;
const maxSourceAge = 60 * 60 * 1000;
const maxImageBytes = 2 * 1024 * 1024;
const bbox = '-130000,-3860000,220000,-3570000';

function validDate(value, name) {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) {
    throw new TypeError(`Invalid ${name}`);
  }
  return value;
}

function parseRadarFrameTime(xml, now) {
  const parsed = new XMLParser({ ignoreAttributes: false }).parse(xml);
  const layers = parsed.WMT_MS_Capabilities?.Capability?.Layer?.Layer;
  const findLayer = (items) => {
    for (const layer of Array.isArray(items) ? items : [items]) {
      if (!layer) continue;
      if (layer.Name === 'prectype') return layer;
      const nested = findLayer(layer.Layer);
      if (nested) return nested;
    }
    return undefined;
  };
  const layer = findLayer(layers);
  const extents = Array.isArray(layer?.Extent) ? layer.Extent : [layer?.Extent];
  const timeExtent = extents.find((extent) => extent?.['@_name'] === 'time');
  const availableTimes = typeof timeExtent?.['#text'] === 'string'
    ? timeExtent['#text'].split(',')
    : [];
  const latest = availableTimes
    .map((time) => ({ time: time.trim(), value: Date.parse(time.trim()) }))
    .filter(({ value }) => Number.isFinite(value) && value <= now && now - value <= maxSourceAge)
    .sort((a, b) => b.value - a.value)[0];
  if (!latest) throw new Error('DMI mangler et aktuelt observationstidspunkt for radarkortet');
  return latest;
}

function validatePng(image) {
  if (image.length > maxImageBytes) throw new Error('DMI returnerede et radarbillede, der er for stort');
  let png;
  try {
    png = PNG.sync.read(image);
  } catch {
    throw new Error('DMI returnerede et ugyldigt radarbillede');
  }
  if (png.width !== 512 || png.height !== 512) {
    throw new Error('DMI returnerede et radarbillede med uventet størrelse');
  }
  let opaquePixels = 0;
  for (let i = 3; i < png.data.length; i += 4) {
    if (png.data[i] >= 240) opaquePixels++;
  }
  if (opaquePixels < png.width * png.height * 0.9) {
    throw new Error('DMI’s radarkort mangler en læsbar geografisk baggrund');
  }
  return image;
}

export function createDmiRadarFrameStore({ directory = path.resolve('.env.dmi-radar-frames'), now = Date.now } = {}) {
  if (typeof directory !== 'string' || !directory || directory.includes('\0')) {
    throw new TypeError('Invalid directory');
  }
  if (typeof now !== 'function') throw new TypeError('Invalid clock');
  const root = path.resolve(directory);

  async function withDatabase(callback) {
    await mkdir(root, { recursive: true, mode: 0o700 });
    const databasePath = path.join(root, 'radar-frames.sqlite');
    const file = await open(databasePath, 'a', 0o600);
    await file.close();
    const db = new DatabaseSync(databasePath);
    try {
      db.exec(`
        PRAGMA busy_timeout = 10000;
        PRAGMA auto_vacuum = INCREMENTAL;
        CREATE TABLE IF NOT EXISTS dmi_radar_frames (
          source_time INTEGER PRIMARY KEY,
          captured_at INTEGER NOT NULL,
          image BLOB NOT NULL
        );
        CREATE INDEX IF NOT EXISTS dmi_radar_frames_captured_at
          ON dmi_radar_frames(captured_at);
      `);
      return callback(db);
    } finally {
      db.close();
    }
  }

  function currentTime() {
    const time = now();
    if (!Number.isFinite(time)) throw new RangeError('Invalid archive date');
    return time;
  }

  function deleteExpired(db, cutoff) {
    const deleted = Number(db.prepare('DELETE FROM dmi_radar_frames WHERE captured_at < ?').run(cutoff).changes);
    if (deleted) db.exec('PRAGMA incremental_vacuum');
    return deleted;
  }

  async function cleanup() {
    const cutoff = currentTime() - frameRetention;
    return withDatabase((db) => ({ deleted: deleteExpired(db, cutoff) }));
  }

  async function save({ time, capturedAt = currentTime(), image } = {}) {
    if (!Number.isSafeInteger(time) || time < 0) throw new TypeError('Invalid frame time');
    if (!Number.isFinite(capturedAt)) throw new TypeError('Invalid capture time');
    if (!(Buffer.isBuffer(image) || image instanceof Uint8Array)) throw new TypeError('Invalid frame image');
    const bytes = validatePng(Buffer.from(image));
    const archiveTime = currentTime();
    const cutoff = archiveTime - frameRetention;
    if (capturedAt < cutoff || capturedAt > archiveTime) throw new TypeError('Invalid capture time');
    return withDatabase((db) => {
      deleteExpired(db, cutoff);
      const inserted = Number(db.prepare(`INSERT OR IGNORE INTO dmi_radar_frames (source_time, captured_at, image)
        VALUES (?, ?, ?)`).run(time, capturedAt, bytes).changes);
      return { saved: inserted === 1 };
    });
  }

  async function listRecent() {
    const cutoff = currentTime() - frameRetention;
    return withDatabase((db) => {
      deleteExpired(db, cutoff);
      const rows = db.prepare(`SELECT source_time, captured_at FROM dmi_radar_frames
        WHERE captured_at >= ? ORDER BY source_time`).all(cutoff);
      return rows.map((row) => ({
        time: row.source_time,
        capturedAt: new Date(row.captured_at).toISOString(),
        url: `/api/dmi-radar-frames/${row.source_time}`
      }));
    });
  }

  async function get(time) {
    if (!Number.isSafeInteger(time) || time < 0) return null;
    const cutoff = currentTime() - frameRetention;
    return withDatabase((db) => {
      deleteExpired(db, cutoff);
      const row = db.prepare(`SELECT image FROM dmi_radar_frames
        WHERE source_time = ? AND captured_at >= ?`).get(time, cutoff);
      return row ? Buffer.from(row.image) : null;
    });
  }

  async function has(time) {
    if (!Number.isSafeInteger(time) || time < 0) return false;
    const cutoff = currentTime() - frameRetention;
    return withDatabase((db) => {
      deleteExpired(db, cutoff);
      return Boolean(db.prepare(`SELECT 1 FROM dmi_radar_frames
        WHERE source_time = ? AND captured_at >= ?`).get(time, cutoff));
    });
  }

  return { save, listRecent, get, has, cleanup };
}

export function createDmiRadarFrameCollector({
  fetchImpl = (...args) => fetch(...args),
  store = dmiRadarFrameStore,
  getCapabilities = createDmiCapabilitiesClient({ fetchImpl }),
  now = Date.now
} = {}) {
  return async function collectDmiRadarFrame() {
    await store.cleanup();
    const { xml } = await getCapabilities();
    if (typeof xml !== 'string') throw new Error('DMI WMS capabilities er utilgængelige');
    const frame = parseRadarFrameTime(xml, now());
    if (await store.has(frame.value)) return { saved: false, time: frame.value, duplicate: true };
    const url = new URL(serviceUrl);
    url.search = new URLSearchParams({
      SERVICE: 'WMS',
      VERSION: '1.1.1',
      REQUEST: 'GetMap',
      FORMAT: 'image/png',
      TRANSPARENT: 'false',
      TIME: frame.time,
      LAYERS: 'prectype',
      WIDTH: '512',
      HEIGHT: '512',
      SRS: 'EPSG:3575',
      BBOX: bbox
    });
    const response = await fetchImpl(url, {
      headers: { Accept: 'image/png' },
      signal: AbortSignal.timeout(10_000)
    });
    const contentLength = Number(response.headers.get('content-length'));
    if (!response.ok || !response.headers.get('content-type')?.toLowerCase().startsWith('image/png') ||
        (Number.isFinite(contentLength) && contentLength > maxImageBytes)) {
      throw new Error(`DMI returnerede ikke et gyldigt radarbillede (HTTP ${response.status})`);
    }
    const image = validatePng(Buffer.from(await response.arrayBuffer()));
    if (Date.parse(frame.time) <= now() - frameRetention) {
      throw new Error('DMI’s radarbillede er for gammelt til at blive arkiveret');
    }
    const result = await store.save({ time: frame.value, capturedAt: now(), image });
    return { ...result, time: frame.value };
  };
}

export const dmiRadarFrameStore = createDmiRadarFrameStore();
export const collectDmiRadarFrame = createDmiRadarFrameCollector({
  getCapabilities: getDmiCapabilities
});
