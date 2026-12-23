import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const hour = 60 * 60 * 1000;
const day = 24 * hour;
const maxDate = 8.64e15;

function retryAfterTime(value, now) {
  if (value === null) return now;
  const text = value.trim();
  if (/^\d+$/.test(text)) {
    const seconds = Number(text);
    const result = now + seconds * 1000;
    return Number.isSafeInteger(seconds) && Number.isSafeInteger(result) && result <= maxDate ? result : null;
  }
  const result = Date.parse(text);
  return Number.isFinite(result) && new Date(result).toUTCString() === text ? result : null;
}

export function createOpenMeteoCache(directory = path.resolve('.env.open-meteo-cache')) {
  function withDatabase(callback) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const db = new DatabaseSync(path.join(directory, 'cache.sqlite'));
    try {
      db.exec(`PRAGMA busy_timeout = 10000;
        CREATE TABLE IF NOT EXISTS forecasts (
          request_url TEXT PRIMARY KEY, cached_at INTEGER NOT NULL, forecast TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS rate_limit (
          id INTEGER PRIMARY KEY CHECK (id = 1), last_limited_at INTEGER NOT NULL,
          failures INTEGER NOT NULL, retry_at INTEGER
        )`);
      return callback(db);
    } finally {
      db.close();
    }
  }

  return {
    assertAvailable(now) {
      withDatabase((db) => {
        const row = db.prepare('SELECT last_limited_at, failures, retry_at FROM rate_limit WHERE id = 1').get();
        if (!row) return;
        if (!Number.isSafeInteger(row.last_limited_at) || !Number.isSafeInteger(row.failures) ||
            row.failures < 1 || row.failures > 6 || now < row.last_limited_at ||
            (row.retry_at !== null && (!Number.isSafeInteger(row.retry_at) ||
              row.retry_at < row.last_limited_at || row.retry_at > maxDate))) {
          throw new Error('Open-Meteo rate-limit state is invalid; administrator review is required');
        }
        if (row.retry_at === null) {
          throw new Error('Open-Meteo Retry-After is invalid; administrator review is required');
        }
        if (now < row.retry_at) {
          throw new Error(`Open-Meteo rate-limit cooldown is active until ${new Date(row.retry_at).toISOString()}`);
        }
      });
    },
    recordRateLimit(now, retryAfter) {
      withDatabase((db) => {
        db.exec('BEGIN IMMEDIATE');
        try {
          const previous = db.prepare('SELECT last_limited_at, failures, retry_at FROM rate_limit WHERE id = 1').get();
          if (previous && (!Number.isSafeInteger(previous.last_limited_at) ||
              !Number.isSafeInteger(previous.failures) || previous.failures < 1 || previous.failures > 6 ||
              now < previous.last_limited_at ||
              (previous.retry_at !== null && (!Number.isSafeInteger(previous.retry_at) ||
                previous.retry_at < previous.last_limited_at || previous.retry_at > maxDate)))) {
            throw new Error('Open-Meteo rate-limit state is invalid; administrator review is required');
          }
          const previousActive = previous && (previous.retry_at === null || now < previous.retry_at);
          const failures = previousActive ? previous.failures
            : previous && now - previous.last_limited_at < day ? Math.min(previous.failures + 1, 6) : 1;
          const providerRetry = retryAfterTime(retryAfter, now);
          const retryAt = providerRetry === null || previous?.retry_at === null
            ? null : Math.max(now + Math.min(day, hour * 2 ** (failures - 1)), providerRetry, previous?.retry_at ?? 0);
          if (retryAt !== null && (!Number.isSafeInteger(retryAt) || retryAt > maxDate)) {
            throw new Error('Open-Meteo cooldown timestamp is invalid');
          }
          db.prepare(`INSERT INTO rate_limit (id, last_limited_at, failures, retry_at)
            VALUES (1, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET last_limited_at = excluded.last_limited_at,
              failures = excluded.failures, retry_at = excluded.retry_at`)
            .run(now, failures, retryAt);
          db.exec('COMMIT');
        } catch (error) {
          db.exec('ROLLBACK');
          throw error;
        }
      });
    },
    get(url, now, duration) {
      return withDatabase((db) => {
        const row = db.prepare('SELECT cached_at, forecast FROM forecasts WHERE request_url = ?').get(url);
        if (!row) return undefined;
        if (!Number.isSafeInteger(row.cached_at)) throw new Error('Open-Meteo cache timestamp is invalid');
        if (row.cached_at > now || now - row.cached_at >= duration) return undefined;
        const forecast = JSON.parse(row.forecast);
        if (!forecast || !Array.isArray(forecast.points)) throw new Error('Open-Meteo cache is invalid');
        return { forecast, cachedAt: row.cached_at };
      });
    },
    set(url, now, forecast) {
      withDatabase((db) => {
        db.prepare(`INSERT INTO forecasts (request_url, cached_at, forecast) VALUES (?, ?, ?)
          ON CONFLICT(request_url) DO UPDATE SET cached_at = excluded.cached_at, forecast = excluded.forecast`)
          .run(url, now, JSON.stringify(forecast));
        db.prepare('DELETE FROM forecasts WHERE cached_at < ?').run(now - 30 * 24 * 60 * 60 * 1000);
      });
    }
  };
}

export const openMeteoCache = createOpenMeteoCache();
