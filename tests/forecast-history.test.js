import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createForecastHistory, forecastHistory } from '../src/lib/server/forecast-history.js';

async function directory(t) {
  const dir = await mkdtemp(path.resolve('.env.forecast-history-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function files(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  return (await Promise.all(entries.map(async (entry) => {
    const name = path.join(dir, entry.name);
    return entry.isDirectory() ? files(name) : [name];
  }))).flat();
}

function runProcess(script, ...args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [...process.execArgv, '--input-type=module', '-e', script, ...args]);
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (data) => { stdout += data; });
    child.stderr.on('data', (data) => { stderr += data; });
    child.on('error', reject);
    child.on('close', (code) => code === 0 ? resolve(stdout) : reject(new Error(stderr)));
  });
}

function rows(dir) {
  const db = new DatabaseSync(path.join(dir, 'history.sqlite'));
  try { return db.prepare('SELECT * FROM snapshots').all(); } finally { db.close(); }
}

async function writeLegacy(dir, record) {
  const day = record.savedAt.slice(0, 10);
  const hour = record.savedAt.slice(11, 13);
  const hex = (s) => Buffer.from(s).toString('hex');
  const parts = [dir, day, record.type === 'forecast' ? 'forecasts' : 'observations', hex(record.source)];
  if (record.type === 'forecast') parts.push(hex(record.city));
  const folder = path.join(...parts);
  await mkdir(folder, { recursive: true });
  const file = path.join(folder, `${hour}.json`);
  await writeFile(file, JSON.stringify(record));
  return file;
}

test('preserves snapshots, times, nulls and zero without duplicate hourly records', async (t) => {
  const dir = await directory(t);
  let time = Date.parse('2026-03-29T23:59:59.123Z');
  const store = createForecastHistory({ directory: dir, now: () => time });
  assert.equal(typeof forecastHistory.saveForecast, 'function');
  const points = [{ temperature: 0, rain: null, nested: [null, 0] }];
  const first = await store.saveForecast({
    city: 'Aalborg', source: 'yr', points, sourceRetrievedAt: null, sourceIssuedAt: '2026-03-29T21:00:00Z'
  });
  assert.deepEqual(first, {
    version: 1, type: 'forecast', city: 'Aalborg', source: 'yr',
    savedAt: '2026-03-29T23:59:59.123Z', sourceRetrievedAt: null,
    sourceIssuedAt: '2026-03-29T21:00:00Z', points
  });
  time += 500;
  assert.deepEqual(await createForecastHistory({ directory: dir, now: () => time })
    .saveForecast({ city: 'Aalborg', source: 'yr', points: [{ temperature: 99 }] }), first);

  const observation = await store.saveObservations({
    source: 'yr', observations: { rain: 0, wind: null }, sourceRetrievedAt: '2026-03-29T21:00:00Z'
  });
  assert.deepEqual(observation.observations, { rain: 0, wind: null });
  assert.equal(observation.sourceRetrievedAt, '2026-03-29T21:00:00Z');
  assert.deepEqual(await store.saveObservations({ source: 'yr', observations: [] }), observation);
  await store.saveForecast({ city: 'aarhus', source: 'yr', points: [] });
  await store.saveForecast({ city: 'Aalborg', source: 'dmi', points: [] });
  await store.saveObservations({ source: 'dmi', observations: [] });
  time += 500;
  const next = await store.saveForecast({ city: 'Aalborg', source: 'yr', points: [] });
  assert.equal(next.savedAt, '2026-03-30T00:00:00.123Z');
  assert.equal(Object.hasOwn(next, 'sourceRetrievedAt'), false);
  assert.equal(Object.hasOwn(next, 'sourceIssuedAt'), false);
  await store.saveObservations({ source: 'yr', observations: [0] });
  const records = rows(dir);
  assert.equal(records.length, 7);
  assert.equal(records.filter((row) => row.hour.startsWith('2026-03-29')).length, 5);
  assert.equal(records.filter((row) => row.hour.startsWith('2026-03-30')).length, 2);
  for (const row of records) JSON.parse(row.record);
});

