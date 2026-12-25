import { mkdir, open } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { XMLParser } from 'fast-xml-parser';
import { PNG } from 'pngjs';
import { dmiWmsLayers } from '../dmi-wms-layers.js';
import { createDmiCapabilitiesClient } from './dmi-capabilities.js';
import { isWeatherArchiveOnly } from './raw-weather-fetch.js';

const retention = 24 * 60 * 60_000;
const maxSourceAge = 60 * 60_000;
const maxReferenceAge = 12 * 60 * 60_000;
const maxImageBytes = 2 * 1024 * 1024;
const maxFramesPerLayer = 24;
const serviceUrl = 'https://www.dmi.dk/ZoombareKort/map';
const bbox = '-300000,-4050000,400000,-3350000';

const layerIds = new Set(dmiWmsLayers.map(({ id }) => id));
const observationLayers = new Set(['radar', 'opera']);

export function isDmiWmsLayer(layer) {
  return layerIds.has(layer);
}

function currentTime(now) {
  const value = now();
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError('Invalid archive date');
  return value;
}

function validatePng(image) {
  if (!(image instanceof Uint8Array) || image.length < 24 || image.length > maxImageBytes) {
    throw new Error('Ugyldigt DMI WMS-billede');
  }
  const bytes = Buffer.from(image);
  if (!bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ||
      bytes.readUInt32BE(8) !== 13 || bytes.toString('ascii', 12, 16) !== 'IHDR' ||
      bytes.readUInt32BE(16) !== 512 || bytes.readUInt32BE(20) !== 512) {
    throw new Error('Ugyldigt DMI WMS-billede eller uventet størrelse');
  }
  try {
    PNG.sync.read(bytes);
  } catch {
    throw new Error('Ugyldigt DMI WMS-billede');
  }
  return bytes;
}

function findLayer(items, name) {
  for (const layer of Array.isArray(items) ? items : [items]) {
    if (!layer) continue;
    if (layer.Name === name) return layer;
    const found = findLayer(layer.Layer, name);
    if (found) return found;
  }
}

function layerExtents(root, name) {
  const value = findLayer(root, name)?.Extent;
  return Array.isArray(value) ? value : [value];
}

function parseLayerFrames(root, layer, now) {
  const values = layerExtents(root, layer).find((item) => item?.['@_name'] === 'time')?.['#text'];
  if (typeof values !== 'string') throw new Error('DMI mangler WMS-tidspunkter');
  const times = [...new Set(values.split(',').map((item) => Date.parse(item.trim()))
    .filter(Number.isFinite))].sort((a, b) => a - b);
  if (!times.length) throw new Error('DMI mangler gyldige WMS-tidspunkter');

  if (observationLayers.has(layer)) {
    const time = times.filter((value) => value <= now).at(-1);
    if (!time) throw new Error('DMI mangler gyldige observationstidspunkter');
    if (now - time > maxSourceAge) throw new Error('DMI’s WMS-observation er for gammel');
    return times.filter((value) => value <= now && now - value <= retention)
      .map((time) => ({ time, referenceTime: 0 }));
  }

  const reference = layerExtents(root, layer)
    .find((item) => item?.['@_name'] === 'reference_time')?.['@_default'];
  const referenceTime = Date.parse(reference);
  if (!Number.isFinite(referenceTime) || referenceTime > now || now - referenceTime > maxReferenceAge) {
    throw new Error('DMI mangler en aktuel WMS-prognose');
  }
  const forecastTimes = times.filter((time) => time >= referenceTime);
  if (!forecastTimes.length) throw new Error('DMI mangler WMS-prognosetidspunkter');
  return forecastTimes.map((time) => ({ time, referenceTime }));
}

