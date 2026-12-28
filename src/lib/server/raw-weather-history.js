import { access, mkdir, open } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

export function normalizeArchivedRequestUrl(value) {
  if (value === undefined || value === null) return null;
  let url;
  try { url = new URL(value); }
  catch { throw new TypeError('Invalid request URL'); }
  if (url.protocol !== 'https:' || url.href.length > 8192) throw new TypeError('Invalid request URL');
  url.username = '';
  url.password = '';
  url.hash = '';
  for (const key of [...url.searchParams.keys()]) {
    if (/^(?:api[_-]?key|key|token|authorization|signature|sig|secret|password|passwd|credential)$/i.test(key)) {
      url.searchParams.set(key, '[REDACTED]');
    }
  }
  return url.href;
}

function identifier(value, name) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(value)) {
    throw new TypeError(`Invalid ${name}`);
  }
}

function timestamp(value, name) {
  if (typeof value !== 'string') throw new TypeError(`Invalid ${name}`);
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|[+-]\d{2}:\d{2})$/.exec(value);
  if (!match) throw new TypeError(`Invalid ${name}`);
  const [, year, month, day, hour, minute, second, zone] = match;
  const calendar = new Date(0);
  calendar.setUTCFullYear(Number(year), Number(month), 0);
  const maxDay = calendar.getUTCDate();
  if (Number(month) < 1 || Number(month) > 12 || Number(day) < 1 || Number(day) > maxDay ||
      Number(hour) > 23 || Number(minute) > 59 || Number(second) > 59 ||
      (zone !== 'Z' && (Number(zone.slice(1, 3)) > 23 || Number(zone.slice(4, 6)) > 59)) ||
      !Number.isFinite(Date.parse(value))) {
    throw new TypeError(`Invalid ${name}`);
  }
  return value;
}

function validateJson(value, seen = new Set()) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return;
  if (typeof value === 'number' && Number.isFinite(value)) return;
  if (typeof value !== 'object' || seen.has(value)) throw new TypeError('Payload must be JSON-compatible');
  if (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype &&
      Object.getPrototypeOf(value) !== null) throw new TypeError('Payload must be JSON-compatible');
  if (Object.getOwnPropertySymbols(value).length) throw new TypeError('Payload must be JSON-compatible');
  seen.add(value);
  const keys = Object.getOwnPropertyNames(value);
  if (Array.isArray(value)) {
    if (keys.length !== value.length + 1) throw new TypeError('Payload must be JSON-compatible');
    for (let i = 0; i < value.length; i++) {
      if (!Object.hasOwn(value, i)) throw new TypeError('Payload must be JSON-compatible');
    }
  }
  for (const key of keys) {
    if (Array.isArray(value) && key === 'length') continue;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) {
      throw new TypeError('Payload must be JSON-compatible');
    }
    validateJson(descriptor.value, seen);
  }
  seen.delete(value);
}

