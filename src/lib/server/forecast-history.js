import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, unlink } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { forecastTimestamp } from './forecast-timestamp.js';
import { LONG_GRAPH_HISTORY_HOURS } from '../graph-history-range.js';

const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const DATABASE_NAME = 'history.sqlite';
function identifier(value, name) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(value)) {
    throw new TypeError(`Invalid ${name}`);
  }
}

function validateJson(value, seen = new Set()) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return;
  if (typeof value === 'number' && Number.isFinite(value)) return;
  if (typeof value !== 'object' || seen.has(value)) throw new TypeError('Data must be JSON-compatible');
  if (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype &&
      Object.getPrototypeOf(value) !== null) throw new TypeError('Data must be JSON-compatible');
  seen.add(value);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      if (!Object.hasOwn(value, i)) throw new TypeError('Data must be JSON-compatible');
      validateJson(value[i], seen);
    }
    if (Object.keys(value).length !== value.length) throw new TypeError('Data must be JSON-compatible');
  } else {
    for (const key of Object.keys(value)) validateJson(value[key], seen);
  }
  if (Object.getOwnPropertySymbols(value).length) throw new TypeError('Data must be JSON-compatible');
  seen.delete(value);
}

function validateRecord(record, kind, source, city, hour) {
  const dataKey = kind === 'forecast' ? 'points' : 'observations';
  if (!record || record.version !== 1 || record.type !== kind ||
      record.source !== source || (city ? record.city !== city : Object.hasOwn(record, 'city')) ||
      typeof record.savedAt !== 'string' || record.savedAt.slice(0, 13) !== hour ||
      !Number.isFinite(Date.parse(record.savedAt)) ||
      new Date(record.savedAt).toISOString() !== record.savedAt ||
      !Object.hasOwn(record, dataKey)) {
    throw new Error('Invalid forecast history snapshot');
  }
  identifier(source, 'source');
  if (city) identifier(city, 'city');
  validateJson(record);
}

function retainRecentSamples(record, cutoff) {
  const recent = (value) => {
    const time = Date.parse(value);
    return !Number.isFinite(time) || time >= cutoff;
  };
  if (record.type === 'forecast' && Array.isArray(record.points)) {
    const points = record.points.filter((point) => recent(point?.time));
    return points.length === record.points.length ? record : { ...record, points };
  }
  const observations = record.observations;
  if (record.type !== 'observations' || !observations || typeof observations !== 'object') return record;
  if (record.source.startsWith('dmi-climate-') && Array.isArray(observations.points)) {
    const points = observations.points.filter((point) => recent(point?.from));
    return points.length === observations.points.length
      ? record
      : { ...record, observations: { ...observations, points } };
  }
  if ((record.source === 'dmi-odum-06072' || /^dmi-station-\d{5}$/.test(record.source)) && !Array.isArray(observations)) {
    let changed = false;
    const retained = Object.fromEntries(Object.entries(observations).map(([key, value]) => {
      if (!recent(value?.observed)) {
        changed = true;
        return [key, null];
      }
      return [key, value];
    }));
    return changed ? { ...record, observations: retained } : record;
  }
  return record;
}

