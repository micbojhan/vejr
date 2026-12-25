import { mkdir, open, readFile, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { collectArchiveTimestamps, isWeatherArchiveOnly } from './raw-weather-fetch.js';

const interval = 600_000;
const retention = 30 * 24 * 60 * 60_000;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function validateRecord(record) {
  if (record?.version === 1 && record.inProgress === true) {
    throw new Error('DMI cache has an interrupted attempt with unknown deadlines; administrator review is required');
  }
  if (!record || record.version !== 1 || !Number.isFinite(record.completedAt) ||
      (record.notBefore !== undefined && !Number.isFinite(record.notBefore)) ||
      (record.cacheInterval !== undefined && (!Number.isFinite(record.cacheInterval) || record.cacheInterval < 0)) ||
      (record.throttleCount !== undefined && (!Number.isSafeInteger(record.throttleCount) || record.throttleCount < 1)) ||
      !record.result || typeof record.result !== 'object' ||
      !('data' in record.result || typeof record.result.error === 'string') ||
      (record.result.throttled !== undefined && typeof record.result.throttled !== 'boolean') ||
      (record.result.httpStatus !== undefined && ![429, 503].includes(record.result.httpStatus)) ||
      (record.result.throttled === true && typeof record.result.error !== 'string')) {
    throw new Error('DMI cache is invalid; refusing an upstream request');
  }
}

function retryAt(record) {
  return Math.max(record.completedAt + (record.cacheInterval ?? interval), record.notBefore ?? 0);
}

function safeRequestUrl(value) {
  if (value === undefined) return null;
  let url;
  try { url = new URL(value); }
  catch { throw new TypeError('Invalid DMI cache request URL'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.href.length > 8192) {
    throw new TypeError('Invalid DMI cache request URL');
  }
  for (const key of [...url.searchParams.keys()]) {
    if (/^(?:api[_-]?key|key|token|authorization|signature|sig|secret|password|passwd|credential)$/i.test(key)) {
      url.searchParams.set(key, '[REDACTED]');
    }
  }
  url.hash = '';
  return url.href;
}

export function createDmiSiteCache({ directory = path.resolve('.env.dmi-site-cache'), now = Date.now } = {}) {
  const pending = new Map();

  async function run(key, load, retryOptions) {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const databasePath = path.join(directory, 'cache.sqlite');
    const legacyFile = path.join(directory, `${key}.json`);
    const legacyLock = path.join(directory, `${key}.lock`);
    const lockPath = path.join(directory, `${key}.lock.sqlite`);
    const lockFile = await open(lockPath, 'a', 0o600);
    await lockFile.close();
    const lock = new DatabaseSync(lockPath);
    let acquired = false;
    try {
      for (let i = 0; i < 300; i++) {
        try {
          lock.exec('BEGIN IMMEDIATE');
          acquired = true;
          break;
        } catch (error) {
          if (error.code !== 'ERR_SQLITE_ERROR' || (error.errcode & 255) !== 5) throw error;
          await pause(100);
        }
      }
      if (!acquired) throw new Error('DMI cache lock unavailable after 30 seconds');
    } catch (error) {
      lock.close();
      throw error;
    }

    let db;
    try {
      try {
        await stat(legacyLock);
        throw new Error('DMI cache has a legacy lock; stop older processes and investigate it before removing it');
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }

      const file = await open(databasePath, 'a', 0o600);
      await file.close();
      db = new DatabaseSync(databasePath);
      db.exec(`PRAGMA busy_timeout = 10000;
        CREATE TABLE IF NOT EXISTS cache_entries (
          cache_key TEXT PRIMARY KEY,
          updated_at INTEGER NOT NULL,
          request_url TEXT,
          record_json TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS cache_request_urls (
          cache_key TEXT NOT NULL,
          request_url TEXT NOT NULL,
          requested_at INTEGER NOT NULL,
          PRIMARY KEY (cache_key, request_url)
        )`);

      async function write(record, requestUrl) {
        db.exec('BEGIN IMMEDIATE');
        try {
          db.prepare(`INSERT INTO cache_entries (cache_key, updated_at, request_url, record_json)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(cache_key) DO UPDATE SET updated_at = excluded.updated_at,
              request_url = COALESCE(excluded.request_url, cache_entries.request_url),
              record_json = excluded.record_json`).run(
            key, Number.isFinite(record.completedAt) ? record.completedAt : now(),
            requestUrl ?? null, JSON.stringify(record)
          );
          const currentTime = now();
          const candidates = db.prepare(`SELECT cache_key, record_json FROM cache_entries
            WHERE updated_at < ? AND cache_key != ?`).all(currentTime - retention, key);
          const remove = db.prepare('DELETE FROM cache_entries WHERE cache_key = ?');
          for (const candidate of candidates) {
            let previous;
            try {
              previous = JSON.parse(candidate.record_json);
              validateRecord(previous);
            } catch {
              continue;
            }
            if (retryAt(previous) <= currentTime) remove.run(candidate.cache_key);
          }
          db.prepare('DELETE FROM cache_request_urls WHERE requested_at < ?').run(now() - retention);
          db.exec('COMMIT');
        } catch (error) {
          try { db.exec('ROLLBACK'); } catch { /* Preserve the original failure. */ }
          throw error;
        }
      }

      let entry = db.prepare('SELECT request_url, record_json FROM cache_entries WHERE cache_key = ?').get(key);
      let legacyRecord;
      try {
        legacyRecord = JSON.parse(await readFile(legacyFile, 'utf8'));
      } catch (error) {
        if (error.code !== 'ENOENT') throw new Error('DMI cache is unreadable; refusing an upstream request', { cause: error });
      }
      if (legacyRecord !== undefined) {
        validateRecord(legacyRecord);
        if (entry) {
          let storedRecord;
          try {
            storedRecord = JSON.parse(entry.record_json);
          } catch (error) {
            throw new Error('DMI cache is unreadable; refusing an upstream request', { cause: error });
          }
          if (!isDeepStrictEqual(storedRecord, legacyRecord)) {
            throw new Error('DMI cache has conflicting legacy and SQLite records; administrator review is required');
          }
        } else {
          await write(legacyRecord, null);
          entry = db.prepare('SELECT request_url, record_json FROM cache_entries WHERE cache_key = ?').get(key);
          if (!entry || !isDeepStrictEqual(JSON.parse(entry.record_json), legacyRecord)) {
            throw new Error('DMI cache import could not be verified; refusing an upstream request');
          }
        }
        await rm(legacyFile);
      }

      let record;
      try {
        if (entry) record = JSON.parse(entry.record_json);
      } catch (error) {
        throw new Error('DMI cache is unreadable; refusing an upstream request', { cause: error });
      }
      if (record !== undefined) {
        validateRecord(record);
        const deadline = retryAt(record);
        if (now() < deadline) {
          return retryOptions ? { ...record.result, retryAt: deadline, throttleCount: record.throttleCount ?? 0 } : record.result;
        }
      }

      const previousThrottleCount = record?.result?.throttled ? record.throttleCount ?? 1 : 0;
      await write({ version: 1, inProgress: true }, entry?.request_url ?? null);
      let result;
      let minimumDelay = 0;
      let expiresAt = 0;
      let requestUrl = entry?.request_url ?? null;
      const policy = {
        previousThrottleCount,
        setMinimumDelay(value) {
          if (Number.isFinite(value) && value >= 0) minimumDelay = Math.max(minimumDelay, value);
        },
        setExpiresAt(value) {
          if (Number.isFinite(value)) expiresAt = Math.max(expiresAt, value);
        },
        setRequestUrl(value) {
          requestUrl = safeRequestUrl(value);
          if (requestUrl) {
            db.prepare(`INSERT OR IGNORE INTO cache_request_urls (cache_key, request_url, requested_at)
              VALUES (?, ?, ?)`).run(key, requestUrl, now());
          }
        }
      };
      try {
        result = { data: await load(policy), retrievedAt: new Date(now()).toISOString() };
      } catch (error) {
        result = {
          error: error instanceof Error ? error.message : 'DMI upstream request failed',
          ...(error?.throttled === true ? { throttled: true } : {}),
          ...(error?.throttled === true && [429, 503].includes(error.httpStatus) ? { httpStatus: error.httpStatus } : {})
        };
      }
      const completedAt = now();
      record = { version: 1, completedAt, result };
      if (retryOptions && result.throttled) {
        record.cacheInterval = retryOptions.throttleInterval;
        record.throttleCount = Math.min(previousThrottleCount + 1, Number.MAX_SAFE_INTEGER);
      }
      if (minimumDelay || expiresAt) {
        record.notBefore = Math.min(Number.MAX_SAFE_INTEGER, Math.max(completedAt + minimumDelay, expiresAt));
      }
      await write(record, requestUrl);
      if (retryOptions) {
        return { ...result, retryAt: retryAt(record), throttleCount: record.throttleCount ?? 0 };
      }
      return result;
    } finally {
      try {
        db?.close();
      } finally {
        try {
          lock.exec('ROLLBACK');
        } finally {
          lock.close();
        }
      }
    }
  }

  return function cached(key, load, retryOptions) {
    if (!/^[a-z0-9-]+$/.test(key)) return Promise.reject(new Error('Invalid DMI cache key'));
    if (retryOptions && (!Number.isFinite(retryOptions.throttleInterval) || retryOptions.throttleInterval < 0)) {
      return Promise.reject(new TypeError('Invalid DMI cache retry interval'));
    }
    if (isWeatherArchiveOnly()) {
      return collectArchiveTimestamps(() => load({ setMinimumDelay() {}, setExpiresAt() {}, setRequestUrl() {} }))
        .then(({ data, fetchedAt }) => ({ data, retrievedAt: fetchedAt }))
        .catch((error) => ({ error: error instanceof Error ? error.message : 'DMI archive unavailable' }));
    }
    if (pending.has(key)) return pending.get(key);
    const promise = run(key, load, retryOptions).finally(() => pending.delete(key));
    pending.set(key, promise);
    return promise;
  };
}
