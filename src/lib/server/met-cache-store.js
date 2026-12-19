import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const pause = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
const maxDate = 8.64e15;
const interruptedCooldown = 30 * 60 * 1000;

function retryAfterAt(value, currentTime) {
  const retryAfter = value?.trim();
  if (!retryAfter) return 0;
  if (/^\d+$/.test(retryAfter)) {
    const seconds = Number(retryAfter);
    if (!Number.isSafeInteger(seconds)) return maxDate;
    return Math.min(maxDate, currentTime + seconds * 1000);
  }
  const date = Date.parse(retryAfter);
  return Number.isNaN(date) ? 0 : date;
}

async function syncDirectory(directory) {
  if (process.platform === 'win32') return;
  const handle = await open(directory, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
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

  async function run(url, load) {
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

    async function write(record) {
      const temporary = path.join(directory, `${key}.${randomUUID()}.new`);
      let handle;
      try {
        handle = await open(temporary, 'wx', 0o600);
        await handle.writeFile(JSON.stringify(record));
        await handle.sync();
        await handle.close();
        handle = undefined;
        await rename(temporary, file);
        await syncDirectory(directory);
      } finally {
        if (handle) await handle.close();
        await rm(temporary, { force: true });
      }
    }

    try {
      let previous;
      try {
        previous = JSON.parse(await readFile(file, 'utf8'));
      } catch (error) {
        if (error.code !== 'ENOENT') {
          throw new Error('MET cache is unreadable; refusing an upstream request');
        }
      }

      if (previous !== undefined) {
        if (!previous || previous.version !== 1 || previous.url !== url) {
          throw new Error('MET cache is invalid; refusing an upstream request');
        }
        if (previous.state === 'in-progress') {
          if (!Number.isFinite(previous.startedAt) ||
              (previous.notBefore !== undefined && !Number.isFinite(previous.notBefore))) {
            throw new Error('MET cache is invalid; refusing an upstream request');
          }
          const retryAt = Math.max(previous.startedAt + interruptedCooldown, previous.notBefore ?? 0);
          if (now() < retryAt) {
            throw new Error(`MET cache interrupted request cooldown is active until ${new Date(Math.min(retryAt, maxDate)).toISOString()}`);
          }
          previous = undefined;
        }
        if (previous?.state === 'cooldown') {
          if (!Number.isFinite(previous.retryAt)) {
            throw new Error('MET cache is invalid; refusing an upstream request');
          }
          if (now() < previous.retryAt) {
            throw new Error(`MET cache cooldown is active until ${new Date(Math.min(previous.retryAt, maxDate)).toISOString()}`);
          }
          previous = undefined;
        } else if (previous && (previous.state === undefined || previous.state === 'success')) {
          if (!Number.isFinite(previous.expiresAt) ||
              !(previous.lastModified === null || typeof previous.lastModified === 'string') ||
              !Object.hasOwn(previous, 'payload')) {
            throw new Error('MET cache is invalid; refusing an upstream request');
          }
          if (now() < previous.expiresAt) return previous;
        } else if (previous) {
          throw new Error('MET cache is invalid; refusing an upstream request');
        }
      }

      const startedAt = now();
      await write({ version: 1, url, state: 'in-progress', startedAt });

      let failureDeadline = 0;
      const policy = {
        async observeResponse(headers) {
          const expires = Date.parse(headers.get('Expires') ?? '');
          const retryAfter = retryAfterAt(headers.get('Retry-After'), now());
          if (!Number.isNaN(expires)) failureDeadline = Math.max(failureDeadline, expires);
          failureDeadline = Math.max(failureDeadline, retryAfter);
          await write({ version: 1, url, state: 'in-progress', startedAt, notBefore: failureDeadline });
        }
      };

      try {
        const updated = await load(previous, policy);
        if (!updated || !Number.isFinite(updated.expiresAt) ||
            !(updated.lastModified === null || typeof updated.lastModified === 'string') ||
            !Object.hasOwn(updated, 'payload')) {
          throw new Error('MET cache update is invalid');
        }
        const record = { ...updated, version: 1, url, state: 'success' };
        await write(record);
        return record;
      } catch (error) {
        const retryAt = Math.max(now() + failureCooldown, failureDeadline);
        try {
          await write({ version: 1, url, state: 'cooldown', retryAt });
        } catch (cacheError) {
          throw new Error('MET failure cooldown could not be persisted; refusing further upstream requests', { cause: cacheError });
        }
        throw error;
      }
    } finally {
      try {
        lock.exec('ROLLBACK');
      } finally {
        lock.close();
      }
    }
  }

  return function get(url, load) {
    const key = createHash('sha256').update(url).digest('hex');
    if (pending.has(key)) return pending.get(key);
    const promise = run(url, load).finally(() => pending.delete(key));
    pending.set(key, promise);
    return promise;
  };
}
