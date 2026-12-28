import assert from 'node:assert/strict';
import test from 'node:test';
import { cities } from '../src/lib/cities.js';
import { loadCityForecast, makeCityComparison } from '../src/lib/city-comparison.js';

const start = Date.parse('2026-12-20T12:00:00Z');
const point = (hours, temperature, precipitation = 0) => ({
  time: new Date(start + hours * 3_600_000).toISOString(),
  temperature, precipitation, windSpeed: 4, cloudCover: 60
});

test('loads only the existing MET forecast endpoint and preserves source timestamps and warnings', async () => {
  const controller = new AbortController();
  const calls = [];
  const result = await loadCityForecast(cities.hurghada, async (url, options) => {
    calls.push({ url, options });
    return Response.json({
      forecastAll: [point(0, 25)], forecastRetrievedAt: '2026-12-20T11:00:00Z',
      forecastUpdatedAt: '2026-12-20T10:00:00Z', historyError: 'Historik kunne ikke gemmes.'
    });
  }, controller.signal);
  assert.equal(calls[0].url, '/api/weather?city=hurghada&part=forecast');
  assert.equal(calls[0].options.signal, controller.signal);
  assert.equal(result.points[0].temperature, 25);
  assert.equal(result.retrievedAt, '2026-12-20T11:00:00Z');
  assert.equal(result.issuedAt, '2026-12-20T10:00:00Z');
  assert.match(result.historyError, /Historik/);
});

test('reports unavailable and malformed forecasts rather than displaying invented data', async () => {
  await assert.rejects(loadCityForecast(cities.aarhus, async () => new Response(null, { status: 502 })), /HTTP 502/);
  await assert.rejects(loadCityForecast(cities.aarhus, async () => Response.json({
    forecastAll: [{ time: 'invalid' }]
  })), /ingen gyldige tidspunkter/);
  await assert.rejects(loadCityForecast(cities.aarhus, async () => Response.json({
    forecastError: 'Kilden er utilgængelig.'
  })), /Kilden er utilgængelig/);
});

test('compares exact shared instants, preserves gaps and zeroes, and supports both periods', () => {
  const results = [
    { city: cities.aarhus, data: { points: [point(0, 1, 0), point(2, 3, 1), point(30, 7)] } },
    { city: cities.silkeborg, data: { points: [point(0, 0, 2), point(1, 2), point(2, 4)] } },
    { city: cities.hurghada, data: null, error: 'Utilgængelig' },
    { city: cities['playa-del-ingles'], data: { points: [point(0, 23)] } }
  ];
  const short = makeCityComparison(results, start + 30 * 60_000, 24);
  assert.deepEqual(short.sources.map(({ id }) => id), ['aarhus', 'silkeborg', 'playa-del-ingles']);
  assert.equal(short.domain.start, start);
  assert.equal(short.rows.length, 3);
  assert.equal(short.rows[0].values.aarhus.precipitation, 0);
  assert.equal(short.rows[0].values.silkeborg.temperature, 0);
  assert.equal(short.rows[1].values.aarhus, null);
  assert.equal(short.rows[0].average.temperature, null);
  const temperature = short.charts.find(({ key }) => key === 'temperature').graph;
  const aarhusLine = temperature.lines.find(({ id }) => id === 'aarhus');
  assert.equal((aarhusLine.path.match(/M/g) ?? []).length, 2);
  assert.deepEqual(short.charts.map(({ key }) => key), ['temperature', 'precipitation', 'windSpeed', 'cloudCover']);
  const extended = makeCityComparison(results, start, 48, ['silkeborg']);
  assert.deepEqual(extended.sources.map(({ id }) => id), ['aarhus', 'playa-del-ingles']);
  assert.ok(extended.rows.some((row) => row.values.aarhus?.temperature === 7));
});