test('separates same-day hours and case-distinct identifiers', async (t) => {
  const dir = await directory(t);
  let time = Date.parse('2026-01-02T03:59:59Z');
  const store = createForecastHistory({ directory: dir, now: () => time });
  await store.saveForecast({ city: 'City', source: 'met', points: [], sourceIssuedAt: null });
  await store.saveForecast({ city: 'city', source: 'met', points: [] });
  await store.saveForecast({ city: 'City', source: 'MET', points: [] });
  time += 1000;
  const next = await store.saveForecast({ city: 'City', source: 'met', points: [], sourceIssuedAt: null });
  assert.equal(next.savedAt, '2026-01-02T04:00:00.000Z');
  assert.equal(next.sourceIssuedAt, null);
  assert.equal(Object.hasOwn(next, 'sourceRetrievedAt'), false);
  assert.equal(rows(dir).length, 4);
});

test('concurrent callers and independent processes publish exactly one complete winner', async (t) => {
  const dir = await directory(t);
  const time = Date.parse('2026-01-02T03:04:05.000Z');
  const store = createForecastHistory({ directory: dir, now: () => time });
  const results = await Promise.all(Array.from({ length: 25 }, (_, i) =>
    store.saveForecast({ city: 'X', source: 's', points: [{ value: i }] })));
  assert.ok(results.every((result) => JSON.stringify(result) === JSON.stringify(results[0])));
  assert.equal(rows(dir).length, 1);

  const moduleUrl = new URL('../src/lib/server/forecast-history.js', import.meta.url).href;
  const script = `
    import { createForecastHistory } from ${JSON.stringify(moduleUrl)};
    const store = createForecastHistory({ directory: process.argv[1], now: () => ${time} });
    const result = await store.saveObservations({ source: 'shared', observations: [{writer: process.argv[2], payload: 'x'.repeat(100000)}] });
    console.log(JSON.stringify(result));
  `;
  const outputs = await Promise.all(Array.from({ length: 6 }, (_, i) => runProcess(script, dir, String(i))));
  const winners = outputs.map(JSON.parse);
  assert.ok(winners.every((result) => JSON.stringify(result) === JSON.stringify(winners[0])));
  assert.equal(winners[0].observations[0].payload.length, 100000);
  assert.equal(rows(dir).length, 2);
});

test('rejects invalid identifiers, paths, clock and non-JSON data', async (t) => {
  const dir = await directory(t);
  assert.throws(() => createForecastHistory({ directory: '' }), /directory/);
  assert.throws(() => createForecastHistory({ directory: 'bad\0path' }), /directory/);
  assert.throws(() => createForecastHistory({ now: 1 }), /clock/);
  const store = createForecastHistory({ directory: dir, now: () => Date.now() });
  for (const id of ['', '.', '..', '../outside', 'a/b', 'a\\b', 'a:b', 'a\0b', 'a'.repeat(65), 1]) {
    await assert.rejects(store.saveForecast({ city: id, source: 's', points: [] }), /city/);
    await assert.rejects(store.saveObservations({ source: id, observations: [] }), /source/);
  }
  await assert.rejects(store.saveForecast({ city: 'x', source: 's' }), /JSON-compatible/);
  await assert.rejects(store.saveObservations({ source: 's', observations: [undefined] }), /JSON-compatible/);
  await assert.rejects(store.saveObservations({ source: 's', observations: [NaN] }), /JSON-compatible/);
  await assert.rejects(createForecastHistory({ directory: dir, now: () => NaN })
    .saveObservations({ source: 's', observations: [] }), RangeError);
  assert.deepEqual(await files(dir), []);
});

test('surfaces filesystem errors and corrupt existing snapshots', async (t) => {
  const dir = await directory(t);
  const blocked = path.join(dir, 'file');
  await writeFile(blocked, 'not a directory');
  const now = () => Date.parse('2026-05-01T04:00:00Z');
  await assert.rejects(createForecastHistory({ directory: blocked, now })
    .saveObservations({ source: 's', observations: [] }));

  const store = createForecastHistory({ directory: dir, now });
  const input = { source: 's', observations: [] };
  await store.saveObservations(input);
  const db = new DatabaseSync(path.join(dir, 'history.sqlite'));
  db.prepare('UPDATE snapshots SET record = ?').run('{broken');
  await assert.rejects(store.saveObservations(input), SyntaxError);
  assert.equal(db.prepare('SELECT record FROM snapshots').get().record, '{broken');
  db.prepare('UPDATE snapshots SET record = ?').run(JSON.stringify({ version: 1 }));
  await assert.rejects(store.saveObservations(input), /Invalid forecast history snapshot/);
  assert.equal(rows(dir).length, 1);
  db.close();
});

