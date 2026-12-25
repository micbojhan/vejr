import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createForecastHistory } from '../src/lib/server/forecast-history.js';
import { getHistoricalForecast } from '../src/lib/server/historical-forecast.js';

const HOUR = 3_600_000;

test('includes archived model forecasts before the target hour', async () => {
  const target = Date.parse('2026-01-02T01:00:00Z');
  for (const source of ['ecmwf', 'meteofrance', 'chmi', 'gfs', 'gem', 'jma', 'cma']) {
    let query;
    const history = { listForecasts: async (args) => {
      query = args;
      return [{ source, savedAt: '2026-01-02T00:30:00Z',
        sourceRetrievedAt: '2026-01-02T00:20:00Z',
        points: [{ time: '2026-01-02T01:00:00Z', temperature: 7 }] }];
    } };
    const result = await getHistoricalForecast('aarhus', { now: target + HOUR, history });
    assert.ok(query.sources.includes(source));
    assert.equal(result.points[0].temperature, 7);
    assert.deepEqual(result.points[0].contributors.temperature, { count: 1, source });
    assert.equal(result.points[0].sourceTimes[0].sourceRetrievedAt, '2026-01-02T00:20:00Z');
  }
});

test('selects independently before each target, including revisions, without filling older fields', async (t) => {
  const dir = path.resolve(`.env.historical-forecast-test-${process.pid}`);
  await mkdir(dir, { recursive: true });
  t.after(() => rm(dir, { recursive: true, force: true }));
  let time = Date.parse('2026-01-01T23:20:00Z');
  const store = createForecastHistory({ directory: dir, now: () => time });
  const p = (hour, values) => ({ time: `2026-01-02T0${hour}:00:00Z`, ...values });
  await store.saveForecast({ city: 'aarhus', source: 'yr', points: [
    p(0, { temperature: 3, precipitation: 5 }), p(1, { temperature: 3, precipitation: 5 })
  ] });
  time += 5 * 60_000;
  await store.saveForecast({ city: 'aarhus', source: 'met', points: [
    p(1, { temperature: 12, windSpeed: 0 })
  ] });
  time += 5 * 60_000;
  await store.saveForecast({ city: 'aarhus', source: 'icon', points: [
    p(1, { temperature: 14, precipitation: 0 })
  ] });
  await store.saveForecast({ city: 'silkeborg', source: 'dmi', points: [p(1, { temperature: 999 })] });
  time = Date.parse('2026-01-02T00:20:00Z');
  await store.saveForecast({ city: 'aarhus', source: 'yr', points: [p(1, { temperature: 10 })] });
  await store.saveForecast({ city: 'aarhus', source: 'dmi', sourceIssuedAt: '2026-01-02T01:00:00Z',
    points: [p(1, { temperature: 999 })] });
  await store.saveForecast({ city: 'aarhus', source: 'knmi', sourceRetrievedAt: '2026-01-02T00:30:00',
    points: [p(1, { temperature: 999 })] });
  await store.saveForecast({ city: 'aarhus', source: 'ukmo', sourceIssuedAt: '2026-02-30T00:00:00Z',
    points: [p(1, { temperature: 999 })] });
  const db = new DatabaseSync(path.join(dir, 'history.sqlite'));
  const revised = { version: 1, type: 'forecast', city: 'aarhus', source: 'yr',
    savedAt: '2026-01-02T00:35:00.000Z', sourceRetrievedAt: '2026-01-02T00:34:00+00:00',
    points: [p(1, { temperature: 12, windSpeed: 0 })] };
  const insert = db.prepare('INSERT INTO snapshot_revisions VALUES (?, ?, ?, ?, ?, ?)');
  for (const record of [
    revised,
    { ...revised, savedAt: '2026-01-02T00:45:00.000Z', sourceIssuedAt: '2026-01-02T01:00:00Z' },
    { ...revised, savedAt: '2026-01-02T00:50:00.000Z', sourceIssuedAt: 'not-a-date' },
    { ...revised, savedAt: '2026-01-02T00:55:00.000Z', points: [p(0, { temperature: 999 })] }
  ]) {
    insert.run('forecast', 'yr', 'aarhus', '2026-01-02T00', Date.parse(record.savedAt), JSON.stringify(record));
  }
  db.close();
  time = Date.parse('2026-01-02T01:00:00Z');
  await store.saveForecast({ city: 'aarhus', source: 'yr', points: [p(1, { temperature: 999 })] });
  time = Date.parse('2026-01-02T02:30:00Z');
  const result = await getHistoricalForecast('aarhus', { now: time, history: store });
  assert.deepEqual(result.points.map((point) => point.time), [
    '2026-01-02T00:00:00.000Z', '2026-01-02T01:00:00.000Z'
  ]);
  assert.equal(result.points[0].temperature, 3);
  assert.deepEqual(result.points[0].contributors.temperature, { count: 1, source: 'yr' });
  const point = result.points[1];
  assert.equal(point.temperature, 13);
  assert.equal(point.precipitation, 0);
  assert.equal(point.windSpeed, 0);
  assert.deepEqual(point.contributors, {
    temperature: { count: 2, source: null },
    precipitation: { count: 1, source: 'icon' },
    windSpeed: { count: 1, source: 'yr' }
  });
  assert.deepEqual(point.sourceTimes.map(({ source }) => source), ['yr', 'met', 'icon']);
  assert.equal(point.sourceTimes[0].savedAt, revised.savedAt);
  assert.equal(point.sourceTimes[0].sourceRetrievedAt, revised.sourceRetrievedAt);
  assert.equal(point.sourceTimes[0].sourceIssuedAt, null);
  assert.deepEqual(point.sourceTimes.map(({ temperature, precipitation, windSpeed }) =>
    ({ temperature, precipitation, windSpeed })), [
    { temperature: 12, precipitation: null, windSpeed: 0 },
    { temperature: null, precipitation: null, windSpeed: null },
    { temperature: 14, precipitation: 0, windSpeed: null }
  ]);
});

