import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, rm, rmdir } from 'node:fs/promises';
import path from 'node:path';

const pause = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
const maxDate = 8.64e15;

function retryAfterAt(value, currentTime) {
  const retryAfter = value?.trim();
  if (!retryAfter) return null;
  if (/^\d+$/.test(retryAfter)) {
    const seconds = Number(retryAfter);
    if (!Number.isSafeInteger(seconds)) return maxDate;
    return Math.min(maxDate, currentTime + seconds * 1000);
  }
  const date = Date.parse(retryAfter);
  return Number.isNaN(date) ? null : date;
}

async function syncDirectory(directory) {
  // Node has no portable directory-fsync operation on Windows; production runs in Docker/Linux.
  if (process.platform === 'win32') return;
  const handle = await open(directory, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

function storedPrevious(record) {
  if (record.hasPrevious === undefined) return undefined;
  if (typeof record.hasPrevious !== 'boolean' ||
      (record.hasPrevious && (!Object.hasOwn(record, 'previousPayload') ||
        !(record.previousLastModified === null || typeof record.previousLastModified === 'string')))) {
    throw new Error('MET cache is invalid; refusing an upstream request');
  }
  return record.hasPrevious
    ? { payload: record.previousPayload, lastModified: record.previousLastModified }
    : undefined;
}

function previousFields(previous) {
  return previous
    ? { hasPrevious: true, previousPayload: previous.payload, previousLastModified: previous.lastModified }
    : { hasPrevious: false };
}

export function createMetCacheStore({
  directory = path.resolve('.env.met-cache'),
  now = Date.now,
  failureCooldown = 30 * 60 * 1000
} = {}) {
  const pending = new Map();
  if (!Number.isFinite(failureCooldown) || failureCooldown <= 0) {
    throw new RangeError('MET cache failure cooldown must be a positive duration');
  }

  async function run(url, load) {
    const key = createHash('sha256').update(url).digest('hex');
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await syncDirectory(path.dirname(directory));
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

      let previousResponse;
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
        if (previous.state === 'blocked') {
          if (!Number.isFinite(previous.blockedAt)) {
            throw new Error('MET cache is invalid; refusing an upstream request');
          }
          throw new Error('MET cache is fail-closed because upstream deadlines could not be established; administrator review is required');
        }
        if (previous.state === 'cooldown') {
          if (!Number.isFinite(previous.retryAt)) {
            throw new Error('MET cache is invalid; refusing an upstream request');
          }
          if (now() < previous.retryAt) {
            throw new Error(`MET cache cooldown is active until ${new Date(Math.min(previous.retryAt, maxDate)).toISOString()}`);
          }
          previousResponse = storedPrevious(previous);
        } else if (previous.state === undefined || previous.state === 'success') {
          if (!Number.isFinite(previous.expiresAt) ||
              !(previous.lastModified === null || typeof previous.lastModified === 'string') ||
              !Object.hasOwn(previous, 'payload')) {
            throw new Error('MET cache is invalid; refusing an upstream request');
          }
          if (now() < previous.expiresAt) return previous;
          previousResponse = previous;
        } else {
          throw new Error('MET cache is invalid; refusing an upstream request');
        }
      }

      const retainedResponse = previousFields(previousResponse);
      // Persist the in-progress state before starting I/O so a crash cannot trigger an immediate retry.
      release = false;
      await write({ version: 1, url, state: 'in-progress', startedAt: now(), ...retainedResponse });

      let failureDeadline = 0;
      let responseObserved = false;
      let unknownFailureDeadline = false;
      const policy = {
        observeResponse(headers) {
          responseObserved = true;
          const expiresHeader = headers.get('Expires');
          if (expiresHeader !== null) {
            const expires = Date.parse(expiresHeader);
            if (Number.isNaN(expires)) unknownFailureDeadline = true;
            else failureDeadline = Math.max(failureDeadline, expires);
          }
          const retryAfterHeader = headers.get('Retry-After');
          if (retryAfterHeader !== null) {
            const retryAfter = retryAfterAt(retryAfterHeader, now());
            if (retryAfter === null) unknownFailureDeadline = true;
            else failureDeadline = Math.max(failureDeadline, retryAfter);
          }
        }
      };

      async function persistBlocked() {
        await write({ version: 1, url, state: 'blocked', blockedAt: now(), ...retainedResponse });
        release = true;
      }

      async function persistFailure() {
        if (!responseObserved || unknownFailureDeadline) {
          try {
            await persistBlocked();
          } catch (cacheError) {
            throw new Error('MET failure deadline could not be established or persisted; refusing further upstream requests', { cause: cacheError });
          }
          return;
        }
        const retryAt = Math.max(now() + failureCooldown, failureDeadline);
        try {
          await write({ version: 1, url, state: 'cooldown', retryAt, ...retainedResponse });
          release = true;
        } catch (cacheError) {
          throw new Error('MET failure cooldown could not be persisted; refusing further upstream requests', { cause: cacheError });
        }
      }

      let updated;
      try {
        updated = await load(previousResponse, policy);
      } catch (error) {
        await persistFailure();
        throw error;
      }

      if (!responseObserved || unknownFailureDeadline) {
        await persistBlocked();
        throw new Error('MET response did not establish valid upstream cache deadlines; administrator review is required');
      }

      try {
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
        await persistFailure();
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
