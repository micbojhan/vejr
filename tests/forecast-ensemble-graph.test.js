import assert from 'node:assert/strict';
import test from 'node:test';
import { combineForecasts, ensembleTemperatureSegments, makeForecastGraph } from '../src/lib/forecast-comparison.js';

const HOUR = 3_600_000;
const start = Date.parse('2026-12-25T00:00:00Z');
const domain = { start, end: start + 12 * HOUR };
const point = (hour, temperature = 10, temperatureSpread = 2) => ({
  time: new Date(start + hour * HOUR).toISOString(), temperature, temperatureSpread
});
const source = (points) => ({ id: 'gefs-ensemble', label: 'GEFS', color: '#f5cb5c', points });

test('uses only unique, genuine future hourly GEFS means and spreads without bridging gaps', () => {
  const points = [
    point(0), point(1), point(2, 0, 0), point(3, 10, null),
    point(4), point(5), point(7), point(8),
    point(9), { ...point(9), time: '2026-12-25T10:00:00+01:00' },
    point(10, 10, -1), point(11, 10, 3), point(12),
    { ...point(6), time: '2026-12-25T06:00:00' },
    { ...point(6), time: '2026-12-25T06:30:00Z' }
  ];
  const segments = ensembleTemperatureSegments([
    { id: 'gfs', points: [point(6)] }, source(points)
  ], domain, start + HOUR);
  assert.deepEqual(segments.map((segment) => segment.map((item) => item.time)), [
    [start + HOUR, start + 2 * HOUR],
    [start + 4 * HOUR, start + 5 * HOUR],
    [start + 7 * HOUR, start + 8 * HOUR]
  ]);
  assert.deepEqual(segments[0].map(({ low, high }) => [low, high]), [[8, 12], [0, 0]]);
  assert.deepEqual(ensembleTemperatureSegments([source([point(1), point(3)])], domain, start), []);
  assert.deepEqual(ensembleTemperatureSegments([source([point(1, 2, null), point(2, 2, null)])], domain, start), []);
  assert.deepEqual(ensembleTemperatureSegments([{ id: 'gfs', points }], domain, start), []);
});

test('temperature graph scales to spread bounds and draws separate closed bands without changing other metrics', () => {
  const gefs = source([point(1, 10, 8), point(2, 11, 8), point(4, 12, 1), point(5, 13, 1)]);
  const rows = combineForecasts([gefs], start, domain.end, domain.start);
  const segments = ensembleTemperatureSegments([gefs], domain, start);
  const graph = makeForecastGraph(rows, [gefs], 'temperature', domain, { spreadSegments: segments });
  assert.equal(graph.spreadPaths.length, 2);
  assert.match(graph.spreadPaths[0], /^M135\.00,[\d.]+ L210\.00,[\d.]+ L210\.00,[\d.]+ L135\.00,[\d.]+ Z$/);
  assert.ok(graph.ticks[0].value > 19);
  assert.ok(graph.ticks.at(-1).value < 2);
  assert.equal(graph.lines.find((line) => line.id === 'gefs-ensemble').points.length, 4);
  assert.deepEqual(makeForecastGraph(rows, [gefs], 'temperature', domain).spreadPaths, []);
  const rainSource = { ...gefs, points: gefs.points.map((item) => ({ ...item, precipitation: 1 })) };
  const rainRows = combineForecasts([rainSource], start, domain.end, domain.start);
  assert.deepEqual(makeForecastGraph(rainRows, [rainSource], 'precipitation', domain, { spreadSegments: segments }).spreadPaths, []);
});