test('does not use later snapshots, invalid metadata, or snapshots without the target', async () => {
  const target = Date.parse('2026-01-02T01:00:00Z');
  const point = { time: new Date(target).toISOString(), temperature: 9 };
  const base = { source: 'yr', points: [point], savedAt: '2026-01-02T00:00:00.000Z' };
  for (const change of [
    { savedAt: '2026-01-02T01:00:00.000Z' },
    { savedAt: '2026-01-02T01:01:00.000Z' },
    { sourceRetrievedAt: '2026-01-02T01:00:00Z' },
    { sourceRetrievedAt: '2026-01-02T01:00:01Z' },
    { sourceRetrievedAt: '2026-01-02T00:01:00Z' },
    { sourceIssuedAt: '2026-01-02T01:00:01Z' },
    { sourceIssuedAt: '2026-01-02' },
    { sourceRetrievedAt: 123 },
    { sourceIssuedAt: '2026-01-02T00:00:00-00:00' },
    { points: [point, point] },
    { points: [{ ...point, time: '2026-01-02T01:00:00' }] },
    { points: [{ ...point, time: '2026-01-02T01:00:00.0001Z' }] },
    { source: 'unknown' }
  ]) {
    const history = { listForecasts: async () => [{ ...base, ...change }] };
    assert.deepEqual(await getHistoricalForecast('aarhus', { now: target + HOUR, history }), { points: [] });
  }
  const history = { listForecasts: async () => [{ ...base, points: [{ ...point, temperature: null }] }] };
  assert.deepEqual(await getHistoricalForecast('aarhus', { now: target + HOUR, history }), { points: [] });
});

