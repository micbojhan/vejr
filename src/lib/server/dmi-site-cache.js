import { mkdir, open, readFile, rename, rm, rmdir } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { collectArchiveTimestamps, isWeatherArchiveOnly } from './raw-weather-fetch.js';

const interval = 600_000;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// A lock left by an interrupted writer deliberately fails closed: removing it
// automatically could allow another live process to overlap an upstream call.
export function createDmiSiteCache({ directory = path.resolve('.env.dmi-site-cache'), now = Date.now } = {}) {
  const pending = new Map();

  async function run(key, load) {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const lock = path.join(directory, `${key}.lock`);
    const file = path.join(directory, `${key}.json`);
    let acquired = false;
    for (let i = 0; i < 300; i++) {
      try {
        await mkdir(lock, { mode: 0o700 });
        acquired = true;
        break;
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        await pause(100);
      }
    }
    if (!acquired) throw new Error('DMI cache lock unavailable; an interrupted writer may need administrator attention');

    let release = true;
    async function write(record) {
      const temp = path.join(directory, `${key}.${randomUUID()}.new`);
      let handle;
      try {
        handle = await open(temp, 'wx', 0o600);
        await handle.writeFile(JSON.stringify(record));
        await handle.sync();
        await handle.close();
        handle = undefined;
        await rename(temp, file);
      } finally {
        if (handle) await handle.close();
        await rm(temp, { force: true });
      }
    }

    try {
      let record;
      try {
        record = JSON.parse(await readFile(file, 'utf8'));
      } catch (error) {
        if (error.code !== 'ENOENT') throw new Error('DMI cache is unreadable; refusing an upstream request');
      }
      if (record !== undefined) {
        if (!record || record.version !== 1 || !Number.isFinite(record.completedAt) ||
            (record.notBefore !== undefined && !Number.isFinite(record.notBefore)) ||
            !record.result || typeof record.result !== 'object' ||
            !('data' in record.result || typeof record.result.error === 'string')) {
          throw new Error('DMI cache is invalid; refusing an upstream request');
        }
        if (now() - record.completedAt < interval || now() < (record.notBefore ?? -Infinity)) return record.result;
      }

      // An interrupted attempt leaves both this marker and the lock in place.
      await write({ version: 1, inProgress: true });
      release = false;
      let result;
      let minimumDelay = 0;
      let expiresAt = 0;
      const policy = {
        setMinimumDelay(value) {
          if (Number.isFinite(value) && value >= 0) minimumDelay = Math.max(minimumDelay, value);
        },
        setExpiresAt(value) {
          if (Number.isFinite(value)) expiresAt = Math.max(expiresAt, value);
        }
      };
      try {
        result = { data: await load(policy), retrievedAt: new Date(now()).toISOString() };
      } catch (error) {
        result = { error: error instanceof Error ? error.message : 'DMI upstream request failed' };
      }
      const completedAt = now();
      record = { version: 1, completedAt, result };
      if (minimumDelay || expiresAt) {
        record.notBefore = Math.min(Number.MAX_SAFE_INTEGER, Math.max(completedAt + minimumDelay, expiresAt));
      }
      await write(record);
      release = true;
      return result;
    } finally {
      if (release) await rmdir(lock);
    }
  }

  return function cached(key, load) {
    if (!/^[a-z0-9-]+$/.test(key)) return Promise.reject(new Error('Invalid DMI cache key'));
    if (isWeatherArchiveOnly()) {
      return collectArchiveTimestamps(() => load({ setMinimumDelay() {}, setExpiresAt() {} }))
        .then(({ data, fetchedAt }) => ({ data, retrievedAt: fetchedAt }))
        .catch((error) => ({ error: error instanceof Error ? error.message : 'DMI archive unavailable' }));
    }
    if (pending.has(key)) return pending.get(key);
    const promise = run(key, load).finally(() => pending.delete(key));
    pending.set(key, promise);
    return promise;
  };
}
