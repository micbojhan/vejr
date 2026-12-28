import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createForecastHistory } from '../src/lib/server/forecast-history.js';
import { createRawWeatherHistory, rawWeatherHistory } from '../src/lib/server/raw-weather-history.js';

async function directory(t) {
  const dir = await mkdtemp(path.resolve('.env.raw-weather-history-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function runProcess(script, ...args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [...process.execArgv, '--input-type=module', '-e', script, ...args]);
    let stderr = '';
    child.stderr.on('data', (data) => { stderr += data; });
    child.on('error', reject);
    child.on('close', (code) => code === 0 ? resolve() : reject(new Error(stderr)));
  });
}

test('stores complete payloads and distinct snapshots in the existing history database', async (t) => {
  const dir = await directory(t);
  const now = () => Date.parse('2026-03-29T23:59:59.123Z');
  const forecast = createForecastHistory({ directory: dir, now });
  await forecast.saveForecast({ source: 'met', city: 'aarhus', points: [] });
  const store = createRawWeatherHistory({ directory: dir, now });
  assert.equal(typeof rawWeatherHistory.save, 'function');
  assert.equal(typeof rawWeatherHistory.cleanup, 'function');
  const payload = { data: [0, -0, false, null, { temperature: -2.5 }], extra: 'æøå' };
  const input = {
    source: 'met', resource: 'forecast', city: 'aarhus', fetchedAt: '2026-03-29T22:00:00.123456+01:00',
    payload, url: 'https://example.test/?api_key=secret'
  };
  const first = await store.save(input);
  const second = await store.save({ ...input, payload: { changed: true } });
  const global = await store.save({ ...input, resource: 'observations', city: null, payload: [null, 0] });
  assert.notEqual(first.id, second.id);
  assert.equal(first.fetchedAt, input.fetchedAt);
  assert.equal(first.archivedAt, '2026-03-29T23:59:59.123Z');
  assert.equal(first.requestUrl, 'https://example.test/?api_key=%5BREDACTED%5D');
  assert.deepEqual(JSON.parse(first.payloadJson), payload);
  assert.deepEqual(await createRawWeatherHistory({ directory: dir }).list(), [first, second, global]);
  assert.deepEqual(await store.list({ source: 'met', resource: 'forecast', city: 'aarhus' }), [first, second]);
  assert.deepEqual(await store.list({ city: null }), [global]);
  const db = new DatabaseSync(path.join(dir, 'history.sqlite'));
  try {
    assert.equal(db.prepare('SELECT count(*) AS count FROM snapshots').get().count, 1);
    const rows = db.prepare('SELECT * FROM raw_weather_snapshots').all();
    assert.equal(rows.length, 3);
    assert.equal(rows[0].request_url, 'https://example.test/?api_key=%5BREDACTED%5D');
    assert.ok(!JSON.stringify(rows).includes('secret'));
  } finally { db.close(); }
});

test('latest uses the exact indexed key, newest archive and validated source timestamp', async (t) => {
  const dir = await directory(t);
  const store = createRawWeatherHistory({ directory: dir, now: () => Date.parse('2026-12-19T13:00:00Z') });
  const base = { source: 'met', resource: 'locationforecast', city: 'aarhus', fetchedAt: '2026-12-19T11:00:00Z' };
  await store.save({ ...base, payload: 1 });
  const last = await store.save({ ...base, fetchedAt: '2026-12-19T10:00:00Z', payload: 2 });
  await store.save({ ...base, city: null, payload: 3 });
  assert.deepEqual(await store.latest(base), last);
  assert.equal(await store.latest({ ...base, city: 'silkeborg' }), null);
  assert.equal(JSON.parse((await store.latest({ ...base, city: null })).payloadJson), 3);
  const db = new DatabaseSync(path.join(dir, 'history.sqlite'));
  try {
    const plan = db.prepare(`EXPLAIN QUERY PLAN SELECT * FROM raw_weather_snapshots
      WHERE source = ? AND resource = ? AND city IS ? ORDER BY archived_at DESC, id DESC LIMIT 1`)
      .all('met', 'locationforecast', 'aarhus');
    assert.match(plan.map((item) => item.detail).join(' '), /raw_weather_snapshots_key_latest/);
    db.prepare('UPDATE raw_weather_snapshots SET source_fetched_at = ? WHERE id = ?').run('bad', last.id);
    await assert.rejects(store.latest(base), /fetchedAt/);
  } finally { db.close(); }
});