test('retains by archive time and cleanup removes both kinds only past the exact cutoff', async (t) => {
  const dir = await directory(t);
  let time = Date.parse('2026-01-01T00:00:00.000Z');
  const store = createForecastHistory({ directory: dir, now: () => time });
  await store.saveForecast({ source: 's', city: 'x', points: [], sourceRetrievedAt: '2099-01-01' });
  await store.saveObservations({ source: 's', observations: [], sourceRetrievedAt: '2099-01-01' });
  time += 1;
  await store.saveObservations({ source: 'other', observations: [], sourceRetrievedAt: '1900-01-01' });
  time += 30 * 24 * 60 * 60 * 1000 - 1;
  assert.deepEqual(await store.cleanup(), { forecasts: 0, observations: 0, revisions: 0, legacyFiles: 0 });
  time++;
  assert.deepEqual(await store.cleanup(), { forecasts: 1, observations: 1, revisions: 0, legacyFiles: 0 });
  assert.deepEqual((await store.listObservations()).map((r) => r.source), ['other']);
  assert.deepEqual(await store.cleanup(), { forecasts: 0, observations: 0, revisions: 0, legacyFiles: 0 });
});

test('observations are independently keyed and queryable by city including unscoped records', async (t) => {
  const dir = await directory(t);
  const store = createForecastHistory({ directory: dir, now: () => Date.parse('2026-01-01T01:00:00Z') });
  const source = 'dmi-climate-0751-mean-temp';
  const observation = (city, value) => ({ ...(city ? { city } : {}), source, observations: { municipalityId: '0751', value } });
  await store.saveObservations(observation('hadsten', 1));
  await store.saveObservations(observation('laurbjerg', 2));
  await store.saveObservations(observation(undefined, 3));
  assert.equal((await store.saveObservations(observation('hadsten', 4))).observations.value, 1);
  assert.equal((await store.listObservations({ city: 'hadsten', source }))[0].observations.value, 1);
  assert.equal((await store.listObservations({ city: 'laurbjerg' }))[0].observations.value, 2);
  assert.equal((await store.listObservations({ city: null }))[0].observations.value, 3);
  assert.equal((await store.listObservations()).length, 3);
  await assert.rejects(store.saveObservations(observation('../bad', 1)), /city/);
});

test('imports legacy snapshots atomically, preserves originals and reports conflicts', async (t) => {
  const dir = await directory(t);
  const day = '2026-01-01';
  const hex = (s) => Buffer.from(s).toString('hex');
  const forecast = { version: 1, type: 'forecast', city: 'City', source: 's',
    savedAt: `${day}T01:23:45.123Z`, sourceIssuedAt: null, points: [{ value: 0 }] };
  const observation = { version: 1, type: 'observations', source: 'dmi',
    savedAt: `${day}T01:30:00.000Z`, sourceRetrievedAt: 'old', observations: { value: null } };
  const forecastDir = path.join(dir, day, 'forecasts', hex('s'), hex('City'));
  const observationDir = path.join(dir, day, 'observations', hex('dmi'));
  await mkdir(forecastDir, { recursive: true });
  await mkdir(observationDir, { recursive: true });
  const forecastFile = path.join(forecastDir, '01.json');
  const observationFile = path.join(observationDir, '01.json');
  await writeFile(forecastFile, JSON.stringify(forecast, null, 2));
  await writeFile(observationFile, JSON.stringify(observation));
  const store = createForecastHistory({ directory: dir, now: () => Date.parse(`${day}T01:59:00Z`) });
  assert.deepEqual(await store.importLegacy(), { imported: 2, existing: 0, skippedExpired: 0 });
  assert.deepEqual(await store.importLegacy(), { imported: 0, existing: 2, skippedExpired: 0 });
  assert.deepEqual(await store.saveForecast({ city: 'City', source: 's', points: [] }), forecast);
  assert.deepEqual(await store.listObservations({ city: null }), [observation]);
  assert.deepEqual(JSON.parse(await readFile(forecastFile, 'utf8')), forecast);
  const other = { ...observation, savedAt: `${day}T02:00:00.000Z` };
  const otherFile = path.join(observationDir, '02.json');
  await writeFile(otherFile, JSON.stringify(other));
  const extraForecastFile = path.join(forecastDir, '02.json');
  await writeFile(extraForecastFile, JSON.stringify({ ...forecast, savedAt: `${day}T02:00:00.000Z` }));
  await writeFile(observationFile, JSON.stringify({ ...observation, observations: ['conflict'] }));
  await assert.rejects(store.importLegacy(), /Conflicting legacy snapshot/);
  assert.equal(rows(dir).length, 2);
  await writeFile(observationFile, JSON.stringify(observation));
  await writeFile(forecastFile, JSON.stringify({ ...forecast, points: ['conflict'] }));
  await assert.rejects(store.importLegacy(), /Conflicting legacy snapshot/);
  assert.equal(rows(dir).length, 2);
  await writeFile(forecastFile, '{broken');
  await assert.rejects(store.importLegacy(), SyntaxError);
  assert.equal(rows(dir).length, 2);
  assert.equal(await readFile(forecastFile, 'utf8'), '{broken');
  assert.deepEqual(JSON.parse(await readFile(otherFile, 'utf8')), other);
});

