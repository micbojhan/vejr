import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function createOpenMeteoCache(directory = path.resolve('.env.open-meteo-cache')) {
  function withDatabase(callback) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const db = new DatabaseSync(path.join(directory, 'cache.sqlite'));
    try {
      db.exec(`PRAGMA busy_timeout = 10000;
        CREATE TABLE IF NOT EXISTS forecasts (
          request_url TEXT PRIMARY KEY, cached_at INTEGER NOT NULL, forecast TEXT NOT NULL
        )`);
      return callback(db);
    } finally {
      db.close();
    }
  }

  return {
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
