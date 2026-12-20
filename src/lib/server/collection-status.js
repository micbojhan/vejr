import { access, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function createCollectionStatus(directory = path.resolve('.env.weather-collector-cache')) {
  const file = path.join(directory, 'status.sqlite');

  async function record(key, succeeded, time = Date.now()) {
    if (!/^[a-z0-9-]+$/.test(key) || typeof succeeded !== 'boolean' || !Number.isSafeInteger(time)) {
      throw new TypeError('Invalid collection status');
    }
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const db = new DatabaseSync(file);
    try {
      db.exec(`PRAGMA busy_timeout = 10000;
        CREATE TABLE IF NOT EXISTS collection_status (
          key TEXT PRIMARY KEY, last_attempt INTEGER NOT NULL,
          last_success INTEGER, last_error INTEGER, last_succeeded INTEGER NOT NULL
        )`);
      db.prepare(`INSERT INTO collection_status (key, last_attempt, last_success, last_error, last_succeeded)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET last_attempt = excluded.last_attempt,
          last_success = COALESCE(excluded.last_success, last_success),
          last_error = COALESCE(excluded.last_error, last_error),
          last_succeeded = excluded.last_succeeded`)
        .run(key, time, succeeded ? time : null, succeeded ? null : time, succeeded ? 1 : 0);
    } finally { db.close(); }
  }

  async function list() {
    try { await access(file); }
    catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      db.exec('PRAGMA busy_timeout = 10000');
      return db.prepare('SELECT key, last_attempt AS lastAttempt, last_success AS lastSuccess, last_error AS lastError, last_succeeded AS lastSucceeded FROM collection_status ORDER BY key').all();
    } finally { db.close(); }
  }

  return { record, list };
}

export const collectionStatus = createCollectionStatus();