test('cleanup removes only validated expired legacy JSON and skips expired imports', async (t) => {
  const dir = await directory(t);
  let time = Date.parse('2026-01-02T03:59:59.999Z');
  const store = createForecastHistory({ directory: dir, now: () => time });
  await store.saveObservations({ source: 'database', observations: [] });
  const record = (source, savedAt) => ({ version: 1, type: 'observations', source, savedAt,
    sourceRetrievedAt: '2099-01-01', observations: [{ from: '2000-01-01' }] });
  const old = await writeLegacy(dir, record('old', '2026-01-02T03:59:59.999Z'));
  const boundary = await writeLegacy(dir, record('boundary', '2026-01-02T04:00:00.000Z'));
  const recent = await writeLegacy(dir, record('recent', '2026-01-02T04:00:00.001Z'));
  const unrelated = path.join(path.dirname(old), 'notes.txt');
  await writeFile(unrelated, 'keep');
  time = Date.parse('2026-02-01T04:00:00.000Z');
  assert.deepEqual(await store.importLegacy(), { imported: 2, existing: 0, skippedExpired: 1 });
  assert.deepEqual(await store.cleanup(), { forecasts: 0, observations: 1, revisions: 0, legacyFiles: 1 });
  await assert.rejects(readFile(old), { code: 'ENOENT' });
  assert.equal(JSON.parse(await readFile(boundary, 'utf8')).source, 'boundary');
  assert.equal(JSON.parse(await readFile(recent, 'utf8')).source, 'recent');
  assert.equal(await readFile(unrelated, 'utf8'), 'keep');
  assert.deepEqual(await store.cleanup(), { forecasts: 0, observations: 0, revisions: 0, legacyFiles: 0 });
  assert.equal((await store.listObservations()).length, 2);
});

test('removes expired municipality measurements from retained database and imported legacy snapshots', async (t) => {
  const dir = await directory(t);
  let time = Date.parse('2026-01-03T05:00:00Z');
  const store = createForecastHistory({ directory: dir, now: () => time });
  const observations = { municipalityId: '0751', points: [
    { from: '2026-01-02T03:59:59.999Z', value: 1 },
    { from: '2026-01-02T04:00:00.000Z', value: 0 },
    { from: '2026-01-02T05:00:00.000Z', value: 2 }
  ] };
  const record = await store.saveObservations({ source: 'dmi-climate-0751-mean-temp', observations });
  const legacyFile = await writeLegacy(dir, record);
  const later = { ...record, savedAt: '2026-01-03T05:30:00.000Z' };
  await writeFile(legacyFile, JSON.stringify(later));
  assert.deepEqual(await store.importLegacy(), { imported: 1, existing: 0, skippedExpired: 0 });
  time = Date.parse('2026-02-01T04:00:00Z');
  const result = await store.cleanup();
  assert.equal(result.legacyFiles, 1);
  await assert.rejects(readFile(legacyFile), { code: 'ENOENT' });
  const db = new DatabaseSync(path.join(dir, 'history.sqlite'));
  try {
    for (const table of ['snapshots', 'snapshot_revisions']) {
      const saved = JSON.parse(db.prepare(`SELECT record FROM ${table}`).get().record);
      assert.deepEqual(saved.observations.points, observations.points.slice(1));
    }
  } finally {
    db.close();
  }
  assert.deepEqual(await store.importLegacy(), { imported: 0, existing: 0, skippedExpired: 0 });
});