test('retains the exact 30-day boundary by archive time without changing forecast history', async (t) => {
  const dir = await directory(t);
  let time = Date.parse('2026-01-01T00:00:00.000Z');
  const now = () => time;
  const store = createRawWeatherHistory({ directory: dir, now });
  const base = { source: 's', resource: 'r', fetchedAt: '2099-01-01T00:00:00Z' };
  await store.save({ ...base, payload: 'first' });
  await createForecastHistory({ directory: dir, now }).saveForecast({ source: 's', city: 'c', points: [] });
  time++;
  await store.save({ ...base, fetchedAt: '1900-01-01T00:00:00Z', payload: 'second' });
  time += 30 * 24 * 60 * 60 * 1000 - 1;
  assert.deepEqual(await store.cleanup(), { deleted: 0 });
  time++;
  assert.deepEqual(await store.cleanup(), { deleted: 1 });
  assert.deepEqual((await store.list()).map((row) => JSON.parse(row.payloadJson)), ['second']);
  assert.deepEqual(await store.cleanup(), { deleted: 0 });
  const db = new DatabaseSync(path.join(dir, 'history.sqlite'));
  try { assert.equal(db.prepare('SELECT count(*) AS count FROM snapshots').get().count, 1); }
  finally { db.close(); }
});

test('retains map JSON for 30 days like other raw history', async (t) => {
  const dir = await directory(t);
  let time = Date.parse('2026-01-01T00:00:00.000Z');
  const store = createRawWeatherHistory({ directory: dir, now: () => time });
  const base = { resource: 'forecast', fetchedAt: '2026-01-01T00:00:00Z', payload: {} };
  await store.save({ ...base, source: 'dmi-map' });
  await store.save({ ...base, source: 'dmi-site' });
  time += 24 * 60 * 60 * 1000;
  assert.deepEqual(await store.cleanup(), { deleted: 0 });
  assert.equal((await store.list({ source: 'dmi-map' })).length, 1);
  time += 29 * 24 * 60 * 60 * 1000;
  assert.deepEqual(await store.cleanup(), { deleted: 0 });
  time++;
  assert.deepEqual(await store.cleanup(), { deleted: 2 });
  assert.equal((await store.list({ source: 'dmi-map' })).length, 0);
  assert.equal((await store.list({ source: 'dmi-site' })).length, 0);
});

test('independent processes preserve every simultaneous snapshot', async (t) => {
  const dir = await directory(t);
  const moduleUrl = new URL('../src/lib/server/raw-weather-history.js', import.meta.url).href;
  const script = `
    import { createRawWeatherHistory } from ${JSON.stringify(moduleUrl)};
    const store = createRawWeatherHistory({ directory: process.argv[1], now: () => 1800000000000 });
    await store.save({ source: 's', resource: 'r', city: 'c', fetchedAt: '2026-01-01T00:00:00Z',
      payload: { writer: process.argv[2], data: 'x'.repeat(100000) } });
  `;
  await Promise.all(Array.from({ length: 8 }, (_, i) => runProcess(script, dir, String(i))));
  const records = await createRawWeatherHistory({ directory: dir }).list();
  assert.equal(records.length, 8);
  assert.equal(new Set(records.map((row) => row.id)).size, 8);
  assert.deepEqual(records.map((row) => JSON.parse(row.payloadJson).writer).sort(),
    Array.from({ length: 8 }, (_, i) => String(i)));
  assert.ok(records.every((row) => JSON.parse(row.payloadJson).data.length === 100000));
});

