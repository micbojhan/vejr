import { createHash } from 'node:crypto';
import { mkdir, open, readFile, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const pause = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
const maxDate = 8.64e15;
const interruptedCooldown = 30 * 60 * 1000;

function httpDate(value, currentTime) {
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const longWeekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  let match = /^(Sun|Mon|Tue|Wed|Thu|Fri|Sat), (\d{2}) ([A-Z][a-z]{2}) (\d{4}) (\d{2}):(\d{2}):(\d{2}) GMT$/.exec(value);
  let weekday, day, month, year, hour, minute, second;
  if (match) {
    [, weekday, day, month, year, hour, minute, second] = match;
  } else {
    match = /^(Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday), (\d{2})-([A-Z][a-z]{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2}) GMT$/.exec(value);
    if (match) {
      [, weekday, day, month, year, hour, minute, second] = match;
      weekday = weekdays[longWeekdays.indexOf(weekday)];
      const current = new Date(currentTime);
      year = Math.floor(current.getUTCFullYear() / 100) * 100 + Number(year);
      const threshold = new Date(currentTime);
      threshold.setUTCFullYear(threshold.getUTCFullYear() + 50);
      if (Date.UTC(year, months.indexOf(month), Number(day), Number(hour), Number(minute), Number(second)) > threshold.getTime()) year -= 100;
    } else {
      match = /^(Sun|Mon|Tue|Wed|Thu|Fri|Sat) ([A-Z][a-z]{2}) ( \d|\d{2}) (\d{2}):(\d{2}):(\d{2}) (\d{4})$/.exec(value);
      if (!match) return null;
      [, weekday, month, day, hour, minute, second, year] = match;
    }
  }
  const monthIndex = months.indexOf(month);
  if (monthIndex < 0 || !Number.isFinite(Number(year))) return null;
  const date = new Date(0);
  date.setUTCFullYear(Number(year), monthIndex, Number(day));
  date.setUTCHours(Number(hour), Number(minute), Number(second), 0);
  if (date.getUTCFullYear() !== Number(year) || date.getUTCMonth() !== monthIndex ||
      date.getUTCDate() !== Number(day) || date.getUTCHours() !== Number(hour) ||
      date.getUTCMinutes() !== Number(minute) || date.getUTCSeconds() !== Number(second) ||
      weekdays[date.getUTCDay()] !== weekday) return null;
  return date.getTime();
}

function retryAfterAt(value, currentTime) {
  const retryAfter = value?.trim();
  if (!retryAfter) return null;
  if (/^\d+$/.test(retryAfter)) {
    const seconds = Number(retryAfter);
    if (!Number.isSafeInteger(seconds)) return maxDate;
    return Math.min(maxDate, currentTime + seconds * 1000);
  }
  return httpDate(retryAfter, currentTime);
}

function previousResponse(record) {
  let previous = record.previous;
  if (previous === undefined && record.hasPrevious !== undefined) {
    if (typeof record.hasPrevious !== 'boolean') {
      throw new Error('MET cache is invalid; refusing an upstream request');
    }
    if (record.hasPrevious) {
      previous = { payload: record.previousPayload, lastModified: record.previousLastModified };
    }
  }
  if (previous === undefined) return undefined;
  if (!previous || typeof previous !== 'object' ||
      !Object.hasOwn(previous, 'payload') || previous.payload === undefined ||
      !(previous.lastModified === null || typeof previous.lastModified === 'string')) {
    throw new Error('MET cache is invalid; refusing an upstream request');
  }
  return previous;
}

export function createMetCacheStore({
  directory = path.resolve('.env.met-cache'),
  now = Date.now,
  failureCooldown = 30 * 60 * 1000
} = {}) {
  const pending = new Map();
  if (!Number.isFinite(failureCooldown) || failureCooldown < 0) {
    throw new RangeError('MET cache failure cooldown must be a non-negative duration');
  }

  async function run(url, load, imageCutoff) {
    const key = createHash('sha256').update(url).digest('hex');
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const file = path.join(directory, `${key}.json`);
    const legacyLock = path.join(directory, `${key}.lock`);
    try {
      await stat(legacyLock);
      throw new Error('MET cache has a legacy lock; stop older processes and investigate it before removing it');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }

    const lock = new DatabaseSync(path.join(directory, `${key}.lock.sqlite`));
    let acquired = false;
    try {
      for (let attempt = 0; attempt < 300; attempt++) {
        try {
          lock.exec('BEGIN IMMEDIATE');
          acquired = true;
          break;
        } catch (error) {
          if (error.code !== 'ERR_SQLITE_ERROR' || (error.errcode & 255) !== 5) throw error;
          await pause(100);
        }
      }
      if (!acquired) throw new Error('MET cache lock unavailable after 30 seconds');
    } catch (error) {
      lock.close();
      throw error;
    }

    let db;
    try {
      const databasePath = path.join(directory, 'met-cache.sqlite');
      const handle = await open(databasePath, 'a', 0o600);
      await handle.close();
      db = new DatabaseSync(databasePath);
      db.exec(`
        PRAGMA busy_timeout = 10000;
        CREATE TABLE IF NOT EXISTS met_cache (
          cache_key TEXT PRIMARY KEY,
          record TEXT NOT NULL
        );
      `);
      function write(record) {
        db.prepare(`INSERT INTO met_cache (cache_key, record) VALUES (?, ?)
          ON CONFLICT(cache_key) DO UPDATE SET record = excluded.record`)
          .run(key, JSON.stringify(record));
      }

      let previous;
      let importedLegacyFile = false;
      try {
        const row = db.prepare('SELECT record FROM met_cache WHERE cache_key = ?').get(key);
        if (row) {
          previous = JSON.parse(row.record);
        } else {
          const legacy = await readFile(file, 'utf8');
          previous = JSON.parse(legacy);
          write(previous);
          importedLegacyFile = true;
        }
      } catch (error) {
        if (error.code !== 'ENOENT') {
          throw new Error('MET cache is unreadable; refusing an upstream request', { cause: error });
        }
      }
      if (importedLegacyFile) await rm(file);

      if (imageCutoff !== undefined) {
        if (previous === undefined) return false;
        if (!previous || previous.version !== 1 || previous.url !== url) {
          throw new Error('MET cache is invalid; refusing image cleanup');
        }
        if (![undefined, 'success', 'blocked', 'in-progress', 'cooldown'].includes(previous.state)) {
          throw new Error('MET cache is invalid; refusing image cleanup');
        }
        const image = previous.state === undefined || previous.state === 'success'
          ? previous : previous.previous;
        if (!image) {
          if (previous.hasPrevious === true) throw new Error('MET radar image age is unknown; administrator review is required');
          return false;
        }
        const retrievedAt = Date.parse(image.retrievedAt);
        if (!Number.isFinite(retrievedAt)) throw new Error('MET radar image age is unknown; administrator review is required');
        if (retrievedAt > imageCutoff) return false;
        if (previous.state === undefined || previous.state === 'success') {
          if (!Number.isFinite(previous.expiresAt)) throw new Error('MET cache is invalid; refusing image cleanup');
          write({ version: 1, url, state: 'cooldown', retryAt: previous.expiresAt, deadlinesKnown: true });
        } else {
          const { previous: discarded, ...withoutImage } = previous;
          write(withoutImage);
        }
        return true;
      }

      if (previous !== undefined) {
        if (!previous || previous.version !== 1 || previous.url !== url) {
          throw new Error('MET cache is invalid; refusing an upstream request');
        }
        if (previous.state === 'blocked') {
          if (!Number.isFinite(previous.blockedAt)) {
            throw new Error('MET cache is invalid; refusing an upstream request');
          }
          if (previous.reason === 'unknown-deadlines') {
            throw new Error('MET cache has unknown deadlines; administrator review is required');
          }
          throw new Error('MET cache has a legacy blocked state; administrator review is required');
        } else if (previous.state === 'in-progress') {
          if (!Number.isFinite(previous.startedAt) ||
              (previous.notBefore !== undefined && !Number.isFinite(previous.notBefore))) {
            throw new Error('MET cache is invalid; refusing an upstream request');
          }
          if (previous.deadlinesKnown !== true) {
            throw new Error('MET cache has unknown deadlines; administrator review is required');
          }
          if (!Number.isFinite(previous.notBefore)) {
            throw new Error('MET cache is invalid; refusing an upstream request');
          }
          const retryAt = Math.max(previous.startedAt + interruptedCooldown, previous.notBefore);
          if (now() < retryAt) {
            throw new Error(`MET cache interrupted request cooldown is active until ${new Date(Math.min(retryAt, maxDate)).toISOString()}`);
          }
          previous = previousResponse(previous);
        } else if (previous.state === 'cooldown') {
          if (!Number.isFinite(previous.retryAt)) {
            throw new Error('MET cache is invalid; refusing an upstream request');
          }
          if (previous.deadlinesKnown !== true) {
            throw new Error('MET cache has unknown deadlines; administrator review is required');
          }
          if (now() < previous.retryAt) {
            throw new Error(`MET cache cooldown is active until ${new Date(Math.min(previous.retryAt, maxDate)).toISOString()}`);
          }
          previous = previousResponse(previous);
        } else if (previous.state === undefined || previous.state === 'success') {
          if (!Number.isFinite(previous.expiresAt) ||
              !(previous.lastModified === null || typeof previous.lastModified === 'string') ||
              !Object.hasOwn(previous, 'payload')) {
            throw new Error('MET cache is invalid; refusing an upstream request');
          }
          if (now() < previous.expiresAt) return previous;
        } else {
          throw new Error('MET cache is invalid; refusing an upstream request');
        }
      }

      const startedAt = now();
      const savedPrevious = previous
        ? { payload: previous.payload, lastModified: previous.lastModified, retrievedAt: previous.retrievedAt }
        : undefined;
      write({ version: 1, url, state: 'in-progress', startedAt, previous: savedPrevious });

      let failureDeadline = 0;
      let expiresDeadline = 0;
      let responseObserved = false;
      let invalidHeaders = false;
      const policy = {
        async observeResponse(headers) {
          if (responseObserved) {
            write({ version: 1, url, state: 'in-progress', startedAt, previous: savedPrevious });
            responseObserved = false;
          }
          const expiresHeader = headers.get('Expires');
          if (expiresHeader !== null) {
            const expires = httpDate(expiresHeader, now());
            if (expires === null) invalidHeaders = true;
            else {
              expiresDeadline = Math.max(expiresDeadline, expires);
              failureDeadline = Math.max(failureDeadline, expires);
            }
          }
          const retryAfterHeader = headers.get('Retry-After');
          if (retryAfterHeader !== null) {
            const retryAfter = retryAfterAt(retryAfterHeader, now());
            if (retryAfter === null) invalidHeaders = true;
            else failureDeadline = Math.max(failureDeadline, retryAfter);
          }
          if (invalidHeaders) throw new Error('MET returned invalid Expires or Retry-After headers');
          write({ version: 1, url, state: 'in-progress', startedAt, notBefore: failureDeadline, deadlinesKnown: true, previous: savedPrevious });
          responseObserved = true;
        }
      };

      try {
        const updated = await load(previous, policy);
        if (!responseObserved || invalidHeaders) {
          throw new Error('MET response deadlines are unknown');
        }
        if (!updated || !Number.isFinite(updated.expiresAt) ||
            !(updated.lastModified === null || typeof updated.lastModified === 'string') ||
            !Object.hasOwn(updated, 'payload')) {
          throw new Error('MET cache update is invalid');
        }
        const record = { ...updated, expiresAt: Math.max(updated.expiresAt, expiresDeadline), version: 1, url, state: 'success' };
        write(record);
        return record;
      } catch (error) {
        try {
          if (!responseObserved || invalidHeaders) {
            write({ version: 1, url, state: 'blocked', blockedAt: now(), reason: 'unknown-deadlines', previous: savedPrevious });
          } else {
            const retryAt = Math.max(now() + failureCooldown, failureDeadline);
            write({ version: 1, url, state: 'cooldown', retryAt, deadlinesKnown: true, previous: savedPrevious });
          }
        } catch (cacheError) {
          throw new Error('MET failure state could not be persisted; refusing further upstream requests', { cause: cacheError });
        }
        throw error;
      }
    } finally {
      try {
        if (db) db.close();
      } finally {
        try {
          lock.exec('ROLLBACK');
        } finally {
          lock.close();
        }
      }
    }
  }

  function get(url, load) {
    const key = createHash('sha256').update(url).digest('hex');
    if (pending.has(key)) return pending.get(key);
    const promise = run(url, load).finally(() => pending.delete(key));
    pending.set(key, promise);
    return promise;
  }
  get.cleanupImage = (url, maxAge) => {
    if (!Number.isFinite(maxAge) || maxAge < 0) throw new RangeError('Invalid MET image retention');
    return run(url, undefined, now() - maxAge);
  };
  return get;
}