test('does not remove a retained legacy file with old measurements unless it was imported', async (t) => {
  const dir = await directory(t);
  const record = {
    version: 1, type: 'observations', source: 'dmi-climate-0751-mean-temp',
    savedAt: '2026-01-03T05:00:00.000Z',
    observations: { points: [{ from: '2026-01-02T03:59:00Z', value: 1 }] }
  };
  const file = await writeLegacy(dir, record);
  const store = createForecastHistory({ directory: dir, now: () => Date.parse('2026-02-01T04:00:00Z') });
  await assert.rejects(store.cleanup(), /must be imported/);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), record);
});

test('removes expired forecast points and station observations but preserves the exact boundary', async (t) => {
  const dir = await directory(t);
  let time = Date.parse('2026-01-03T05:00:00Z');
  const store = createForecastHistory({ directory: dir, now: () => time });
  const points = [
    { time: '2026-01-02T03:59:59.999Z', temperature: 1 },
    { time: '2026-01-02T04:00:00.000Z', temperature: 0 }
  ];
  await store.saveForecast({ city: 'aarhus', source: 'met', points });
  await store.saveObservations({
    source: 'dmi-odum-06072', observations: {
      temp_dry: { observed: points[0].time, value: 1 },
      humidity: { observed: points[1].time, value: 0 },
      missing: null
    }
  });
  await store.saveObservations({
    source: 'dmi-station-05135', observations: {
      precip_past1h: { observed: points[0].time, value: 1 },
      humidity: { observed: points[1].time, value: 0 }
    }
  });
  time = Date.parse('2026-02-01T04:00:00Z');
  await store.cleanup();
  const records = rows(dir).map((row) => JSON.parse(row.record));
  assert.deepEqual(records.find((record) => record.type === 'forecast').points, [points[1]]);
  assert.deepEqual(records.find((record) => record.type === 'observations').observations, {
    temp_dry: null, humidity: { observed: points[1].time, value: 0 }, missing: null
  });
  assert.deepEqual(records.find((record) => record.source === 'dmi-station-05135').observations, {
    precip_past1h: null, humidity: { observed: points[1].time, value: 0 }
  });
});

test('does not save or reimport weather samples already beyond the retention limit', async (t) => {
  const dir = await directory(t);
  const now = () => Date.parse('2026-02-01T04:00:00Z');
  const store = createForecastHistory({ directory: dir, now });
  const observations = { points: [
    { from: '2026-01-02T03:59:59.999Z', value: 1 },
    { from: '2026-01-02T04:00:00.000Z', value: 0 }
  ] };
  const legacy = { version: 1, type: 'observations', source: 'dmi-climate-0751-mean-temp',
    savedAt: '2026-01-03T05:00:00.000Z', observations };
  await writeLegacy(dir, legacy);
  assert.deepEqual(await store.importLegacy(), { imported: 1, existing: 0, skippedExpired: 0 });
  assert.deepEqual(await store.importLegacy(), { imported: 0, existing: 1, skippedExpired: 0 });
  assert.deepEqual((await store.listObservations())[0].observations.points, observations.points.slice(1));
  const saved = await store.saveObservations({ source: legacy.source, observations });
  assert.deepEqual(saved.observations.points, observations.points.slice(1));
  assert.equal((await store.cleanup()).legacyFiles, 1);
});

test('cleanup rejects corrupt legacy files before deleting database or legacy data', async (t) => {
  const dir = await directory(t);
  let time = Date.parse('2026-01-01T01:00:00Z');
  const store = createForecastHistory({ directory: dir, now: () => time });
  await store.saveObservations({ source: 's', observations: [] });
  const file = await writeLegacy(dir, { version: 1, type: 'observations', source: 's',
    savedAt: '2026-01-01T01:00:00.000Z', observations: [] });
  await writeFile(file, '{broken');
  time += 31 * 24 * 60 * 60 * 1000;
  await assert.rejects(store.cleanup(), SyntaxError);
  assert.equal(rows(dir).length, 1);
  assert.equal(await readFile(file, 'utf8'), '{broken');
});

