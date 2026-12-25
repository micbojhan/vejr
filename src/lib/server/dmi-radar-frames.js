import { mkdir, open } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { XMLParser } from 'fast-xml-parser';
import { PNG } from 'pngjs';
import { createDmiCapabilitiesClient, getDmiCapabilities } from './dmi-capabilities.js';

const serviceUrl = 'https://www.dmi.dk/ZoombareKort/map';
const frameRetention = 24 * 60 * 60 * 1000;
const maxSourceAge = 60 * 60 * 1000;
const maxForecastAge = 30 * 60 * 1000;
const maxImageBytes = 2 * 1024 * 1024;
const bbox = '-130000,-3860000,220000,-3570000';

function parseRadarFrames(xml, now) {
  const parsed = new XMLParser({ ignoreAttributes: false }).parse(xml);
  const layers = parsed.WMT_MS_Capabilities?.Capability?.Layer?.Layer;
  const findLayer = (items, name) => {
    for (const layer of Array.isArray(items) ? items : [items]) {
      if (!layer) continue;
      if (layer.Name === name) return layer;
      const nested = findLayer(layer.Layer, name);
      if (nested) return nested;
    }
    return undefined;
  };
  function extents(name) {
    const value = findLayer(layers, name)?.Extent;
    return Array.isArray(value) ? value : [value];
  }
  function times(items) {
    const value = items.find((extent) => extent?.['@_name'] === 'time')?.['#text'];
    if (typeof value !== 'string') throw new Error('DMI mangler tidspunkter for radarkortet');
    const entries = value.split(',').map((item) => {
      const time = item.trim();
      const value = Date.parse(time);
      if (!Number.isFinite(value)) throw new Error('DMI returnerede ugyldige radartidspunkter');
      return { time, value };
    });
    return [...new Map(entries.map((entry) => [entry.value, entry])).values()]
      .sort((a, b) => a.value - b.value);
  }

  const result = { observations: [], forecast: [], errors: [] };
  try {
    const observed = times(extents('prectype'))
      .filter((item) => item.value <= now && now - item.value <= frameRetention);
    const latest = observed.at(-1);
    if (!latest || now - latest.value > maxSourceAge) {
      throw new Error('DMI mangler et aktuelt observationstidspunkt for radarkortet');
    }
    result.observations = observed;
  } catch (error) {
    result.errors.push(`observation: ${error instanceof Error ? error.message : String(error)}`);
  }
  try {
    const forecastExtents = extents('nowcast_radar');
    const reference = forecastExtents.find((extent) => extent?.['@_name'] === 'reference_time')?.['@_default'];
    const referenceTime = Date.parse(reference);
    if (!Number.isFinite(referenceTime) || referenceTime > now || now - referenceTime > maxForecastAge) {
      throw new Error('DMI mangler en aktuel radarfremskrivning');
    }
    const forecast = times(forecastExtents).filter((item) => item.value >= referenceTime);
    if (!forecast.length) throw new Error('DMI mangler fremtidige radartidspunkter');
    result.forecast = forecast;
    result.reference = reference;
    result.referenceTime = referenceTime;
  } catch (error) {
    result.errors.push(`fremskrivning: ${error instanceof Error ? error.message : String(error)}`);
  }
  return result;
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
        CREATE TABLE IF NOT EXISTS dmi_radar_forecast_frames (
          reference_time INTEGER NOT NULL,
          source_time INTEGER NOT NULL,
          captured_at INTEGER NOT NULL,
          image BLOB NOT NULL,
          PRIMARY KEY (reference_time, source_time)
        );
        CREATE INDEX IF NOT EXISTS dmi_radar_forecast_frames_captured_at
          ON dmi_radar_forecast_frames(captured_at);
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
    const deleted = Number(db.prepare('DELETE FROM dmi_radar_frames WHERE captured_at < ?').run(cutoff).changes) +
      Number(db.prepare('DELETE FROM dmi_radar_forecast_frames WHERE captured_at < ?').run(cutoff).changes);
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
    const now = currentTime();
    const cutoff = now - frameRetention;
    return withDatabase((db) => {
      deleteExpired(db, cutoff);
      const rows = db.prepare(`SELECT source_time, captured_at FROM dmi_radar_frames
        WHERE captured_at >= ? ORDER BY source_time`).all(cutoff);
      const observations = rows.map((row) => ({
        time: row.source_time,
        capturedAt: new Date(row.captured_at).toISOString(),
        kind: 'observation',
        url: `/api/dmi-radar-frames/${row.source_time}`
      }));
      const forecastRows = db.prepare(`SELECT source_time, reference_time, captured_at FROM (
        SELECT source_time, reference_time, captured_at,
          ROW_NUMBER() OVER (PARTITION BY source_time ORDER BY reference_time DESC) AS position
        FROM dmi_radar_forecast_frames
        WHERE source_time > ? AND reference_time <= ? AND reference_time >= ?
          AND captured_at >= ?
      ) WHERE position = 1 ORDER BY source_time`)
        .all(now, now, now - maxForecastAge, cutoff);
      const forecasts = forecastRows.map((row) => ({
        time: row.source_time,
        capturedAt: new Date(row.captured_at).toISOString(),
        kind: 'forecast',
        referenceTime: row.reference_time,
        url: `/api/dmi-radar-frames/forecast-${row.reference_time}-${row.source_time}`
      }));
      return [...observations, ...forecasts];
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

  async function saveForecast({ time, referenceTime, capturedAt = currentTime(), image } = {}) {
    if (!Number.isSafeInteger(time) || time < 0 || !Number.isSafeInteger(referenceTime) ||
        referenceTime < 0 || time < referenceTime) throw new TypeError('Invalid forecast time');
    const archiveTime = currentTime();
    if (!Number.isFinite(capturedAt) || capturedAt < archiveTime - frameRetention || capturedAt > archiveTime) {
      throw new TypeError('Invalid capture time');
    }
    if (!(Buffer.isBuffer(image) || image instanceof Uint8Array)) throw new TypeError('Invalid frame image');
    const bytes = validatePng(Buffer.from(image));
    return withDatabase((db) => {
      deleteExpired(db, archiveTime - frameRetention);
      const inserted = Number(db.prepare(`INSERT OR IGNORE INTO dmi_radar_forecast_frames
        (reference_time, source_time, captured_at, image) VALUES (?, ?, ?, ?)`)
        .run(referenceTime, time, capturedAt, bytes).changes);
      return { saved: inserted === 1 };
    });
  }

  async function hasForecast(time, referenceTime) {
    if (!Number.isSafeInteger(time) || time < 0 || !Number.isSafeInteger(referenceTime) || referenceTime < 0) return false;
    const cutoff = currentTime() - frameRetention;
    return withDatabase((db) => {
      deleteExpired(db, cutoff);
      return Boolean(db.prepare(`SELECT 1 FROM dmi_radar_forecast_frames
        WHERE source_time = ? AND reference_time = ? AND captured_at >= ?`).get(time, referenceTime, cutoff));
    });
  }

  async function getForecast(time, referenceTime) {
    if (!Number.isSafeInteger(time) || time < 0 || !Number.isSafeInteger(referenceTime) || referenceTime < 0) return null;
    const cutoff = currentTime() - frameRetention;
    return withDatabase((db) => {
      deleteExpired(db, cutoff);
      const row = db.prepare(`SELECT image FROM dmi_radar_forecast_frames
        WHERE source_time = ? AND reference_time = ? AND captured_at >= ?`).get(time, referenceTime, cutoff);
      return row ? Buffer.from(row.image) : null;
    });
  }

  return { save, listRecent, get, has, saveForecast, hasForecast, getForecast, cleanup };
}

export function createDmiRadarFrameCollector({
  fetchImpl = (...args) => fetch(...args),
  store = dmiRadarFrameStore,
  getCapabilities = createDmiCapabilitiesClient({ fetchImpl }),
  now = Date.now,
  wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
  random = Math.random,
  spacing = 5_000
} = {}) {
  return async function collectDmiRadarFrame(policy, shouldStop = () => false) {
    await store.cleanup();
    const { xml } = await getCapabilities();
    if (typeof xml !== 'string') throw new Error('DMI WMS capabilities er utilgængelige');
    const { observations, forecast, reference, referenceTime, errors } = parseRadarFrames(xml, now());
    const frames = [
      ...forecast.map((frame) => ({ ...frame, kind: 'forecast' })),
      ...observations.reverse().map((frame) => ({ ...frame, kind: 'observation' }))
    ];
    let attempts = 0;
    let saved = 0;
    let throttled = false;
    let throttleStatus;
    const failures = [...errors];
    for (const frame of frames) {
      if (shouldStop()) throw new Error('DMI radar collection interrupted by shutdown');
      try {
        const exists = frame.kind === 'observation'
          ? await store.has(frame.value)
          : await store.hasForecast(frame.value, referenceTime);
        if (exists) continue;
        if (attempts > 0) await wait(spacing * (1 + random() * 2));
        if (shouldStop()) throw new Error('DMI radar collection interrupted by shutdown');
        attempts++;
        const url = new URL(serviceUrl);
        url.search = new URLSearchParams({
          SERVICE: 'WMS', VERSION: '1.1.1', REQUEST: 'GetMap', FORMAT: 'image/png',
          TRANSPARENT: 'false', TIME: frame.time,
          ...(frame.kind === 'forecast' ? { REFERENCE_TIME: reference } : {}),
          LAYERS: frame.kind === 'forecast' ? 'nowcast_radar' : 'prectype',
          WIDTH: '512', HEIGHT: '512', SRS: 'EPSG:3575', BBOX: bbox
        });
        policy?.setRequestUrl?.(url);
        const response = await fetchImpl(url, {
          headers: { Accept: 'image/png' },
          signal: AbortSignal.timeout(10_000)
        });
        if (response.status === 429 || response.status === 503) {
          throttled = true;
          throttleStatus = response.status;
          const retryAfter = response.headers.get('retry-after');
          if (retryAfter && /^\d+$/.test(retryAfter)) {
            policy?.setMinimumDelay(Number(retryAfter) * 1000);
          } else if (retryAfter && Number.isFinite(Date.parse(retryAfter))) {
            policy?.setExpiresAt(Date.parse(retryAfter));
          }
          throw new Error(`DMI afviste radarforespørgslen midlertidigt (HTTP ${response.status})`);
        }
        const contentLength = Number(response.headers.get('content-length'));
        if (!response.ok || !response.headers.get('content-type')?.toLowerCase().startsWith('image/png') ||
            (Number.isFinite(contentLength) && contentLength > maxImageBytes)) {
          throw new Error(`DMI returnerede ikke et gyldigt radarbillede (HTTP ${response.status})`);
        }
        const image = validatePng(Buffer.from(await response.arrayBuffer()));
        const result = frame.kind === 'observation'
          ? await store.save({ time: frame.value, capturedAt: now(), image })
          : await store.saveForecast({ time: frame.value, referenceTime, capturedAt: now(), image });
        if (result.saved) saved++;
      } catch (error) {
        failures.push(`${frame.kind} ${frame.time}: ${error instanceof Error ? error.message : String(error)}`);
        if (throttled) break;
      }
    }
    if (failures.length) {
      const error = new AggregateError(failures.map((message) => new Error(message)), failures.join('; '));
      if (throttled) {
        error.throttled = true;
        error.httpStatus = throttleStatus;
      }
      throw error;
    }
    return { saved, attempts };
  };
}

export const dmiRadarFrameStore = createDmiRadarFrameStore();
export const collectDmiRadarFrame = createDmiRadarFrameCollector({
  getCapabilities: getDmiCapabilities
});
