import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createForecastHistory, forecastHistory } from '../src/lib/server/forecast-history.js';
import { GET } from '../src/routes/api/historical-forecast/+server.js';

test('route validates city, serves archive only with no-store, and reports database errors', async (t) => {
  const now = Date.parse('2026-01-02T02:30:00Z');
  t.mock.method(Date, 'now', () => now);
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw new Error('Unexpected upstream call'); });
  const list = t.mock.method(forecastHistory, 'listForecasts', async () => []);
  const event = (query) => ({ url: new URL(`http://localhost/api/historical-forecast${query}`) });
  for (const query of ['?city=missing', '?city=aarhus&city=aarhus']) {
    const response = await GET(event(query));
    assert.equal(response.status, 400);
    assert.equal(response.headers.get('cache-control'), 'no-store');
  }
  assert.equal(list.mock.callCount(), 0);
  const response = await GET(event('?city=silkeborg'));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), { points: [] });
  assert.equal(list.mock.calls[0].arguments[0].city, 'silkeborg');
  assert.equal(fetch.mock.callCount(), 0);
  list.mock.mockImplementation(async () => { throw new Error('database unavailable'); });
  const log = t.mock.method(console, 'error', () => {});
  const failed = await GET(event('?city=aarhus'));
  assert.equal(failed.status, 500);
  assert.equal(failed.headers.get('cache-control'), 'no-store');
  assert.equal(log.mock.callCount(), 1);
});

test('route returns stored points without contacting upstream', async (t) => {
  const dir = path.resolve(`.env.historical-forecast-route-${process.pid}`);
  await mkdir(dir, { recursive: true });
  t.after(() => rm(dir, { recursive: true, force: true }));
  let now = Date.parse('2026-01-02T00:30:00Z');
  const store = createForecastHistory({ directory: dir, now: () => now });
  await store.saveForecast({ city: 'aarhus', source: 'yr', points: [{
    time: '2026-01-02T01:00:00Z', temperature: 0, precipitation: null
  }] });
  now = Date.parse('2026-01-02T02:30:00Z');
  t.mock.method(Date, 'now', () => now);
  t.mock.method(globalThis, 'fetch', () => { throw new Error('Unexpected upstream call'); });
  t.mock.method(forecastHistory, 'listForecasts', (query) => store.listForecasts(query));
  const response = await GET({ url: new URL('http://localhost/api/historical-forecast?city=aarhus') });
  assert.equal(response.status, 200);
  const { points } = await response.json();
  assert.equal(points.length, 1);
  assert.equal(points[0].time, '2026-01-02T01:00:00.000Z');
  assert.equal(points[0].temperature, 0);
  assert.equal(points[0].precipitation, null);
  assert.deepEqual(points[0].contributors.temperature, { count: 1, source: 'yr' });
  assert.equal(points[0].sourceTimes[0].savedAt, '2026-01-02T00:30:00.000Z');
  assert.equal(points[0].sourceTimes[0].temperature, 0);
  assert.equal(points[0].sourceTimes[0].precipitation, null);
  assert.equal(points[0].sourceTimes[0].windSpeed, null);
});

test('route logs and reports corrupt matching records instead of discarding them', async (t) => {
  const dir = path.resolve(`.env.historical-forecast-corrupt-${process.pid}`);
  await mkdir(dir, { recursive: true });
  t.after(() => rm(dir, { recursive: true, force: true }));
  let now = Date.parse('2026-01-02T00:30:00Z');
  const store = createForecastHistory({ directory: dir, now: () => now });
  await store.saveForecast({ city: 'aarhus', source: 'yr', points: [{
    time: '2026-01-02T01:00:00Z', temperature: 5
  }] });
  const db = new DatabaseSync(path.join(dir, 'history.sqlite'));
  const record = JSON.parse(db.prepare('SELECT record FROM snapshots').get().record);
  record.source = 'wrong';
  db.prepare('UPDATE snapshots SET record = ?').run(JSON.stringify(record));
  db.close();
  now = Date.parse('2026-01-02T02:30:00Z');
  t.mock.method(Date, 'now', () => now);
  t.mock.method(forecastHistory, 'listForecasts', (query) => store.listForecasts(query));
  const log = t.mock.method(console, 'error', () => {});
  const response = await GET({ url: new URL('http://localhost/api/historical-forecast?city=aarhus') });
  assert.equal(response.status, 500);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(log.mock.callCount(), 1);
  assert.match(String(log.mock.calls[0].arguments[1]), /Invalid forecast history snapshot/);
});