test('cleanup does not follow legacy directory symlinks', async (t) => {
  const dir = await directory(t);
  const target = path.join(dir, 'unrelated');
  await mkdir(target);
  const targetFile = path.join(target, 'protected.json');
  await writeFile(targetFile, '{"keep":true}');
  const archiveDay = path.join(dir, '2026-01-01');
  await mkdir(archiveDay);
  try {
    await symlink(target, path.join(archiveDay, 'observations'), process.platform === 'win32' ? 'junction' : 'dir');
  } catch (error) {
    if (error.code === 'EPERM' || error.code === 'EACCES') return t.skip('symlink creation unavailable');
    throw error;
  }
  const store = createForecastHistory({ directory: dir, now: () => Date.parse('2026-02-01T00:00:00Z') });
  await assert.rejects(store.cleanup(), /Invalid legacy archive directory/);
  assert.equal(await readFile(targetFile, 'utf8'), '{"keep":true}');
});

test('cleanup does not follow legacy file symlinks', async (t) => {
  const dir = await directory(t);
  const targetFile = path.join(dir, 'protected.json');
  await writeFile(targetFile, '{"keep":true}');
  const folder = path.join(dir, '2026-01-01', 'observations', Buffer.from('s').toString('hex'));
  await mkdir(folder, { recursive: true });
  try {
    await symlink(targetFile, path.join(folder, '01.json'), 'file');
  } catch (error) {
    if (error.code === 'EPERM' || error.code === 'EACCES') return t.skip('file symlink creation unavailable');
    throw error;
  }
  const store = createForecastHistory({ directory: dir, now: () => Date.parse('2026-02-01T00:00:00Z') });
  await assert.rejects(store.cleanup(), /symlink/);
  assert.equal(await readFile(targetFile, 'utf8'), '{"keep":true}');
});

test('legacy import retains later hourly snapshots and promotes revisions as originals expire', async (t) => {
  const dir = await directory(t);
  let time = Date.parse('2026-01-01T16:20:00.000Z');
  const store = createForecastHistory({ directory: dir, now: () => time });
  const later = await store.saveForecast({ source: 's', city: 'city', points: ['later'], sourceIssuedAt: 'issue' });
  const first = { ...later, savedAt: '2026-01-01T16:10:00.000Z', points: ['first'], sourceIssuedAt: 'original' };
  const file = await writeLegacy(dir, first);
  assert.deepEqual(await store.importLegacy(), { imported: 1, existing: 0, skippedExpired: 0 });
  assert.deepEqual(await store.saveForecast({ source: 's', city: 'city', points: ['ignored'] }), first);
  assert.deepEqual(await store.importLegacy(), { imported: 0, existing: 1, skippedExpired: 0 });
  let db = new DatabaseSync(path.join(dir, 'history.sqlite'));
  assert.deepEqual(JSON.parse(db.prepare('SELECT record FROM snapshot_revisions').get().record), later);
  db.close();
  const latest = { ...later, savedAt: '2026-01-01T16:30:00.000Z', points: ['latest'] };
  await writeFile(file, JSON.stringify(latest));
  assert.deepEqual(await store.importLegacy(), { imported: 1, existing: 0, skippedExpired: 0 });
  assert.deepEqual(await store.importLegacy(), { imported: 0, existing: 1, skippedExpired: 0 });
  await writeFile(file, JSON.stringify({ ...latest, points: ['conflict'] }));
  await assert.rejects(store.importLegacy(), /identical savedAt/);
  await writeFile(file, JSON.stringify(latest));
  time = Date.parse('2026-01-31T16:10:00.001Z');
  assert.deepEqual(await store.cleanup(), { forecasts: 1, observations: 0, revisions: 0, legacyFiles: 0 });
  db = new DatabaseSync(path.join(dir, 'history.sqlite'));
  assert.deepEqual(JSON.parse(db.prepare('SELECT record FROM snapshots').get().record), later);
  assert.deepEqual(JSON.parse(db.prepare('SELECT record FROM snapshot_revisions').get().record), latest);
  db.close();
  time = Date.parse('2026-01-31T16:30:00.001Z');
  assert.deepEqual(await store.cleanup(), { forecasts: 1, observations: 0, revisions: 1, legacyFiles: 1 });
  assert.equal(rows(dir).length, 0);
});