test('snapshots unchanged cached data once per UTC quarter-hour without changing its fetched time', async (t) => {
  const dir = await directory(t);
  let time = Date.parse('2026-03-29T22:30:00Z');
  const store = createRawWeatherHistory({ directory: dir, now: () => time });
  const base = { source: 's', resource: 'r', city: 'c', fetchedAt: '2026-03-29T22:00:00+01:00' };
  await store.save({ ...base, payload: { version: 1 } });
  await store.save({ ...base, payload: { version: 2 } });
  await store.save({ ...base, city: null, payload: { global: true } });
  await store.save({ ...base, source: 'other', payload: { source: true } });
  await store.save({ ...base, resource: 'other', payload: { other: true } });
  await store.save({ ...base, source: 'dmi-map', resource: 'forecast-123', payload: { all: [1, 2] } });
  for (const source of ['dmi-observation-backfill', 'dmi-climate-backfill', 'dmi-station-climate-backfill']) {
    await store.save({ ...base, source, resource: 'backfill', payload: { history: [1, 2] } });
  }
  assert.deepEqual(await store.snapshotLatest(), { created: 0 });

  time = Date.parse('2026-03-29T22:45:00Z');
  assert.deepEqual(await store.snapshotLatest(), { created: 5 });
  assert.deepEqual(await store.snapshotLatest(), { created: 0 });
  time = Date.parse('2026-03-29T23:15:00Z');
  await store.save({ ...base, resource: 'other', payload: { fresh: true } });
  assert.deepEqual(await store.snapshotLatest(), { created: 4 });
  assert.deepEqual(await store.snapshotLatest(), { created: 0 });
  const rows = await store.list();
  const city = rows.filter((row) => row.source === 's' && row.city === 'c' && row.resource === 'r');
  assert.equal(city.length, 4);
  assert.equal(city[3].fetchedAt, base.fetchedAt);
  assert.equal(city[3].archivedAt, '2026-03-29T23:15:00.000Z');
  assert.deepEqual(JSON.parse(city[3].payloadJson), { version: 2 });
  assert.equal(rows.filter((row) => row.city === null).length, 3);
  assert.equal(rows.filter((row) => row.source === 'other').length, 3);
  assert.equal(rows.filter((row) => row.resource === 'other').length, 3);
  const map = rows.filter((row) => row.source === 'dmi-map');
  assert.equal(map.length, 3);
  assert.equal(map[2].fetchedAt, base.fetchedAt);
  assert.deepEqual(JSON.parse(map[2].payloadJson), { all: [1, 2] });
  assert.equal(rows.filter((row) => row.resource === 'backfill').length, 3);

  time = Date.parse('2026-03-30T00:00:00Z');
  assert.deepEqual(await store.snapshotLatest(), { created: 5 });
  const next = (await store.list({ source: 's', resource: 'r', city: 'c' })).at(-1);
  assert.equal(next.fetchedAt, base.fetchedAt);
  assert.deepEqual(JSON.parse(next.payloadJson), { version: 2 });
});

test('does not copy stale data, even when an older archive has a newer fetched timestamp', async (t) => {
  const dir = await directory(t);
  let time = Date.parse('2026-05-01T10:00:00Z');
  const store = createRawWeatherHistory({ directory: dir, now: () => time });
  const base = { source: 's', resource: 'r', payload: {} };
  await store.save({ ...base, city: 'stale', fetchedAt: '2026-05-01T10:00:00Z' });
  time++;
  await store.save({ ...base, city: 'stale', fetchedAt: '2026-04-01T10:59:59.999Z' });
  await store.save({ ...base, city: 'boundary', fetchedAt: '2026-04-01T11:00:00Z' });
  time = Date.parse('2026-05-01T11:00:00Z');
  assert.deepEqual(await store.snapshotLatest(), { created: 1 });
  assert.equal((await store.list({ city: 'stale' })).length, 2);
  const boundary = await store.list({ city: 'boundary' });
  assert.equal(boundary.length, 2);
  assert.equal(boundary[1].fetchedAt, '2026-04-01T11:00:00Z');
  time = Date.parse('2026-05-01T12:00:00Z');
  assert.deepEqual(await store.snapshotLatest(), { created: 0 });
});

