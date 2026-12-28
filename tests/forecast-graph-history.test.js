import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createForecastHistory, forecastHistory } from '../src/lib/server/forecast-history.js';
import { getForecastGraphHistory } from '../src/lib/server/forecast-graph-history.js';
import { GET } from '../src/routes/api/forecast-graph-history/+server.js';
import { LONG_GRAPH_HISTORY_HOURS } from '../src/lib/graph-history-range.js';

const HOUR = 3_600_000;

test('reads per-source historical forecasts, preserving gaps, fields and strict time boundaries', async (t) => {
  const dir = path.resolve(`.env.forecast-graph-history-test-${process.pid}`);
  await mkdir(dir, { recursive: true });
  t.after(() => rm(dir, { recursive: true, force: true }));
  let clock = Date.parse('2026-01-01T22:30:00Z');
  const store = createForecastHistory({ directory: dir, now: () => clock });
  const target = '2026-01-02T01:00:00Z';
  const future = '2026-01-02T02:00:00Z';
  const oldest = '2026-01-01T14:00:00Z';
  await store.saveForecast({ city: 'aarhus', source: 'yr', points: [
    { time: target, temperature: 2, precipitation: 4 }
  ] });
  clock = Date.parse('2026-01-01T23:10:00Z');
  await store.saveForecast({ city: 'aarhus', source: 'yr', points: [
    { time: target, temperature: 0, apparentTemperature: -1, windSpeed: 3,
      cloudCover: 80, humidity: 90, pressure: 1012 },
    { time: future, temperature: 99 },
    { time: oldest, temperature: 999 }
  ] });
  await store.saveForecast({ city: 'aarhus', source: 'met', points: [
    { time: target, temperature: 0, windSpeed: 3 }
  ] });
  await store.saveForecast({ city: 'aarhus', source: 'ecmwf', sourceRetrievedAt: '2026-01-01T23:00:00Z',
    points: [{ time: target, temperature: 5 }] });
  await store.saveForecast({ city: 'aarhus', source: 'meteofrance', sourceRetrievedAt: '2026-01-01T23:00:00Z',
    points: [{ time: target, temperature: 6 }] });
  await store.saveForecast({ city: 'aarhus', source: 'chmi', sourceRetrievedAt: '2026-01-01T23:00:00Z',
    points: [{ time: target, temperature: 7 }] });
  await store.saveForecast({ city: 'aarhus', source: 'gfs', points: [{ time: target, temperature: 8 }] });
  await store.saveForecast({ city: 'aarhus', source: 'gem', points: [{ time: target, temperature: 9 }] });
  await store.saveForecast({ city: 'aarhus', source: 'jma', points: [{ time: target, temperature: 10 }] });
  await store.saveForecast({ city: 'aarhus', source: 'cma', points: [{ time: target, temperature: 11 }] });
  await store.saveForecast({ city: 'aarhus', source: 'dmi', points: [
    { time: target, temperature: 6 }, { time: future, temperature: 7 }
  ] });
  await store.saveForecast({ city: 'silkeborg', source: 'icon', points: [{ time: target, temperature: 999 }] });
  clock = Date.parse('2026-01-02T00:10:00Z');
  await store.saveForecast({ city: 'aarhus', source: 'dmi', sourceIssuedAt: '2026-01-02T01:00:00Z',
    points: [{ time: target, temperature: 999 }] });
  await store.saveForecast({ city: 'aarhus', source: 'icon',
    points: [{ time: target, temperature: 999 }, { time: target, temperature: 998 }] });
  clock = Date.parse(target);
  await store.saveForecast({ city: 'aarhus', source: 'yr', points: [
    { time: target, temperature: 999 }, { time: future, temperature: 77 }
  ] });
  await store.saveForecast({ city: 'aarhus', source: 'dmi', sourceIssuedAt: '2026-01-02T02:00:00Z',
    points: [{ time: future, temperature: 999 }] });
  clock = Date.parse(future) - 1;
  await store.saveForecast({ city: 'aarhus', source: 'ukmo', sourceRetrievedAt: '2026-01-02T01:59:59.999Z',
    points: [{ time: future, temperature: 0 }] });
  clock = Date.parse(future);
  await store.saveForecast({ city: 'aarhus', source: 'yr', points: [{ time: future, temperature: 999 }] });
  clock += 1;
  await store.saveForecast({ city: 'aarhus', source: 'met', points: [{ time: future, temperature: 999 }] });
  clock = Date.parse('2026-01-02T02:30:00Z');

  const result = await getForecastGraphHistory('aarhus', { now: clock, history: store });
  assert.equal(result.start, '2026-01-01T14:00:00.000Z');
  assert.equal(result.end, '2026-01-02T03:00:00.000Z');
  assert.equal(result.points.length, 13);
  assert.equal(result.points[0].values.yr, null);
  assert.equal(result.points.at(-2).time, '2026-01-02T01:00:00.000Z');
  const values = result.points.at(-2).values;
  assert.deepEqual(values.yr.metrics, { temperature: 0, apparentTemperature: -1, precipitation: null,
    windSpeed: 3, cloudCover: 80, humidity: 90, pressure: 1012 });
  assert.equal(values.yr.savedAt, '2026-01-01T23:10:00.000Z');
  assert.equal(values.met.metrics.temperature, 0);
  assert.equal(values.met.metrics.windSpeed, 3);
  assert.equal(values.ecmwf.metrics.temperature, 5);
  assert.equal(values.ecmwf.sourceRetrievedAt, '2026-01-01T23:00:00Z');
  assert.equal(values.meteofrance.metrics.temperature, 6);
  assert.equal(values.chmi.metrics.temperature, 7);
  assert.equal(values.gfs.metrics.temperature, 8);
  assert.equal(values.gem.metrics.temperature, 9);
  assert.equal(values.jma.metrics.temperature, 10);
  assert.equal(values.cma.metrics.temperature, 11);
  assert.equal(values.dmi.metrics.temperature, 6);
  assert.equal(values.icon, null);
  assert.equal(values.knmi, null);
  assert.equal(result.metrics.length, 7);
  assert.ok(result.sources.some((source) => source.id === 'gefs-ensemble'));
  const current = result.points.at(-1);
  assert.equal(current.time, '2026-01-02T02:00:00.000Z');
  assert.equal(current.values.yr.metrics.temperature, 77);
  assert.equal(current.values.yr.savedAt, '2026-01-02T01:00:00.000Z');
  assert.equal(current.values.ukmo.metrics.temperature, 0);
  assert.equal(current.values.dmi.metrics.temperature, 7);
  assert.equal(current.values.met, null);

  t.mock.method(Date, 'now', () => clock);
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw new Error('Unexpected upstream call'); });
  t.mock.method(forecastHistory, 'listForecasts', (query) => store.listForecasts(query));
  const response = await GET({ url: new URL('http://localhost/api/forecast-graph-history') });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), result);
  assert.equal(fetch.mock.callCount(), 0);
});