export function createDmiWmsFrameStore({ directory = path.resolve('.env.dmi-wms-frames'), now = Date.now } = {}) {
  if (typeof directory !== 'string' || !directory || directory.includes('\0')) throw new TypeError('Invalid directory');
  if (typeof now !== 'function') throw new TypeError('Invalid clock');
  const root = path.resolve(directory);

  function database(callback) {
    return (async () => {
      await mkdir(root, { recursive: true, mode: 0o700 });
      const filename = path.join(root, 'wms-frames.sqlite');
      const file = await open(filename, 'a', 0o600);
      await file.close();
      const db = new DatabaseSync(filename);
      try {
        db.exec(`PRAGMA busy_timeout = 10000;
          PRAGMA auto_vacuum = INCREMENTAL;
          CREATE TABLE IF NOT EXISTS dmi_wms_frames (
            layer TEXT NOT NULL, source_time INTEGER NOT NULL, reference_time INTEGER NOT NULL,
            captured_at INTEGER NOT NULL, image BLOB NOT NULL,
            PRIMARY KEY (layer, source_time, reference_time)
          );
          CREATE INDEX IF NOT EXISTS dmi_wms_frames_captured_at ON dmi_wms_frames(captured_at);`);
        return callback(db);
      } finally {
        db.close();
      }
    })();
  }

  function prune(db, cutoff) {
    const deleted = Number(db.prepare('DELETE FROM dmi_wms_frames WHERE captured_at < ?').run(cutoff).changes);
    if (deleted) db.exec('PRAGMA incremental_vacuum');
    return deleted;
  }

  async function cleanup() {
    const cutoff = currentTime(now) - retention;
    return database((db) => ({ deleted: prune(db, cutoff) }));
  }

  async function save({ layer, time, referenceTime = 0, capturedAt = currentTime(now), image } = {}) {
    if (!isDmiWmsLayer(layer)) throw new TypeError('Invalid DMI WMS layer');
    if (!Number.isSafeInteger(time) || time < 0 || !Number.isSafeInteger(referenceTime) || referenceTime < 0) {
      throw new TypeError('Invalid DMI WMS frame time');
    }
    const nowValue = currentTime(now);
    if (!Number.isSafeInteger(capturedAt) || capturedAt < nowValue - retention || capturedAt > nowValue) {
      throw new TypeError('Invalid DMI WMS capture time');
    }
    const bytes = validatePng(image);
    return database((db) => {
      prune(db, nowValue - retention);
      const result = db.prepare(`INSERT OR IGNORE INTO dmi_wms_frames
        (layer, source_time, reference_time, captured_at, image) VALUES (?, ?, ?, ?, ?)`)
        .run(layer, time, referenceTime, capturedAt, bytes);
      return { saved: Number(result.changes) === 1 };
    });
  }

  async function lookup(layer, time, referenceTime, withImage) {
    if (!isDmiWmsLayer(layer) || !Number.isSafeInteger(time) || time < 0 ||
        !Number.isSafeInteger(referenceTime) || referenceTime < 0) return null;
    const cutoff = currentTime(now) - retention;
    return database((db) => {
      prune(db, cutoff);
      const row = db.prepare(`SELECT ${withImage ? 'image' : '1'} FROM dmi_wms_frames
        WHERE layer = ? AND source_time = ? AND reference_time = ? AND captured_at >= ?`)
        .get(layer, time, referenceTime, cutoff);
      return row ? (withImage ? Buffer.from(row.image) : true) : null;
    });
  }

  async function listRecent(layer) {
    if (!isDmiWmsLayer(layer)) throw new TypeError('Invalid DMI WMS layer');
    const cutoff = currentTime(now) - retention;
    return database((db) => {
      prune(db, cutoff);
      return db.prepare(`SELECT source_time, reference_time, captured_at FROM dmi_wms_frames
        WHERE layer = ? AND captured_at >= ? ORDER BY source_time, reference_time, captured_at`)
        .all(layer, cutoff).map(({ source_time: time, reference_time: referenceTime, captured_at: capturedAt }) => ({
          time,
          referenceTime,
          capturedAt,
          url: `/api/dmi-wms-frames/${layer}/${referenceTime}-${time}`
        }));
    });
  }

  return {
    cleanup, save, listRecent,
    has: (layer, time, referenceTime) => lookup(layer, time, referenceTime, false),
    get: (layer, time, referenceTime) => lookup(layer, time, referenceTime, true)
  };
}