test('collector snapshots skip removed cities, stations, municipalities and extra map forecasts', async (t) => {
  const dir = await directory(t);
  let time = Date.parse('2026-03-29T22:30:00Z');
  const store = createRawWeatherHistory({ directory: dir, now: () => time });
  const fetchedAt = new Date(time).toISOString();
  for (const input of [
    { source: 'met', resource: 'forecast', city: 'aarhus' },
    { source: 'met', resource: 'forecast', city: 'hadsten' },
    { source: 'dmi-observation', resource: 'observation-06039-temp_dry' },
    { source: 'dmi-observation', resource: 'p-06072-temp_dry-1' },
    { source: 'dmi-climate', resource: 'municipality-0751-mean_temp-hour' },
    { source: 'dmi-climate', resource: 'p-0710-mean_temp-hour-1' },
    { source: 'dmi-map', resource: 'area-1' },
    { source: 'dmi-map', resource: 'forecast-2620956' },
    { source: 'dmi-site', resource: 'forecast-2620956' }
  ]) await store.save({ ...input, fetchedAt, payload: { retained: true } });
  time += 15 * 60_000;
  assert.deepEqual(await store.snapshotLatest({
    cityIds: ['aarhus'], stationIds: ['06039'], municipalityIds: ['0751']
  }), { created: 4 });
  assert.equal((await store.list({ city: 'hadsten' })).length, 1);
  assert.equal((await store.list({ source: 'dmi-observation', resource: 'p-06072-temp_dry-1' })).length, 1);
  assert.equal((await store.list({ source: 'dmi-map', resource: 'forecast-2620956' })).length, 1);
});

test('concurrent processes make only one quarter-hour fallback snapshot', async (t) => {
  const dir = await directory(t);
  const start = Date.parse('2026-06-01T10:00:00Z');
  const store = createRawWeatherHistory({ directory: dir, now: () => start });
  await store.save({ source: 's', resource: 'r', fetchedAt: '2026-06-01T09:00:00Z', payload: { value: 42 } });
  const moduleUrl = new URL('../src/lib/server/raw-weather-history.js', import.meta.url).href;
  const script = `
    import { createRawWeatherHistory } from ${JSON.stringify(moduleUrl)};
    const store = createRawWeatherHistory({ directory: process.argv[1], now: () => ${start + 3600000} });
    await store.snapshotLatest();
  `;
  await Promise.all(Array.from({ length: 8 }, () => runProcess(script, dir)));
  const rows = await store.list();
  assert.equal(rows.length, 2);
  assert.equal(rows[1].fetchedAt, rows[0].fetchedAt);
  assert.equal(rows[1].payloadJson, rows[0].payloadJson);
});

test('selects only the latest payload from a month of hourly history and adds the index', async (t) => {
  const dir = await directory(t);
  const start = Date.parse('2026-06-01T00:00:00Z');
  const store = createRawWeatherHistory({ directory: dir, now: () => start + 720 * 3600000 });
  await store.list();
  const db = new DatabaseSync(path.join(dir, 'history.sqlite'));
  const data = 'weather'.repeat(1200);
  try {
    db.exec(`DROP INDEX raw_weather_snapshots_key_latest;
      CREATE INDEX raw_weather_snapshots_key_time ON raw_weather_snapshots(source, resource, city, archived_at);
      BEGIN`);
    const insert = db.prepare(`INSERT INTO raw_weather_snapshots
      (source, resource, city, source_fetched_at, archived_at, payload_json) VALUES (?, ?, ?, ?, ?, ?)`);
    for (let hour = 0; hour < 720; hour++) {
      insert.run('s', 'r', 'c', '2026-06-30T23:00:00Z', start + hour * 3600000,
        hour === 0 ? '{broken' : JSON.stringify({ hour, data }));
    }
    db.exec('COMMIT');
    assert.deepEqual(await store.snapshotLatest(), { created: 1 });
    const latest = db.prepare('SELECT archived_at, source_fetched_at, payload_json FROM raw_weather_snapshots ORDER BY id DESC LIMIT 1').get();
    assert.equal(latest.archived_at, start + 720 * 3600000);
    assert.equal(latest.source_fetched_at, '2026-06-30T23:00:00Z');
    assert.deepEqual(JSON.parse(latest.payload_json), { hour: 719, data });
    assert.equal(db.prepare(`SELECT count(*) AS count FROM sqlite_master
      WHERE type = 'index' AND name = 'raw_weather_snapshots_key_latest'`).get().count, 1);
    assert.equal(db.prepare(`SELECT count(*) AS count FROM sqlite_master
      WHERE type = 'index' AND name = 'raw_weather_snapshots_key_time'`).get().count, 1);
  } finally { db.close(); }
});