test('current-hour archive read enforces the real retention cutoff and strict boundary', async (t) => {
  const dir = path.resolve(`.env.forecast-graph-cutoff-test-${process.pid}`);
  await mkdir(dir, { recursive: true });
  t.after(() => rm(dir, { recursive: true, force: true }));
  const now = Date.parse('2026-02-01T02:30:00Z');
  const target = Date.parse('2026-02-01T02:00:00Z');
  const cutoff = now - 30 * 24 * HOUR;
  let clock = cutoff - 1;
  const store = createForecastHistory({ directory: dir, now: () => clock });
  const point = { time: new Date(target).toISOString(), temperature: 1 };
  await store.saveForecast({ city: 'aarhus', source: 'met', points: [point] });
  clock = cutoff;
  await store.saveForecast({ city: 'aarhus', source: 'yr', points: [point] });
  clock = cutoff + 1;
  await store.saveForecast({ city: 'aarhus', source: 'ukmo', points: [point] });
  clock = now;
  const result = await store.listForecasts({
    city: 'aarhus', sources: ['yr', 'met', 'ukmo'], targets: [target], includeCurrentHour: true
  });
  assert.deepEqual(result.map((snapshot) => snapshot.source), ['yr', 'ukmo']);
});

test('archive opt-in permits only the current hour and never uses snapshots at or after its start', async (t) => {
  const dir = path.resolve(`.env.forecast-graph-opt-in-test-${process.pid}`);
  await mkdir(dir, { recursive: true });
  t.after(() => rm(dir, { recursive: true, force: true }));
  const target = Date.parse('2026-02-01T02:00:00Z');
  let clock = target - 1;
  const store = createForecastHistory({ directory: dir, now: () => clock });
  const point = { time: new Date(target).toISOString(), temperature: 1 };
  await store.saveForecast({ city: 'aarhus', source: 'yr', points: [point] });
  clock = target;
  await store.saveForecast({ city: 'aarhus', source: 'met', points: [point] });
  clock = target + 1;
  await store.saveForecast({ city: 'aarhus', source: 'dmi', points: [point] });
  const query = { city: 'aarhus', sources: ['yr', 'met', 'dmi'], targets: [target] };
  for (const time of [target, target + 30 * 60_000, target + HOUR - 1]) {
    clock = time;
    await assert.rejects(store.listForecasts(query), /time/);
    await assert.rejects(store.listForecasts({ ...query, includeCurrentHour: false }), /time/);
    await assert.rejects(store.listForecasts({ ...query, includeCurrentHour: 'true' }), /time/);
    const records = await store.listForecasts({ ...query, includeCurrentHour: true });
    assert.deepEqual(records.map(({ source }) => source), ['yr']);
    await assert.rejects(store.listForecasts({
      ...query, targets: [target, target + HOUR], includeCurrentHour: true
    }), /time/);
  }
  clock = target - 1;
  await assert.rejects(store.listForecasts({ ...query, includeCurrentHour: true }), /time/);
  clock = target + HOUR;
  assert.deepEqual((await store.listForecasts(query)).map(({ source }) => source), ['yr']);
});