test('default history retries failed initialization and imports before concurrent first saves', async (t) => {
  const dir = await directory(t);
  const root = path.join(dir, '.env.forecast-history');
  const legacy = { version: 1, type: 'forecast', city: 'city', source: 's',
    savedAt: '2026-01-01T16:10:00.000Z', points: ['legacy'] };
  const file = await writeLegacy(root, legacy);
  await writeFile(file, '{broken');
  const moduleUrl = new URL('../src/lib/server/forecast-history.js', import.meta.url).href;
  const script = `
    import { writeFile } from 'node:fs/promises';
    process.chdir(process.argv[1]);
    Date.now = () => Date.parse('2026-01-01T16:40:00Z');
    const { forecastHistory } = await import(${JSON.stringify(moduleUrl)});
    const input = { city: 'city', source: 's', points: ['new'] };
    const failures = await Promise.allSettled([
      forecastHistory.saveForecast(input), forecastHistory.saveForecast(input), forecastHistory.cleanup()
    ]);
    if (!failures.every((result) => result.status === 'rejected')) throw new Error('initialization did not fail');
    await writeFile(process.argv[2], JSON.stringify(${JSON.stringify(legacy)}));
    const results = await Promise.all([
      forecastHistory.saveForecast(input), forecastHistory.saveForecast(input)
    ]);
    console.log(JSON.stringify(results));
  `;
  const results = JSON.parse(await runProcess(script, dir, file));
  assert.deepEqual(results, [legacy, legacy]);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), legacy);
});

test('independent default histories can initialize the same archive concurrently', async (t) => {
  const dir = await directory(t);
  const root = path.join(dir, '.env.forecast-history');
  const legacy = { version: 1, type: 'observations', source: 's',
    savedAt: '2026-01-01T16:10:00.000Z', observations: ['legacy'] };
  await writeLegacy(root, legacy);
  const moduleUrl = new URL('../src/lib/server/forecast-history.js', import.meta.url).href;
  const script = `
    process.chdir(process.argv[1]);
    Date.now = () => Date.parse('2026-01-01T16:40:00Z');
    const { forecastHistory } = await import(${JSON.stringify(moduleUrl)});
    const result = await forecastHistory.saveObservations({ source: 's', observations: ['new'] });
    console.log(JSON.stringify(result));
  `;
  const outputs = await Promise.all(Array.from({ length: 4 }, () => runProcess(script, dir)));
  assert.deepEqual(outputs.map(JSON.parse), [legacy, legacy, legacy, legacy]);
  assert.equal(rows(root).length, 1);
});

test('default cleanup imports retained history before deleting expired legacy files', async (t) => {
  const dir = await directory(t);
  const root = path.join(dir, '.env.forecast-history');
  const recent = { version: 1, type: 'observations', source: 's',
    savedAt: '2026-01-31T16:10:00.000Z', observations: ['recent'] };
  const old = { ...recent, source: 'old', savedAt: '2026-01-01T16:09:59.999Z' };
  const recentFile = await writeLegacy(root, recent);
  const oldFile = await writeLegacy(root, old);
  const moduleUrl = new URL('../src/lib/server/forecast-history.js', import.meta.url).href;
  const script = `
    process.chdir(process.argv[1]);
    Date.now = () => Date.parse('2026-01-31T16:10:00Z');
    const { forecastHistory } = await import(${JSON.stringify(moduleUrl)});
    console.log(JSON.stringify(await forecastHistory.cleanup()));
  `;
  assert.deepEqual(JSON.parse(await runProcess(script, dir)),
    { forecasts: 0, observations: 0, revisions: 0, legacyFiles: 1 });
  assert.deepEqual(JSON.parse(rows(root)[0].record), recent);
  assert.deepEqual(JSON.parse(await readFile(recentFile, 'utf8')), recent);
  await assert.rejects(readFile(oldFile), { code: 'ENOENT' });
});