export function createDmiWmsFrameCollector({
  fetchImpl = (...args) => fetch(...args),
  store = dmiWmsFrameStore,
  getCapabilities = createDmiCapabilitiesClient({ fetchImpl }),
  now = Date.now,
  archiveOnly = isWeatherArchiveOnly,
  wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
  random = Math.random,
  spacing = 5_000
} = {}) {
  return async function collectDmiWmsFrames(policy, shouldStop = () => false, selectedLayer) {
    const layers = selectedLayer === undefined ? dmiWmsLayers.map(({ id }) => id) : [selectedLayer];
    if (layers.some((layer) => !isDmiWmsLayer(layer))) throw new TypeError('Invalid DMI WMS layer');
    await store.cleanup();
    if (archiveOnly()) throw new Error('DMI WMS collection unavailable in archive-only mode');
    if (shouldStop()) throw new Error('DMI WMS collection interrupted by shutdown');
    const { xml } = await getCapabilities();
    if (typeof xml !== 'string') throw new Error('DMI WMS capabilities er utilgængelige');
    const parsed = new XMLParser({ ignoreAttributes: false }).parse(xml);
    const root = (parsed.WMT_MS_Capabilities ?? parsed.WMS_Capabilities)?.Capability?.Layer;
    if (!root) throw new Error('DMI WMS capabilities mangler lag');

    const failures = [];
    let saved = 0;
    let attempts = 0;
    for (const layer of layers) {
      if (shouldStop()) throw new Error('DMI WMS collection interrupted by shutdown');
      try {
        const frames = parseLayerFrames(root, layer, now());
        const missing = [];
        for (const frame of frames) {
          if (!(await store.has(layer, frame.time, frame.referenceTime))) missing.push(frame);
        }
        const batch = observationLayers.has(layer)
          ? missing.slice(-maxFramesPerLayer).reverse()
          : missing.slice(0, maxFramesPerLayer);
        for (const frame of batch) {
          try {
            if (attempts) await wait(spacing * (1 + random()));
            if (shouldStop()) throw new Error('DMI WMS collection interrupted by shutdown');
            attempts++;
            const url = new URL(serviceUrl);
            url.search = new URLSearchParams({
              SERVICE: 'WMS', VERSION: '1.1.1', REQUEST: 'GetMap', FORMAT: 'image/png',
              TRANSPARENT: 'false', TIME: new Date(frame.time).toISOString(),
              ...(frame.referenceTime ? { REFERENCE_TIME: new Date(frame.referenceTime).toISOString() } : {}),
              LAYERS: layer, WIDTH: '512', HEIGHT: '512', SRS: 'EPSG:3575', BBOX: bbox
            });
            policy?.setRequestUrl?.(url);
            const response = await fetchImpl(url, {
              headers: { Accept: 'image/png' }, signal: AbortSignal.timeout(10_000), redirect: 'error'
            });
            if (response.status === 429 || response.status === 503) {
              const retryAfter = response.headers.get('retry-after');
              if (retryAfter && /^\d+$/.test(retryAfter)) policy?.setMinimumDelay(Number(retryAfter) * 1000);
              else if (retryAfter && Number.isFinite(Date.parse(retryAfter))) policy?.setExpiresAt(Date.parse(retryAfter));
              const error = new Error(`DMI afviste WMS-forespørgslen midlertidigt (HTTP ${response.status})`);
              error.throttled = true;
              error.httpStatus = response.status;
              throw error;
            }
            const length = Number(response.headers.get('content-length'));
            if (!response.ok || !response.headers.get('content-type')?.toLowerCase().startsWith('image/png') ||
                (Number.isFinite(length) && length > maxImageBytes)) {
              throw new Error(`DMI returnerede ikke et gyldigt WMS-billede (HTTP ${response.status})`);
            }
            const image = validatePng(Buffer.from(await response.arrayBuffer()));
            const result = await store.save({ layer, ...frame, capturedAt: now(), image });
            if (result.saved) saved++;
          } catch (error) {
            if (shouldStop() || error.throttled) throw error;
            failures.push(`${layer} ${new Date(frame.time).toISOString()}: ${error instanceof Error ? error.message : String(error)}`);
          }
        }
      } catch (error) {
        if (shouldStop()) throw new Error('DMI WMS collection interrupted by shutdown');
        if (error.throttled) throw error;
        failures.push(`${layer}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    if (failures.length) throw new AggregateError(failures.map((message) => new Error(message)), failures.join('; '));
    return { saved, attempts };
  };
}

export const dmiWmsFrameStore = createDmiWmsFrameStore();
export const collectDmiWmsFrames = createDmiWmsFrameCollector();
