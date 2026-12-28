import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createCollectionStatus } from '../src/lib/server/collection-status.js';
import { getDiskRetention, LOW_SPACE_BYTES } from '../src/lib/server/disk-retention.js';
import { createForecastHistory } from '../src/lib/server/forecast-history.js';
import { createRawWeatherHistory } from '../src/lib/server/raw-weather-history.js';

async function temporaryDirectory(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'vejr-operations-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('low disk policy requires both less than 5 GiB and less than 10 percent', async () => {
  const stats = (free, total) => async () => ({ bsize: 1, bavail: free, blocks: total });
  const total = 100 * 1024 ** 3;
  assert.equal((await getDiskRetention({ getStats: stats(LOW_SPACE_BYTES, total) })).retentionDays, 30);
  assert.deepEqual(
    (({ lowSpace, retentionDays }) => ({ lowSpace, retentionDays }))(await getDiskRetention({ getStats: stats(LOW_SPACE_BYTES - 1, total) })),
    { lowSpace: true, retentionDays: 30 }
  );
  assert.equal((await getDiskRetention({ getStats: stats(1024 ** 3, 10 * 1024 ** 3) })).retentionDays, 30);
  assert.equal((await getDiskRetention({ getStats: stats(1024 ** 3 - 1, 10 * 1024 ** 3) })).retentionDays, 30);
  await assert.rejects(getDiskRetention({ getStats: stats(1, 0) }), /diskplads/);
  await assert.rejects(getDiskRetention({ getStats: async () => { throw new Error('disk error'); } }), /disk error/);
});

test('raw and processed history retain 30 days even under low disk policy', async (t) => {
  const dir = await temporaryDirectory(t);
  let time = Date.parse('2026-01-01T00:00:00Z');
  const now = () => time;
  const raw = createRawWeatherHistory({ directory: dir, now });
  const forecast = createForecastHistory({ directory: dir, now });
  for (const day of [0, 6, 20]) {
    time = Date.parse('2026-01-01T00:00:00Z') + day * 86_400_000;
    await raw.save({ source: 's', resource: 'r', fetchedAt: new Date(time).toISOString(), payload: day });
    await forecast.saveForecast({ source: 's', city: 'c', points: [{ time: new Date(time).toISOString(), temperature: day }] });
  }
  time = Date.parse('2026-01-21T00:00:00Z');
  await raw.cleanup();
  await forecast.cleanup();
  assert.equal((await raw.list()).length, 3);
  const { DatabaseSync } = await import('node:sqlite');
  let db = new DatabaseSync(path.join(dir, 'history.sqlite'), { readOnly: true });
  try { assert.equal(db.prepare('SELECT count(*) AS n FROM snapshots').get().n, 3); }
  finally { db.close(); }
  await raw.cleanup();
  await assert.rejects(forecast.cleanup({ retentionDays: 14 }), /fixed at 30 days/);
  assert.deepEqual((await raw.list()).map((row) => JSON.parse(row.payloadJson)), [0, 6, 20]);
  await assert.rejects(raw.cleanup({ retentionDays: 14 }), /fixed at 30 days/);
  db = new DatabaseSync(path.join(dir, 'history.sqlite'), { readOnly: true });
  try { assert.equal(db.prepare('SELECT count(*) AS n FROM snapshots').get().n, 3); }
  finally { db.close(); }
  await assert.rejects(raw.cleanup({ retentionDays: 13 }), /retention/);
  await assert.rejects(forecast.cleanup({ retentionDays: 13 }), /retention/);
  time = Date.parse('2026-01-31T00:00:00Z') + 1;
  await raw.cleanup();
  await forecast.cleanup();
  assert.deepEqual((await raw.list()).map((row) => JSON.parse(row.payloadJson)), [6, 20]);
  db = new DatabaseSync(path.join(dir, 'history.sqlite'), { readOnly: true });
  try { assert.equal(db.prepare('SELECT count(*) AS n FROM snapshots').get().n, 2); }
  finally { db.close(); }
});

test('collection status survives reopening and preserves successes across failures', async (t) => {
  const dir = await temporaryDirectory(t);
  const status = createCollectionStatus(dir);
  assert.deepEqual(await status.list(), []);
  await status.record('collector-aarhus-met', true, 100);
  await status.record('collector-aarhus-met', false, 200);
  let [job] = await createCollectionStatus(dir).list();
  assert.equal(job.lastSuccess, 100);
  assert.equal(job.lastError, 200);
  assert.equal(job.lastSucceeded, 0);
  await status.record('collector-aarhus-met', true, 200);
  [job] = await status.list();
  assert.equal(job.lastSuccess, 200);
  assert.equal(job.lastError, 200);
  assert.equal(job.lastSucceeded, 1);
});