test('the current point moves only at the hour boundary', async () => {
  const boundary = Date.parse('2026-01-02T02:00:00Z');
  const seen = [];
  const history = { listForecasts: async ({ targets, includeCurrentHour }) => {
    assert.equal(includeCurrentHour, true);
    seen.push(targets.at(-1));
    return [];
  } };
  for (const now of [boundary - 1, boundary, boundary + 1]) {
    const result = await getForecastGraphHistory('aarhus', { now, history });
    assert.equal(Date.parse(result.points.at(-1).time), Math.floor(now / HOUR) * HOUR);
    assert.equal(Date.parse(result.end), Math.floor(now / HOUR) * HOUR + HOUR);
  }
  assert.deepEqual(seen, [boundary - HOUR, boundary, boundary]);
});

test('extended history returns archived forecasts up to 50 hours back without lookahead', async (t) => {
  const dir = path.resolve(`.env.forecast-graph-extended-test-${process.pid}`);
  await mkdir(dir, { recursive: true });
  t.after(() => rm(dir, { recursive: true, force: true }));
  const now = Date.parse('2026-10-25T22:30:00Z');
  const target = Math.floor(now / HOUR) * HOUR - 49 * HOUR;
  let clock = target - HOUR;
  const store = createForecastHistory({ directory: dir, now: () => clock });
  await store.saveForecast({ city: 'aarhus', source: 'yr', points: [
    { time: new Date(target).toISOString(), temperature: 4 }
  ] });
  clock = target;
  await store.saveForecast({ city: 'aarhus', source: 'yr', points: [
    { time: new Date(target).toISOString(), temperature: 99 }
  ] });
  clock = now;
  const result = await getForecastGraphHistory('aarhus', { now, history: store, hours: 50 });
  assert.equal(result.points.length, 51);
  assert.equal(result.points[1].values.yr.metrics.temperature, 4);
  assert.equal(Date.parse(result.start), Math.floor(now / HOUR) * HOUR - 50 * HOUR);
  await assert.rejects(getForecastGraphHistory('aarhus', { now, history: store, hours: 100 }), /range/);
});