export function createForecastHistory({ directory = path.resolve('.env.forecast-history'), now = Date.now } = {}) {
  if (typeof directory !== 'string' || !directory || directory.includes('\0')) {
    throw new TypeError('Invalid directory');
  }
  if (typeof now !== 'function') throw new TypeError('Invalid clock');
  const root = path.resolve(directory);

  async function withDatabase(callback) {
    await mkdir(root, { recursive: true, mode: 0o700 });
    const databasePath = path.join(root, DATABASE_NAME);
    const file = await open(databasePath, 'a', 0o600);
    await file.close();
    const db = new DatabaseSync(databasePath);
    try {
      db.exec(`
        PRAGMA busy_timeout = 10000;
        CREATE TABLE IF NOT EXISTS snapshots (
          kind TEXT NOT NULL,
          source TEXT NOT NULL,
          city TEXT NOT NULL,
          hour TEXT NOT NULL,
          saved_at INTEGER NOT NULL,
          record TEXT NOT NULL,
          PRIMARY KEY (kind, source, city, hour)
        );
        CREATE INDEX IF NOT EXISTS snapshots_saved_at ON snapshots(saved_at);
        CREATE INDEX IF NOT EXISTS snapshots_forecast_lookup
          ON snapshots(kind, city, source, saved_at DESC);
        CREATE TABLE IF NOT EXISTS snapshot_revisions (
          kind TEXT NOT NULL,
          source TEXT NOT NULL,
          city TEXT NOT NULL,
          hour TEXT NOT NULL,
          saved_at INTEGER NOT NULL,
          record TEXT NOT NULL,
          PRIMARY KEY (kind, source, city, hour, saved_at)
        );
        CREATE INDEX IF NOT EXISTS snapshot_revisions_saved_at ON snapshot_revisions(saved_at);
        CREATE INDEX IF NOT EXISTS snapshot_revisions_forecast_lookup
          ON snapshot_revisions(kind, city, source, saved_at DESC);
      `);
      return callback(db);
    } finally {
      db.close();
    }
  }

  function transaction(db, callback) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = callback();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch { /* Preserve the original failure. */ }
      throw error;
    }
  }

  function archiveTime() {
    const savedAt = new Date(now()).toISOString();
    if (!/^\d{4}-\d{2}-\d{2}T/.test(savedAt)) throw new RangeError('Invalid snapshot date');
    return savedAt;
  }

  async function save(kind, input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('Invalid snapshot');
    identifier(input.source, 'source');
    if (kind === 'forecast' || input.city !== undefined) identifier(input.city, 'city');
    const dataKey = kind === 'forecast' ? 'points' : 'observations';
    validateJson(input[dataKey]);
    if (input.sourceRetrievedAt !== undefined) validateJson(input.sourceRetrievedAt);
    if (kind === 'forecast' && input.sourceIssuedAt !== undefined) validateJson(input.sourceIssuedAt);

    const savedAt = archiveTime();
    const hour = savedAt.slice(0, 13);
    const city = input.city ?? '';
    const record = retainRecentSamples({
      version: 1,
      type: kind,
      ...(city ? { city } : {}),
      source: input.source,
      savedAt,
      ...(input.sourceRetrievedAt !== undefined ? { sourceRetrievedAt: input.sourceRetrievedAt } : {}),
      ...(kind === 'forecast' && input.sourceIssuedAt !== undefined ? { sourceIssuedAt: input.sourceIssuedAt } : {}),
      [dataKey]: input[dataKey]
    }, Date.parse(savedAt) - RETENTION_MS);
    const contents = JSON.stringify(record);
    return withDatabase((db) => transaction(db, () => {
      db.prepare(`INSERT OR IGNORE INTO snapshots (kind, source, city, hour, saved_at, record)
        VALUES (?, ?, ?, ?, ?, ?)`).run(kind, input.source, city, hour, Date.parse(savedAt), contents);
      const row = db.prepare(`SELECT record FROM snapshots
        WHERE kind = ? AND source = ? AND city = ? AND hour = ?`).get(kind, input.source, city, hour);
      if (!row) throw new Error('Missing forecast history snapshot');
      const existing = JSON.parse(row.record);
      validateRecord(existing, kind, input.source, city, hour);
      return existing;
    }));
  }

  async function assertDirectories(parts) {
    let current = root;
    for (const part of [undefined, ...parts]) {
      if (part !== undefined) current = path.join(current, part);
      const stat = await lstat(current);
      if (!stat.isDirectory() || stat.isSymbolicLink()) {
        throw new Error(`Invalid legacy archive directory: ${current}`);
      }
    }
  }

  function sameFile(a, b) {
    return a.dev === b.dev && a.ino === b.ino && a.size === b.size &&
      a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
  }

  async function readLegacyFile(fullPath, parts) {
    await assertDirectories(parts.slice(0, -1));
    const before = await lstat(fullPath);
    if (!before.isFile() || before.isSymbolicLink()) {
      throw new Error(`Invalid legacy archive file: ${fullPath}`);
    }
    const handle = await open(fullPath, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    try {
      const opened = await handle.stat();
      if (!opened.isFile() || !sameFile(before, opened)) throw new Error(`Legacy snapshot changed: ${fullPath}`);
      const contents = await handle.readFile('utf8');
      const after = await handle.stat();
      const current = await lstat(fullPath);
      if (!current.isFile() || current.isSymbolicLink() || !sameFile(opened, after) ||
          !sameFile(after, current)) throw new Error(`Legacy snapshot changed: ${fullPath}`);
      return { contents, stat: current };
    } finally {
      await handle.close();
    }
  }

  async function scanLegacy() {
    const records = [];
    async function walk(folder, parts) {
      await assertDirectories(parts);
      for (const entry of await readdir(folder, { withFileTypes: true })) {
        const next = [...parts, entry.name];
        const fullPath = path.join(folder, entry.name);
        if (entry.isSymbolicLink()) throw new Error(`Unexpected legacy archive symlink: ${fullPath}`);
        if (entry.isDirectory()) {
          if (next.length >= 5) throw new Error(`Invalid legacy archive path: ${fullPath}`);
          await walk(fullPath, next);
        } else if (entry.isFile() && entry.name.endsWith('.json')) {
          const [day, category, sourceHex, cityHex, filename] = next;
          const kind = category === 'forecasts' ? 'forecast' : category === 'observations' ? 'observations' : '';
          const file = kind === 'forecast' ? filename : cityHex;
          if (!kind || next.length !== (kind === 'forecast' ? 5 : 4) || !/^\d{2}\.json$/.test(file)) {
            throw new Error(`Invalid legacy archive path: ${fullPath}`);
          }
          let fileData;
          try {
            fileData = await readLegacyFile(fullPath, next);
          } catch (error) {
            if (error.code === 'ENOENT') continue;
            throw error;
          }
          const { contents, stat } = fileData;
          const record = JSON.parse(contents);
          const source = record?.source;
          const city = kind === 'forecast' ? record?.city : '';
          const hour = `${day}T${file.slice(0, 2)}`;
          validateRecord(record, kind, source, city, hour);
          if (Buffer.from(source).toString('hex') !== sourceHex ||
              (kind === 'forecast' && Buffer.from(city).toString('hex') !== cityHex)) {
            throw new Error(`Invalid legacy archive path: ${fullPath}`);
          }
          records.push({ kind, source, city, hour, record, fullPath, parts: next, contents, stat });
        }
      }
    }

    let entries;
    try {
      await assertDirectories([]);
      entries = await readdir(root, { withFileTypes: true });
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      entries = [];
    }
    for (const entry of entries) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(entry.name)) continue;
      if (!entry.isDirectory()) throw new Error(`Invalid legacy archive directory: ${entry.name}`);
      const dayPath = path.join(root, entry.name);
      await assertDirectories([entry.name]);
      const categoryEntries = await readdir(dayPath, { withFileTypes: true });
      for (const category of ['forecasts', 'observations']) {
        const categoryPath = path.join(dayPath, category);
        const match = categoryEntries.find((item) => item.name === category);
        if (!match) continue;
        if (!match.isDirectory()) throw new Error(`Invalid legacy archive directory: ${categoryPath}`);
        await walk(categoryPath, [entry.name, category]);
      }
    }
    return records;
  }

  async function importLegacy() {
    const cutoff = Date.parse(archiveTime()) - RETENTION_MS;
    const records = await scanLegacy();
    return withDatabase((db) => transaction(db, () => {
      const insert = db.prepare(`INSERT OR IGNORE INTO snapshots (kind, source, city, hour, saved_at, record)
        VALUES (?, ?, ?, ?, ?, ?)`);
      const select = db.prepare(`SELECT saved_at, record FROM snapshots
        WHERE kind = ? AND source = ? AND city = ? AND hour = ?`);
      const selectRevision = db.prepare(`SELECT record FROM snapshot_revisions
        WHERE kind = ? AND source = ? AND city = ? AND hour = ? AND saved_at = ?`);
      const insertRevision = db.prepare(`INSERT INTO snapshot_revisions
        (kind, source, city, hour, saved_at, record) VALUES (?, ?, ?, ?, ?, ?)`);
      const update = db.prepare(`UPDATE snapshots SET saved_at = ?, record = ?
        WHERE kind = ? AND source = ? AND city = ? AND hour = ?`);
      const deleteRevision = db.prepare(`DELETE FROM snapshot_revisions
        WHERE kind = ? AND source = ? AND city = ? AND hour = ? AND saved_at = ?`);
      let imported = 0;
      let existing = 0;
      let skippedExpired = 0;
      function ensureSame(contents, item) {
        const record = JSON.parse(contents);
        validateRecord(record, item.kind, item.source, item.city, item.hour);
        if (!isDeepStrictEqual(retainRecentSamples(record, cutoff), retainRecentSamples(item.record, cutoff))) {
          throw new Error(`Conflicting legacy snapshot with identical savedAt: ${item.fullPath}`);
        }
      }
      function retainRevision(item, savedAt, contents) {
        const args = [item.kind, item.source, item.city, item.hour, savedAt];
        const previous = selectRevision.get(...args);
        if (previous) {
          const record = JSON.parse(previous.record);
          const candidate = JSON.parse(contents);
          validateRecord(record, item.kind, item.source, item.city, item.hour);
          if (!isDeepStrictEqual(retainRecentSamples(record, cutoff), candidate)) {
            throw new Error(`Conflicting snapshot revision with identical savedAt: ${item.fullPath}`);
          }
          return false;
        }
        insertRevision.run(...args, contents);
        return true;
      }
      for (const item of records) {
        const savedAt = Date.parse(item.record.savedAt);
        if (savedAt < cutoff) {
          skippedExpired++;
          continue;
        }
        const contents = JSON.stringify(retainRecentSamples(item.record, cutoff));
        const result = insert.run(item.kind, item.source, item.city, item.hour,
          savedAt, contents);
        if (Number(result.changes)) {
          imported++;
        } else {
          const row = select.get(item.kind, item.source, item.city, item.hour);
          if (!row) throw new Error(`Missing forecast history snapshot: ${item.fullPath}`);
          const canonical = JSON.parse(row.record);
          validateRecord(canonical, item.kind, item.source, item.city, item.hour);
          if (Date.parse(canonical.savedAt) !== Number(row.saved_at)) {
            throw new Error(`Invalid forecast history snapshot timestamp: ${item.fullPath}`);
          }
          if (savedAt === Number(row.saved_at)) {
            ensureSame(row.record, item);
            existing++;
          } else if (savedAt > Number(row.saved_at)) {
            if (retainRevision(item, savedAt, contents)) imported++;
            else existing++;
          } else {
            const previous = selectRevision.get(item.kind, item.source, item.city, item.hour, savedAt);
            if (previous) ensureSame(previous.record, item);
            retainRevision(item, Number(row.saved_at), row.record);
            update.run(savedAt, contents, item.kind, item.source, item.city, item.hour);
            if (previous) {
              deleteRevision.run(item.kind, item.source, item.city, item.hour, savedAt);
              existing++;
            } else {
              imported++;
            }
          }
        }
      }
      return { imported, existing, skippedExpired };
    }));
  }

  async function cleanup({ retentionDays = 30 } = {}) {
    if (retentionDays !== 30) throw new RangeError('Forecast history retention is fixed at 30 days');
    const cutoff = Date.parse(archiveTime()) - retentionDays * 24 * 60 * 60 * 1000;
    const records = await scanLegacy();
    const legacyWithExpiredPoints = records.filter((item) =>
      Date.parse(item.record.savedAt) >= cutoff && retainRecentSamples(item.record, cutoff) !== item.record);
    if (legacyWithExpiredPoints.length) {
      await withDatabase((db) => {
        const find = db.prepare(`SELECT record FROM snapshots
          WHERE kind = ? AND source = ? AND city = ? AND hour = ? AND saved_at = ?
          UNION ALL SELECT record FROM snapshot_revisions
          WHERE kind = ? AND source = ? AND city = ? AND hour = ? AND saved_at = ?`);
        for (const item of legacyWithExpiredPoints) {
          const args = [item.kind, item.source, item.city, item.hour, Date.parse(item.record.savedAt)];
          const matches = find.all(...args, ...args);
          const retained = retainRecentSamples(item.record, cutoff);
          if (!matches.some((row) => isDeepStrictEqual(retainRecentSamples(JSON.parse(row.record), cutoff), retained))) {
            throw new Error(`Legacy snapshot must be imported before removing expired weather values: ${item.fullPath}`);
          }
        }
      });
    }

    async function removeLegacy(item) {
      try {
        const current = await readLegacyFile(item.fullPath, item.parts);
        if (!sameFile(item.stat, current.stat) || item.contents !== current.contents) {
          throw new Error(`Legacy snapshot changed: ${item.fullPath}`);
        }
        await assertDirectories(item.parts.slice(0, -1));
        const final = await lstat(item.fullPath);
        if (!final.isFile() || final.isSymbolicLink() || !sameFile(current.stat, final)) {
          throw new Error(`Legacy snapshot changed: ${item.fullPath}`);
        }
        await unlink(item.fullPath);
        return true;
      } catch (cause) {
        if (cause.code === 'ENOENT') return false;
        throw new Error(`Legacy cleanup failed for ${item.fullPath}`, { cause });
      }
    }

    let legacyFiles = 0;
    for (const item of legacyWithExpiredPoints) {
      if (await removeLegacy(item)) legacyFiles++;
    }
    const counts = await withDatabase((db) => {
      db.exec('PRAGMA secure_delete = ON');
      return transaction(db, () => {
        const revisions = Number(db.prepare('DELETE FROM snapshot_revisions WHERE saved_at < ?').run(cutoff).changes);
        const remove = db.prepare('DELETE FROM snapshots WHERE kind = ? AND saved_at < ?');
        const forecasts = Number(remove.run('forecast', cutoff).changes);
        const observations = Number(remove.run('observations', cutoff).changes);
        const promote = db.prepare(`
          SELECT r.kind, r.source, r.city, r.hour, r.saved_at, r.record FROM snapshot_revisions r
          WHERE NOT EXISTS (
            SELECT 1 FROM snapshots s WHERE s.kind = r.kind AND s.source = r.source
              AND s.city = r.city AND s.hour = r.hour
          ) AND NOT EXISTS (
            SELECT 1 FROM snapshot_revisions earlier WHERE earlier.kind = r.kind AND earlier.source = r.source
              AND earlier.city = r.city AND earlier.hour = r.hour AND earlier.saved_at < r.saved_at
          )`).all();
        const insert = db.prepare(`INSERT INTO snapshots (kind, source, city, hour, saved_at, record)
          VALUES (?, ?, ?, ?, ?, ?)`);
        const removeRevision = db.prepare(`DELETE FROM snapshot_revisions
          WHERE kind = ? AND source = ? AND city = ? AND hour = ? AND saved_at = ?`);
        for (const row of promote) {
          insert.run(row.kind, row.source, row.city, row.hour, row.saved_at, row.record);
          removeRevision.run(row.kind, row.source, row.city, row.hour, row.saved_at);
        }
        for (const table of ['snapshots', 'snapshot_revisions']) {
          const rows = db.prepare(`SELECT kind, source, city, hour, saved_at, record FROM ${table}
            WHERE (kind = 'forecast' AND json_type(record, '$.points') = 'array'
              AND EXISTS (SELECT 1 FROM json_each(record, '$.points')
                WHERE CASE WHEN json_valid(value) THEN julianday(json_extract(value, '$.time')) <= julianday(?) END))
            OR (kind = 'observations' AND source GLOB 'dmi-climate-*'
              AND json_type(record, '$.observations.points') = 'array'
              AND EXISTS (SELECT 1 FROM json_each(record, '$.observations.points')
                WHERE CASE WHEN json_valid(value) THEN julianday(json_extract(value, '$.from')) <= julianday(?) END))
            OR (kind = 'observations' AND (source = 'dmi-odum-06072' OR source GLOB 'dmi-station-[0-9][0-9][0-9][0-9][0-9]')
              AND json_type(record, '$.observations') = 'object'
              AND EXISTS (SELECT 1 FROM json_each(record, '$.observations')
                WHERE CASE WHEN json_valid(value) THEN julianday(json_extract(value, '$.observed')) <= julianday(?) END))
          `).all(...Array(3).fill(new Date(cutoff).toISOString()));
          const update = db.prepare(`UPDATE ${table} SET record = ?
            WHERE kind = ? AND source = ? AND city = ? AND hour = ? AND saved_at = ?`);
          for (const row of rows) {
            const record = JSON.parse(row.record);
            validateRecord(record, row.kind, row.source, row.city, row.hour);
            const retained = retainRecentSamples(record, cutoff);
            if (retained !== record) {
              update.run(JSON.stringify(retained), row.kind, row.source, row.city, row.hour, row.saved_at);
            }
          }
        }
        return { forecasts, observations, revisions };
      });
    });
    for (const item of records) {
      if (Date.parse(item.record.savedAt) >= cutoff) continue;
      if (await removeLegacy(item)) legacyFiles++;
    }
    return { ...counts, legacyFiles };
  }

  async function listObservations({ city, source } = {}) {
    if (city !== undefined && city !== null) identifier(city, 'city');
    if (source !== undefined) identifier(source, 'source');
    return withDatabase((db) => {
      let sql = "SELECT source, city, hour, record FROM snapshots WHERE kind = 'observations'";
      const args = [];
      if (city !== undefined) { sql += ' AND city = ?'; args.push(city ?? ''); }
      if (source !== undefined) { sql += ' AND source = ?'; args.push(source); }
      sql += ' ORDER BY saved_at, source, city, hour';
      return db.prepare(sql).all(...args).map((row) => {
        const record = JSON.parse(row.record);
        validateRecord(record, 'observations', row.source, row.city, row.hour);
        return record;
      });
    });
  }

  // Opting in permits the current hour, never future hours; snapshots still
  // must have been saved strictly before each target.
  async function listForecasts({ city, targets, sources, includeCurrentHour = false }) {
    identifier(city, 'city');
    if (!Array.isArray(sources) || !sources.length) throw new TypeError('Invalid sources');
    for (const source of sources) identifier(source, 'source');
    const current = now();
    if (!Number.isFinite(current) || typeof includeCurrentHour !== 'boolean' ||
        !Array.isArray(targets) || targets.length > LONG_GRAPH_HISTORY_HOURS + 1 ||
        targets.some((target) => !Number.isSafeInteger(target) || target % 3_600_000 !== 0 ||
          (includeCurrentHour
            ? target > Math.floor(current / 3_600_000) * 3_600_000
            : target + 3_600_000 > current))) {
      throw new TypeError('Invalid forecast query time');
    }
    const cutoff = current - RETENTION_MS;
    if (!targets.length || targets.every((target) => target <= cutoff)) return [];
    return withDatabase((db) => {
      const select = (table) => `SELECT source, city, hour, saved_at, record FROM ${table}
        WHERE kind = 'forecast' AND city = ? AND source = ? AND saved_at >= ? AND saved_at < ?`;
      const query = db.prepare(`${select('snapshots')} UNION ALL ${select('snapshot_revisions')}
        ORDER BY saved_at DESC`);
      const results = [];
      const recentTargets = [...new Set(targets)].filter((target) => target > cutoff);
      for (const source of new Set(sources)) {
        const pending = new Set(recentTargets);
        const args = [city, source, cutoff, Math.max(...recentTargets)];
        for (const row of query.iterate(...args, ...args)) {
          const record = JSON.parse(row.record);
          validateRecord(record, 'forecast', row.source, row.city, row.hour);
          const saved = Date.parse(record.savedAt);
          if (saved !== Number(row.saved_at)) {
            throw new Error('Invalid forecast history snapshot timestamp');
          }
          if (['sourceRetrievedAt', 'sourceIssuedAt'].some((key) => {
            if (record[key] == null) return false;
            const time = forecastTimestamp(record[key]);
            return !Number.isFinite(time) || time > saved;
          }) || !Array.isArray(record.points)) continue;
          const matches = new Map();
          for (const point of record.points) {
            const target = forecastTimestamp(point?.time);
            if (pending.has(target) && saved < target) {
              matches.set(target, matches.has(target) ? null : point);
            }
          }
          for (const [target, point] of matches) {
            if (point === null) continue;
            results.push({
              source: record.source, savedAt: record.savedAt,
              sourceRetrievedAt: record.sourceRetrievedAt ?? null,
              sourceIssuedAt: record.sourceIssuedAt ?? null,
              points: [point]
            });
            pending.delete(target);
          }
          if (!pending.size) break;
        }
      }
      return results;
    });
  }

  return {
    saveForecast: (input) => save('forecast', input),
    saveObservations: (input) => save('observations', input),
    cleanup,
    importLegacy,
    listObservations,
    listForecasts
  };
}

const defaultHistory = createForecastHistory();
let initialization;
function initializeDefaultHistory() {
  if (!initialization) {
    initialization = (async () => {
      await defaultHistory.importLegacy();
      return defaultHistory.cleanup();
    })().catch((error) => {
      initialization = undefined;
      throw error;
    });
  }
  return initialization;
}

export const forecastHistory = {
  ...defaultHistory,
  async saveForecast(input) {
    await initializeDefaultHistory();
    return defaultHistory.saveForecast(input);
  },
  async saveObservations(input) {
    await initializeDefaultHistory();
    return defaultHistory.saveObservations(input);
  },
  async cleanup() {
    if (!initialization) return initializeDefaultHistory();
    await initializeDefaultHistory();
    return defaultHistory.cleanup();
  }
};