test('uses completed Copenhagen hours through both DST transitions', async () => {
  for (const [now, expected] of [['2026-03-29T21:59:00Z', 22], ['2026-10-25T22:59:00Z', 24]]) {
    const current = Date.parse(now);
    const end = Math.floor(current / HOUR) * HOUR;
    const all = Array.from({ length: 26 }, (_, i) => ({
      time: new Date(end - (26 - i) * HOUR).toISOString(), temperature: 0
    }));
    let query;
    const history = { listForecasts: async (args) => {
      query = args;
      return [{ source: 'yr', savedAt: new Date(end - 27 * HOUR).toISOString(), points: all }];
    } };
    const { points } = await getHistoricalForecast('aarhus', { now: current, history });
    assert.equal(points.length, expected);
    assert.equal(Date.parse(points.at(-1).time), end - HOUR);
    assert.equal(query.targets.at(-1), end - HOUR);
    assert.equal(new Set(points.map((point) => point.time)).size, expected);
    assert.ok(points.every((point) => point.temperature === 0));
  }
});

test('forecast queries enforce retention and city/source/time bounds', async (t) => {
  const dir = path.resolve(`.env.historical-forecast-bounds-${process.pid}`);
  await mkdir(dir, { recursive: true });
  t.after(() => rm(dir, { recursive: true, force: true }));
  let clock = Date.parse('2026-01-01T00:00:00Z');
  const store = createForecastHistory({ directory: dir, now: () => clock });
  const first = clock;
  await store.saveForecast({ city: 'aarhus', source: 'yr',
    points: [{ time: new Date(first + HOUR).toISOString(), temperature: 1 }] });
  clock += 31 * 24 * HOUR;
  assert.deepEqual(await store.listForecasts({ city: 'aarhus', sources: ['yr'], targets: [first + HOUR] }), []);
  const target = clock + HOUR;
  await store.saveForecast({ city: 'aarhus', source: 'yr',
    points: [{ time: new Date(target).toISOString(), temperature: 0 }] });
  clock += 2 * HOUR;
  assert.equal((await store.listForecasts({ city: 'aarhus', sources: ['yr'], targets: [target] })).length, 1);
  assert.equal((await store.listForecasts({ city: 'aarhus', sources: ['met'], targets: [target] })).length, 0);
  assert.deepEqual(await store.listForecasts({ city: 'silkeborg', sources: ['yr'], targets: [target] }), []);
  await assert.rejects(store.listForecasts({ city: 'aarhus', sources: ['yr'], targets: [clock] }), /time/);
});

test('queries only matching points and keeps old eligible snapshots when newer records do not qualify', async (t) => {
  const dir = path.resolve(`.env.historical-forecast-candidates-${process.pid}`);
  await mkdir(dir, { recursive: true });
  t.after(() => rm(dir, { recursive: true, force: true }));
  const target = Date.parse('2026-01-30T01:00:00Z');
  let clock = Date.parse('2026-01-10T00:00:00Z');
  const store = createForecastHistory({ directory: dir, now: () => clock });
  await store.saveForecast({ city: 'aarhus', source: 'yr', points: [
    { time: '2026-01-30T16:00:00+15:00', temperature: 7 },
    { time: '2026-02-01T00:00:00Z', temperature: 99 }
  ] });
  const db = new DatabaseSync(path.join(dir, 'history.sqlite'));
  const insert = db.prepare('INSERT INTO snapshots VALUES (?, ?, ?, ?, ?, ?)');
  db.exec('BEGIN');
  for (let i = 0; i < 60; i++) {
    const savedAt = new Date(Date.parse('2026-01-27T00:00:00Z') + i * HOUR).toISOString();
    const record = { version: 1, type: 'forecast', city: 'aarhus', source: 'yr', savedAt,
      points: [{ time: '2026-02-02T00:00:00Z', temperature: i }] };
    insert.run('forecast', 'yr', 'aarhus', savedAt.slice(0, 13), Date.parse(savedAt), JSON.stringify(record));
  }
  const savedAt = '2026-01-29T23:00:00.000Z';
  const invalid = { version: 1, type: 'forecast', city: 'aarhus', source: 'yr', savedAt,
    sourceIssuedAt: 'invalid', points: [{ time: new Date(target).toISOString(), temperature: 99 }] };
  insert.run('forecast', 'yr', 'aarhus', savedAt.slice(0, 13), Date.parse(savedAt), JSON.stringify(invalid));
  db.exec('COMMIT');
  db.close();
  clock = target + HOUR;
  const candidates = await store.listForecasts({ city: 'aarhus', sources: ['yr'], targets: [target] });
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].savedAt, '2026-01-10T00:00:00.000Z');
  assert.deepEqual(candidates[0].points, [{ time: '2026-01-30T16:00:00+15:00', temperature: 7 }]);
  const { points } = await getHistoricalForecast('aarhus', { now: clock, history: store });
  assert.equal(points.find((point) => point.time === new Date(target).toISOString()).temperature, 7);
});