function stringifyJson(value) {
  if (typeof value === 'number' && Object.is(value, -0)) return '-0';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${Array.from({ length: value.length }, (_, i) => stringifyJson(value[i])).join(',')}]`;
  }
  return `{${Object.keys(value).map((key) => `${JSON.stringify(key)}:${stringifyJson(value[key])}`).join(',')}}`;
}

export function createRawWeatherHistory({ directory = path.resolve('.env.forecast-history'), now = Date.now } = {}) {
  if (typeof directory !== 'string' || !directory || directory.includes('\0')) {
    throw new TypeError('Invalid directory');
  }
  if (typeof now !== 'function') throw new TypeError('Invalid clock');
  const root = path.resolve(directory);

  async function withDatabase(callback) {
    await mkdir(root, { recursive: true, mode: 0o700 });
    const databasePath = path.join(root, 'history.sqlite');
    const file = await open(databasePath, 'a', 0o600);
    await file.close();
    const db = new DatabaseSync(databasePath);
    try {
      db.exec('PRAGMA busy_timeout = 10000; BEGIN IMMEDIATE');
      try {
        db.exec(`
          CREATE TABLE IF NOT EXISTS raw_weather_snapshots (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            source TEXT NOT NULL,
            resource TEXT NOT NULL,
            city TEXT,
            request_url TEXT,
            source_fetched_at TEXT NOT NULL,
            archived_at INTEGER NOT NULL,
            payload_json TEXT NOT NULL
          );
          CREATE INDEX IF NOT EXISTS raw_weather_snapshots_archived_at
            ON raw_weather_snapshots(archived_at);
          CREATE INDEX IF NOT EXISTS raw_weather_snapshots_key_latest
            ON raw_weather_snapshots(source, resource, city, archived_at DESC, id DESC, source_fetched_at);
          CREATE TABLE IF NOT EXISTS weather_collection_rotation (
            name TEXT PRIMARY KEY,
            last_id TEXT NOT NULL
          );
        `);
        const columns = db.prepare('PRAGMA table_info(raw_weather_snapshots)').all();
        if (!columns.some((column) => column.name === 'request_url')) {
          db.exec('ALTER TABLE raw_weather_snapshots ADD COLUMN request_url TEXT');
        }
        db.exec('COMMIT');
      } catch (error) {
        try { db.exec('ROLLBACK'); } catch { /* Preserve the original failure. */ }
        throw error;
      }
      return callback(db);
    } finally {
      db.close();
    }
  }

  function archiveTime() {
    const date = new Date(now());
    const value = date.toISOString();
    if (!/^\d{4}-\d{2}-\d{2}T/.test(value)) throw new RangeError('Invalid archive date');
    return date;
  }

  async function save(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('Invalid snapshot');
    const { source, resource, city = null, fetchedAt, payload } = input;
    const requestUrl = normalizeArchivedRequestUrl(input.requestUrl ?? input.url);
    identifier(source, 'source');
    identifier(resource, 'resource');
    if (city !== null) identifier(city, 'city');
    timestamp(fetchedAt, 'fetchedAt');
    validateJson(payload);
    const payloadJson = stringifyJson(payload);
    const archivedAt = archiveTime();
    return withDatabase((db) => {
      const result = db.prepare(`INSERT INTO raw_weather_snapshots
        (source, resource, city, request_url, source_fetched_at, archived_at, payload_json)
        VALUES (?, ?, ?, ?, ?, ?, ?)`).run(source, resource, city, requestUrl, fetchedAt, archivedAt.getTime(), payloadJson);
      return {
        id: Number(result.lastInsertRowid), source, resource, city, requestUrl, fetchedAt,
        archivedAt: archivedAt.toISOString(), payloadJson
      };
    });
  }

  async function list(filters = {}) {
    if (!filters || typeof filters !== 'object' || Array.isArray(filters)) throw new TypeError('Invalid filters');
    const clauses = [];
    const args = [];
    for (const key of ['source', 'resource', 'city']) {
      if (!Object.hasOwn(filters, key)) continue;
      if (key === 'city' && filters[key] === null) {
        clauses.push('city IS NULL');
      } else {
        identifier(filters[key], key);
        clauses.push(`${key} = ?`);
        args.push(filters[key]);
      }
    }
    return withDatabase((db) => {
      const where = clauses.length ? ` WHERE ${clauses.join(' AND ')}` : '';
      return db.prepare(`SELECT * FROM raw_weather_snapshots${where} ORDER BY id`).all(...args).map((row) => {
        JSON.parse(row.payload_json);
        return {
          id: row.id, source: row.source, resource: row.resource, city: row.city,
          requestUrl: row.request_url,
          fetchedAt: row.source_fetched_at, archivedAt: new Date(row.archived_at).toISOString(),
          payloadJson: row.payload_json
        };
      });
    });
  }

  async function latest({ source, resource, city = null } = {}) {
    identifier(source, 'source');
    identifier(resource, 'resource');
    if (city !== null) identifier(city, 'city');
    return withDatabase((db) => {
      const row = db.prepare(`SELECT id, source, resource, city, request_url, source_fetched_at, archived_at, payload_json
        FROM raw_weather_snapshots WHERE source = ? AND resource = ? AND city IS ?
        ORDER BY archived_at DESC, id DESC LIMIT 1`).get(source, resource, city);
      if (!row) return null;
      timestamp(row.source_fetched_at, 'fetchedAt');
      JSON.parse(row.payload_json);
      return {
        id: row.id, source: row.source, resource: row.resource, city: row.city,
        requestUrl: row.request_url,
        fetchedAt: row.source_fetched_at, archivedAt: new Date(row.archived_at).toISOString(),
        payloadJson: row.payload_json
      };
    });
  }

  // Request-only reader: never creates directories/tables, prunes, or snapshots.
  // Include every archived page and distinct fetch, not only latest(base key).
  async function listActualSnapshots({ source, resources, start, end }) {
    if (!['dmi-observation', 'dmi-climate'].includes(source) ||
        !Array.isArray(resources) || !resources.length) throw new TypeError('Invalid actual resources');
    for (const { base, compact } of resources) {
      identifier(base, 'resource');
      identifier(compact, 'resource');
    }
    if (!Number.isFinite(start) || !Number.isFinite(end) || start > end) {
      throw new TypeError('Invalid actual time range');
    }
    const databasePath = path.join(root, 'history.sqlite');
    try { await access(databasePath); }
    catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
    const db = new DatabaseSync(databasePath, { readOnly: true });
    try {
      db.exec('PRAGMA busy_timeout = 10000');
      if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'raw_weather_snapshots'").get()) return [];
      const matches = resources.map(() => '(resource = ? OR resource GLOB ? OR resource GLOB ?)').join(' OR ');
      const args = resources.flatMap(({ base, compact }) => [base, `${base}-offset-[0-9]*`, `${compact}-[0-9A-Za-z]*`]);
      return db.prepare(`SELECT DISTINCT source, resource, source_fetched_at AS fetchedAt, payload_json AS payloadJson
        FROM raw_weather_snapshots WHERE source IN (?, ?) AND city IS NULL AND (${matches})
          AND archived_at >= ? AND archived_at <= ?
          AND julianday(source_fetched_at) >= julianday(?) AND julianday(source_fetched_at) <= julianday(?)
        ORDER BY source_fetched_at, resource, payload_json`)
        .all(source, `${source}-backfill`, ...args, end - RETENTION_MS, end, new Date(start).toISOString(), new Date(end).toISOString());
    } finally { db.close(); }
  }

  async function cleanup({ retentionDays = 30 } = {}) {
    if (retentionDays !== 30) {
      throw new RangeError('Raw weather history retention is fixed at 30 days');
    }
    const cutoff = archiveTime().getTime() - RETENTION_MS;
    return withDatabase((db) => ({
      deleted: Number(db.prepare('DELETE FROM raw_weather_snapshots WHERE archived_at < ?').run(cutoff).changes)
    }));
  }

  async function nextDmiMapLocation(ids) {
    if (!Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length ||
        ids.some((id) => typeof id !== 'string' || !/^\d{1,20}$/.test(id))) {
      throw new TypeError('Invalid DMI map locations');
    }
    return withDatabase((db) => {
      db.exec('BEGIN IMMEDIATE');
      try {
        const row = db.prepare('SELECT last_id FROM weather_collection_rotation WHERE name = ?').get('dmi-map');
        const next = ids[(row ? ids.indexOf(row.last_id) + 1 : 0) % ids.length];
        db.prepare(`INSERT INTO weather_collection_rotation (name, last_id) VALUES (?, ?)
          ON CONFLICT(name) DO UPDATE SET last_id = excluded.last_id`).run('dmi-map', next);
        db.exec('COMMIT');
        return next;
      } catch (error) {
        try { db.exec('ROLLBACK'); } catch { /* Preserve the original failure. */ }
        throw error;
      }
    });
  }

  async function snapshotLatest({ cityIds, stationIds, municipalityIds } = {}) {
    for (const [name, ids] of Object.entries({ cityIds, stationIds, municipalityIds })) {
      if (ids !== undefined && (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string' || !id))) {
        throw new TypeError(`Invalid ${name}`);
      }
    }
    return withDatabase((db) => {
      db.exec('BEGIN IMMEDIATE');
      try {
        const archivedAt = archiveTime().getTime();
        const bucket = Math.floor(archivedAt / 900000) * 900000;
        const cutoff = archivedAt - RETENTION_MS;
        const candidates = db.prepare(`
          SELECT candidate.id, candidate.source, candidate.resource, candidate.city, candidate.source_fetched_at FROM (
            SELECT id, source, resource, city, source_fetched_at, ROW_NUMBER() OVER (
              PARTITION BY source, resource, city ORDER BY archived_at DESC, id DESC
            ) AS position
            FROM raw_weather_snapshots WHERE archived_at < ?
              AND source NOT IN ('dmi-observation-backfill', 'dmi-climate-backfill', 'dmi-station-climate-backfill')
          ) AS candidate
          WHERE candidate.position = 1 AND NOT EXISTS (
            SELECT 1 FROM raw_weather_snapshots AS current
            WHERE current.source = candidate.source AND current.resource = candidate.resource
              AND current.city IS candidate.city
              AND current.archived_at >= ? AND current.archived_at < ?
          )
        `).all(bucket, bucket, bucket + 900000);
        const getPayload = db.prepare('SELECT payload_json FROM raw_weather_snapshots WHERE id = ?');
        const insert = db.prepare(`INSERT INTO raw_weather_snapshots
          (source, resource, city, request_url, source_fetched_at, archived_at, payload_json)
          SELECT source, resource, city, request_url, source_fetched_at, ?, payload_json
          FROM raw_weather_snapshots WHERE id = ?`);
        let created = 0;
        for (const row of candidates) {
          if (cityIds && row.city !== null && !cityIds.includes(row.city)) continue;
          if (stationIds && row.source === 'dmi-observation') {
            const station = /^(?:observation|p)-([^-]+)-/.exec(row.resource)?.[1];
            if (!station || !stationIds.includes(station)) continue;
          }
          if (municipalityIds && row.source === 'dmi-climate') {
            const municipality = /^(?:municipality|p)-([^-]+)-/.exec(row.resource)?.[1];
            if (!municipality || !municipalityIds.includes(municipality)) continue;
          }
          if (cityIds && (row.source === 'dmi-map' || row.source === 'dmi-site') &&
              /^forecast-\d+$/.test(row.resource)) continue;
          timestamp(row.source_fetched_at, 'fetchedAt');
          JSON.parse(getPayload.get(row.id).payload_json);
          if (Date.parse(row.source_fetched_at) < cutoff) continue;
          insert.run(archivedAt, row.id);
          created++;
        }
        db.exec('COMMIT');
        return { created };
      } catch (error) {
        try { db.exec('ROLLBACK'); } catch { /* Preserve the original failure. */ }
        throw error;
      }
    });
  }

  return { save, list, latest, listActualSnapshots, cleanup, snapshotLatest, nextDmiMapLocation };
}

export const rawWeatherHistory = createRawWeatherHistory();