test('long history reads a month of SQLite targets including old forecasts without lookahead', async (t) => {
  const dir = path.resolve(`.env.forecast-graph-long-test-${process.pid}`);
  await mkdir(dir, { recursive: true });
  t.after(() => rm(dir, { recursive: true, force: true }));
  const now = Date.parse('2026-10-25T22:30:00Z');
  const end = Math.floor(now / HOUR) * HOUR;
  const targets = Array.from({ length: LONG_GRAPH_HISTORY_HOURS + 1 },
    (_, i) => end - (LONG_GRAPH_HISTORY_HOURS - i) * HOUR);
  const firstRetained = targets.findIndex((target) => target - HOUR >= now - 30 * 24 * HOUR);
  let clock = targets[firstRetained] - HOUR;
  const store = createForecastHistory({ directory: dir, now: () => clock });
  await store.saveForecast({ city: 'aarhus', source: 'yr', points: targets.map((time, i) =>
    ({ time: new Date(time).toISOString(), temperature: i })) });
  clock = targets[firstRetained];
  await store.saveForecast({ city: 'aarhus', source: 'yr', points: [
    { time: new Date(targets[firstRetained]).toISOString(), temperature: 999 }
  ] });
  clock = now;
  const query = { city: 'aarhus', sources: ['yr'], targets, includeCurrentHour: true };
  assert.equal((await store.listForecasts(query)).length, targets.length - firstRetained);
  await assert.rejects(store.listForecasts({ ...query, targets: [targets[0] - HOUR, ...targets] }), /time/);
  const result = await getForecastGraphHistory('aarhus', { now, history: store, hours: LONG_GRAPH_HISTORY_HOURS });
  assert.equal(result.points.length, LONG_GRAPH_HISTORY_HOURS + 1);
  assert.equal(result.points[firstRetained - 1].values.yr, null);
  assert.equal(result.points[firstRetained].values.yr.metrics.temperature, firstRetained);
  assert.equal(result.points.at(-1).values.yr.metrics.temperature, LONG_GRAPH_HISTORY_HOURS);
  t.mock.method(Date, 'now', () => now);
  t.mock.method(forecastHistory, 'listForecasts', (args) => store.listForecasts(args));
  const response = await GET({ url: new URL(`http://localhost/api/forecast-graph-history?hours=${LONG_GRAPH_HISTORY_HOURS}`) });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), result);
});

test('rejects lookahead and malformed timestamps and selects the newest eligible snapshot', async () => {
  const target = Date.parse('2026-01-02T01:00:00Z');
  const point = { time: new Date(target).toISOString(), temperature: 1 };
  const base = { source: 'yr', savedAt: '2026-01-02T00:00:00Z', points: [point] };
  const snapshots = [
    { ...base, savedAt: '2026-01-02T01:00:00Z', points: [{ ...point, temperature: 99 }] },
    { ...base, savedAt: '2026-01-02T00:50:00Z', sourceRetrievedAt: '2026-01-02T00:51:00Z' },
    { ...base, savedAt: '2026-01-02T00:40:00Z', sourceIssuedAt: '2026-01-02T01:00:00Z' },
    { ...base, savedAt: '2026-01-02T00:30:00Z', sourceIssuedAt: '2026-01-02T00:00:00' },
    { ...base, savedAt: '2026-01-02T00:20:00Z', points: [point, point] },
    base,
    { ...base, savedAt: '2026-01-02T00:10:00Z', points: [{ ...point, temperature: 5 }] },
    { ...base, source: 'met', points: [{ ...point, time: '2026-01-02T01:00:00' }] }
  ];
  const history = { listForecasts: async () => snapshots };
  const result = await getForecastGraphHistory('aarhus', { now: target, history });
  assert.equal(result.points.at(-1).values.yr.metrics.temperature, 5);
  assert.equal(result.points.at(-1).values.met, null);
});