test('streams each source once and stops as soon as every target is resolved', async (t) => {
  const dir = path.resolve(`.env.historical-forecast-stream-${process.pid}`);
  await mkdir(dir, { recursive: true });
  t.after(() => rm(dir, { recursive: true, force: true }));
  let clock = Date.parse('2026-01-01T22:40:00Z');
  const store = createForecastHistory({ directory: dir, now: () => clock });
  await store.saveForecast({ city: 'aarhus', source: 'yr', points: [] });
  const db = new DatabaseSync(path.join(dir, 'history.sqlite'));
  const initial = JSON.parse(db.prepare('SELECT record FROM snapshots').get().record);
  initial.scanMarker = 'unneeded';
  db.prepare('UPDATE snapshots SET record = ?').run(JSON.stringify(initial));
  const insert = db.prepare('INSERT INTO snapshots VALUES (?, ?, ?, ?, ?, ?)');
  for (const [savedAt, pointTime, marker] of [
    ['2026-01-01T23:40:00.000Z', '2026-01-02T00:00:00Z', 'first'],
    ['2026-01-02T00:40:00.000Z', '2026-01-02T01:00:00Z', 'second'],
    ['2026-01-02T01:40:00.000Z', '2026-01-02T02:00:00Z', 'third']
  ]) {
    const record = { version: 1, type: 'forecast', city: 'aarhus', source: 'yr', savedAt,
      scanMarker: marker, points: [{ time: pointTime, temperature: 1 }] };
    insert.run('forecast', 'yr', 'aarhus', savedAt.slice(0, 13), Date.parse(savedAt), JSON.stringify(record));
  }
  const invalid = { version: 1, type: 'forecast', city: 'aarhus', source: 'yr',
    savedAt: '2026-01-02T01:50:00.000Z', scanMarker: 'invalid',
    sourceIssuedAt: 'invalid', points: [{ time: '2026-01-02T02:00:00Z', temperature: 9 }] };
  db.prepare('INSERT INTO snapshot_revisions VALUES (?, ?, ?, ?, ?, ?)')
    .run('forecast', 'yr', 'aarhus', '2026-01-02T01', Date.parse(invalid.savedAt), JSON.stringify(invalid));
  db.close();
  clock = Date.parse('2026-01-02T03:30:00Z');
  const parsed = [];
  const parse = JSON.parse;
  t.mock.method(JSON, 'parse', (text, ...args) => {
    const value = parse(text, ...args);
    if (value?.scanMarker) parsed.push(value.scanMarker);
    return value;
  });
  const targets = [0, 1, 2].map((hour) => Date.parse(`2026-01-02T0${hour}:00:00Z`));
  const results = await store.listForecasts({ city: 'aarhus', sources: ['yr', 'yr'], targets });
  assert.deepEqual(parsed, ['invalid', 'third', 'second', 'first']);
  assert.equal(results.length, 3);
  assert.ok(results.every((record) => record.points.length === 1));
});
