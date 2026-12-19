import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, rm, rmdir } from 'node:fs/promises';
import path from 'node:path';

const pause = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
const maxDate = 8.64e15;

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
    const lock = path.join(directory, `${key}.lock`);
    const file = path.join(directory, `${key}.json`);
    let acquired = false;
    for (let attempt = 0; attempt < 300; attempt++) {
      try {
        await mkdir(lock, { mode: 0o700 });
        acquired = true;
        break;
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        await pause(100);
      }
    }
    if (!acquired) {
      throw new Error('MET cache lock unavailable; an interrupted request or failed cache write may need administrator attention');
    }

    let release = true;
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
          if (!Number.isFinite(previous.startedAt)) {
            throw new Error('MET cache is invalid; refusing an upstream request');
          }
          throw new Error('MET cache contains an interrupted request with unknown upstream deadlines; administrator review is required');
        }
        if (previous.state === 'cooldown') {
          if (!Number.isFinite(previous.retryAt)) {
            throw new Error('MET cache is invalid; refusing an upstream request');
          }
          if (now() < previous.retryAt) {
            throw new Error(`MET cache cooldown is active until ${new Date(Math.min(previous.retryAt, maxDate)).toISOString()}`);
          }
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

      release = false;
      await write({ version: 1, url, state: 'in-progress', startedAt: now() });

      let failureDeadline = 0;
      const policy = {
        observeResponse(headers) {
          const expires = Date.parse(headers.get('Expires') ?? '');
          const retryAfter = retryAfterAt(headers.get('Retry-After'), now());
          if (!Number.isNaN(expires)) failureDeadline = Math.max(failureDeadline, expires);
          failureDeadline = Math.max(failureDeadline, retryAfter);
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
        release = true;
        return record;
      } catch (error) {
        const retryAt = Math.max(now() + failureCooldown, failureDeadline);
        try {
          await write({ version: 1, url, state: 'cooldown', retryAt });
          release = true;
        } catch (cacheError) {
          throw new Error('MET failure cooldown could not be persisted; refusing further upstream requests', { cause: cacheError });
        }
        throw error;
      }
    } finally {
      if (release) await rmdir(lock);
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