test('rolls back all fallback snapshots when existing payload data is corrupt', async (t) => {
  const dir = await directory(t);
  let time = Date.parse('2026-06-01T10:00:00Z');
  const store = createRawWeatherHistory({ directory: dir, now: () => time });
  const base = { source: 's', resource: 'r', fetchedAt: '2026-06-01T09:00:00Z', payload: {} };
  await store.save({ ...base, city: 'a' });
  await store.save({ ...base, city: 'b' });
  const db = new DatabaseSync(path.join(dir, 'history.sqlite'));
  try {
    db.prepare('UPDATE raw_weather_snapshots SET payload_json = ? WHERE city = ?').run('{broken', 'b');
    time += 3600000;
    await assert.rejects(store.snapshotLatest(), SyntaxError);
    assert.equal(db.prepare('SELECT count(*) AS count FROM raw_weather_snapshots').get().count, 2);
  } finally { db.close(); }
});

test('rejects invalid metadata, clocks, and values that cannot be preserved as JSON', async (t) => {
  const dir = await directory(t);
  assert.throws(() => createRawWeatherHistory({ directory: '' }), /directory/);
  assert.throws(() => createRawWeatherHistory({ now: 1 }), /clock/);
  const store = createRawWeatherHistory({ directory: dir });
  const base = { source: 's', resource: 'r', fetchedAt: '2026-01-01T00:00:00Z', payload: {} };
  for (const resource of ['', '../outside', 'https://host/path?api_key=secret', 'r?api_key=secret']) {
    await assert.rejects(store.save({ ...base, resource }), /resource/);
  }
  for (const fetchedAt of [undefined, '2026-02-30T00:00:00Z', '2026-01-01', 'bad', 1]) {
    await assert.rejects(store.save({ ...base, fetchedAt }), /fetchedAt/);
  }
  const cycle = {}; cycle.self = cycle;
  const hidden = {}; Object.defineProperty(hidden, 'key', { value: 1 });
  const getter = {}; Object.defineProperty(getter, 'key', { enumerable: true, get: () => 1 });
  for (const payload of [undefined, NaN, Infinity, 1n, [undefined], [, 1], new Date(), cycle, hidden, getter]) {
    await assert.rejects(store.save({ ...base, payload }), /JSON-compatible/);
  }
  await assert.rejects(store.save({ ...base, city: 'a/b' }), /city/);
  await assert.rejects(store.list({ source: '../s' }), /source/);
  await assert.rejects(createRawWeatherHistory({ directory: dir, now: () => NaN }).save(base), RangeError);
});

test('surfaces filesystem, database and corrupt JSON errors', async (t) => {
  const dir = await directory(t);
  const blocked = path.join(dir, 'file');
  await writeFile(blocked, 'not a directory');
  const input = { source: 's', resource: 'r', fetchedAt: '2026-01-01T00:00:00Z', payload: {} };
  await assert.rejects(createRawWeatherHistory({ directory: blocked }).save(input));
  const store = createRawWeatherHistory({ directory: dir });
  await store.save(input);
  const db = new DatabaseSync(path.join(dir, 'history.sqlite'));
  try {
    db.prepare('UPDATE raw_weather_snapshots SET payload_json = ?').run('{broken');
    await assert.rejects(store.list(), SyntaxError);
    db.exec('DROP TABLE raw_weather_snapshots; CREATE TABLE raw_weather_snapshots (bad TEXT)');
    await assert.rejects(store.save(input));
  } finally { db.close(); }
});