test('returns twelve completed hours and the current hour across midnight and DST', async () => {
  for (const [city, now, zone] of [
    ['aarhus', '2026-03-29T04:30:00Z', 'Europe/Copenhagen'],
    ['aarhus', '2026-10-25T04:30:00Z', 'Europe/Copenhagen'],
    ['hurghada', '2026-01-02T01:30:00Z', 'Africa/Cairo']
  ]) {
    let query;
    const history = { listForecasts: async (args) => { query = args; return []; } };
    const current = Date.parse(now);
    const result = await getForecastGraphHistory(city, { now: current, history });
    const end = Math.floor(current / HOUR) * HOUR;
    assert.equal(result.timeZone, zone);
    assert.equal(result.points.length, 13);
    assert.equal(query.city, city);
    assert.equal(query.includeCurrentHour, true);
    assert.deepEqual(query.targets, Array.from({ length: 13 }, (_, i) => end - (12 - i) * HOUR));
    assert.deepEqual(result.points.map((point) => Date.parse(point.time)), query.targets);
    assert.ok(result.points.every((point) => Object.values(point.values).every((value) => value === null)));
  }
});

test('long range covers the tenth previous local day across both DST transitions', async () => {
  const history = { listForecasts: async () => [] };
  for (const [clock, tenthDayMidnight] of [
    ['2026-04-07T21:59:00Z', '2026-03-27T23:00:00Z'],
    ['2026-11-03T22:59:00Z', '2026-10-23T22:00:00Z']
  ]) {
    const result = await getForecastGraphHistory('aarhus', {
      now: Date.parse(clock), history, hours: LONG_GRAPH_HISTORY_HOURS
    });
    assert.ok(Date.parse(result.start) <= Date.parse(tenthDayMidnight));
  }
  for (const hours of [265, 267, '266']) {
    await assert.rejects(getForecastGraphHistory('aarhus', { history, hours }), /range/);
  }
});

test('route validates city, does not call upstream and reports archive errors', async (t) => {
  t.mock.method(Date, 'now', () => Date.parse('2026-01-02T02:30:00Z'));
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw new Error('Unexpected upstream call'); });
  const list = t.mock.method(forecastHistory, 'listForecasts', async () => []);
  const request = (query) => GET({ url: new URL(`http://localhost/api/forecast-graph-history${query}`) });
  for (const query of ['?city=missing', '?city=aarhus&city=aarhus', '?hours=49', '?hours=265',
    '?hours=267', '?hours=0266', '?hours=266.0', '?hours=266&hours=266', '?hours=50&hours=12']) {
    const response = await request(query);
    assert.equal(response.status, 400);
    assert.equal(response.headers.get('cache-control'), 'no-store');
  }
  assert.equal(list.mock.callCount(), 0);
  const response = await request('?city=hurghada');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal((await response.json()).city, 'hurghada');
  const extended = await request('?hours=50');
  assert.equal((await extended.json()).points.length, 51);
  assert.equal(fetch.mock.callCount(), 0);
  list.mock.mockImplementation(async () => { throw new Error('database unavailable'); });
  t.mock.method(console, 'error', () => {});
  const failed = await request('');
  assert.equal(failed.status, 500);
  assert.equal(failed.headers.get('cache-control'), 'no-store');
});

test('route reports corrupt snapshots for the current hour', async (t) => {
  const dir = path.resolve(`.env.forecast-graph-corrupt-test-${process.pid}`);
  await mkdir(dir, { recursive: true });
  t.after(() => rm(dir, { recursive: true, force: true }));
  let clock = Date.parse('2026-02-01T01:30:00Z');
  const store = createForecastHistory({ directory: dir, now: () => clock });
  await store.saveForecast({ city: 'aarhus', source: 'yr', points: [
    { time: '2026-02-01T02:00:00Z', temperature: 1 }
  ] });
  const db = new DatabaseSync(path.join(dir, 'history.sqlite'));
  const record = JSON.parse(db.prepare('SELECT record FROM snapshots').get().record);
  record.source = 'wrong';
  db.prepare('UPDATE snapshots SET record = ?').run(JSON.stringify(record));
  db.close();
  clock = Date.parse('2026-02-01T02:30:00Z');
  t.mock.method(Date, 'now', () => clock);
  t.mock.method(forecastHistory, 'listForecasts', (query) => store.listForecasts(query));
  const log = t.mock.method(console, 'error', () => {});
  const response = await GET({ url: new URL('http://localhost/api/forecast-graph-history') });
  assert.equal(response.status, 500);
  assert.match(String(log.mock.calls[0].arguments[1]), /Invalid forecast history snapshot/);
});
