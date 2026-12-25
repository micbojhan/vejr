import assert from 'node:assert/strict';
import test from 'node:test';
import { combineForecasts, createForecastSources } from '../src/lib/forecast-comparison.js';
import { buildHourlyOverview, mergeHistoricalForecasts } from '../src/lib/hourly-overview.js';

const hour = 3_600_000;
const point = (from, value, created, duration = hour) => ({
  from, to: new Date(Date.parse(from) + duration).toISOString(), value, created
});
const climate = (temperature = [], precipitation = []) => ({
  mean_temp: { data: { points: temperature } },
  acc_precip: { data: { points: precipitation } }
});

test('forecast includes the current hour and both local days, including more than 24 hours', () => {
  const now = Date.parse('2026-12-31T00:30:00Z');
  const start = Date.parse('2026-12-30T23:00:00Z');
  const points = Array.from({ length: 50 }, (_, index) => ({
    time: new Date(start + index * hour).toISOString(), temperature: index
  }));
  const sources = createForecastSources({ metForecast: points });
  const { forecast } = buildHourlyOverview(sources, null, now);
  assert.equal(combineForecasts(sources, now).length, 24);
  assert.equal(forecast.length, 47);
  assert.equal(forecast[0].time, '2026-12-31T00:00:00.000Z');
  assert.equal(forecast.at(-1).time, '2027-01-01T22:00:00.000Z');
});

test('forecast uses comparison averages and duplicate rules, and labels single contributors', () => {
  const time = '2026-12-19T14:00:00Z';
  const sources = createForecastSources({
    yrForecast: [{ time, temperature: 4, precipitation: 0, humidity: 0, pressure: 1000 }],
    metForecast: [{ time, temperature: 4, precipitation: 1, humidity: 0, windGust: 0, precipitationProbability: 25 }],
    metModelForecast: [{ time, temperature: 4, precipitation: 1, apparentTemperature: -2 }],
    iconForecast: [{ time, temperature: 10, precipitation: 2, windSpeed: 3, cloudCover: 50, pressure: 1010,
      windGust: 99, precipitationProbability: 99 }],
    dmiForecast: [{ time, temperature: 8 }],
    dmiModelForecast: [{ time, temperature: 8, windSpeed: 5 }]
  });
  const [comparison] = combineForecasts(sources, Date.parse(time));
  const [row] = buildHourlyOverview(sources, null, Date.parse(time)).forecast;
  assert.deepEqual(row, {
    time: '2026-12-19T14:00:00.000Z',
    temperature: comparison.average.temperature, apparentTemperature: -2,
    precipitation: comparison.average.precipitation, windSpeed: 4, cloudCover: 50,
    humidity: 0, pressure: 1005, precipitationProbability: 25, windGust: 0, kind: 'forecast',
    contributors: {
      temperature: { count: 3, modelCount: 3, source: null, value: comparison.average.temperature, group: null },
      apparentTemperature: { count: 1, modelCount: 1, source: 'met-model', value: -2, group: 'met-norway' },
      precipitation: { count: 2, modelCount: 3, source: null, value: 1.25, group: null },
      windSpeed: { count: 2, modelCount: 2, source: null, value: 4, group: null },
      cloudCover: { count: 1, modelCount: 1, source: 'icon', value: 50, group: 'dwd' },
      humidity: { count: 1, modelCount: 1, source: 'yr', value: 0, group: 'met-norway' },
      pressure: { count: 2, modelCount: 2, source: null, value: 1005, group: null }
    }
  });
});

test('missing forecast fields remain null and MET-only fields never fall back to another source', () => {
  const time = '2026-12-19T14:00:00Z';
  const sources = [
    { id: 'met', points: [{ time, temperature: 2, windGust: NaN, precipitationProbability: null }] },
    { id: 'icon', points: [{ time, temperature: 2, windGust: 8, precipitationProbability: 50 }] }
  ];
  const [row] = buildHourlyOverview(sources, undefined, Date.parse(time)).forecast;
  assert.equal(row.temperature, 2);
  assert.deepEqual(row.contributors.temperature, {
    count: 2, modelCount: 2, source: null, value: 2, group: null
  });
  assert.equal(row.precipitation, null);
  assert.deepEqual(row.contributors.precipitation, {
    count: 0, modelCount: 0, source: null, value: null, group: null
  });
  assert.equal(row.windGust, null);
  assert.equal(row.precipitationProbability, null);
  assert.deepEqual(buildHourlyOverview([], null, Date.parse(time)), { actual: [], forecast: [] });
  const withoutMet = buildHourlyOverview(sources.slice(1), null, Date.parse(time)).forecast[0];
  assert.equal(withoutMet.windGust, null);
  assert.equal(withoutMet.precipitationProbability, null);
});

test('actual intervals merge independently, preserve zero and gaps, and choose latest valid revisions', () => {
  const now = Date.parse('2026-12-19T14:30:00Z');
  const data = climate([
    point('2026-12-19T11:00:00Z', 1, '2026-12-19T12:05:00Z'),
    point('2026-12-19T11:00:00Z', 4, '2026-12-19T12:07:00Z'),
    point('2026-12-19T11:00:00Z', 9, 'bad'),
    point('2026-12-19T13:00:00Z', 0),
    point('2026-12-19T14:00:00Z', 7),
    point('2026-12-19T12:00:00Z', 8, undefined, 2 * hour),
    point('2026-12-18T22:00:00Z', 9),
    point('2026-12-19T10:00:00Z', null)
  ], [
    point('2026-12-19T11:00:00Z', 0),
    point('2026-12-19T12:00:00Z', 2, '2026-12-19T13:10:00Z'),
    point('2026-12-19T12:00:00Z', 1, '2026-12-19T13:05:00Z')
  ]);
  assert.deepEqual(buildHourlyOverview([], data, now).actual, [
    { time: '2026-12-19T11:00:00.000Z', temperature: 4, precipitation: 0,
      windSpeed: null, windGust: null, precipitationProbability: null, kind: 'actual' },
    { time: '2026-12-19T12:00:00.000Z', temperature: null, precipitation: 2,
      windSpeed: null, windGust: null, precipitationProbability: null, kind: 'actual' },
    { time: '2026-12-19T13:00:00.000Z', temperature: 0, precipitation: null,
      windSpeed: null, windGust: null, precipitationProbability: null, kind: 'actual' }
  ]);
});

test('DST repeated hours remain separate one-hour UTC intervals with separate future points', () => {
  const now = Date.parse('2026-10-25T01:30:00Z');
  const first = '2026-10-25T00:00:00Z';
  const second = '2026-10-25T01:00:00Z';
  const third = '2026-10-25T02:00:00Z';
  const result = buildHourlyOverview([{ id: 'met', points: [
    { time: first, temperature: 1 }, { time: second, temperature: 2 }, { time: third, temperature: 3 }
  ] }], climate([point(first, 1), point(second, 2)]), now);
  assert.deepEqual(result.actual.map(({ time }) => time), ['2026-10-25T00:00:00.000Z']);
  assert.deepEqual(result.forecast.map(({ time }) => time), [
    '2026-10-25T01:00:00.000Z', '2026-10-25T02:00:00.000Z'
  ]);
  const later = buildHourlyOverview([], climate([point(first, 1), point(second, 2)]), Date.parse('2026-10-25T02:30:00Z'));
  assert.deepEqual(later.actual.map(({ temperature }) => temperature), [1, 2]);
});

test('local two-day forecast spans the shortened and lengthened DST days', () => {
  for (const [start, count] of [['2026-03-28T23:00:00Z', 47], ['2026-10-24T22:00:00Z', 49]]) {
    const now = Date.parse(start);
    const points = Array.from({ length: 51 }, (_, index) => ({
      time: new Date(now + index * hour).toISOString(), temperature: index
    }));
    const { forecast } = buildHourlyOverview([{ id: 'met', points }], null, now);
    assert.equal(forecast.length, count);
    assert.equal(Date.parse(forecast.at(-1).time), now + (count - 1) * hour);
  }
});

test('actual data can have only one climate parameter and uses local midnight', () => {
  const data = { acc_precip: { data: { points: [
    point('2026-12-31T22:00:00Z', 1),
    point('2026-12-31T23:00:00Z', 0)
  ] } } };
  const { actual } = buildHourlyOverview([], data, Date.parse('2027-01-01T01:00:00Z'));
  assert.equal(actual.length, 1);
  assert.equal(actual[0].time, '2026-12-31T23:00:00.000Z');
  assert.equal(actual[0].precipitation, 0);
  assert.equal(actual[0].temperature, null);
  assert.deepEqual(buildHourlyOverview([], { mean_temp: { error: 'unavailable' } }).actual, []);
});

test('hourly wind from DMI municipality data is an actual interval value', () => {
  const data = { mean_wind_speed: { data: { points: [
    point('2026-12-19T13:00:00Z', 0),
    point('2026-12-19T14:00:00Z', 4)
  ] } } };
  const { actual } = buildHourlyOverview([], data, Date.parse('2026-12-19T14:30:00Z'));
  assert.equal(actual.length, 1);
  assert.equal(actual[0].windSpeed, 0);
  assert.equal(actual[0].temperature, null);
});

test('matches saved forecasts to actual instants and keeps forecast-only past hours', () => {
  const actual = [{ time: '2026-10-25T00:00:00.000Z', kind: 'actual', temperature: 0 }];
  const historical = [
    { time: '2026-10-25T01:00:00.000Z', temperature: 2 },
    { time: '2026-10-25T00:00:00Z', temperature: 1 }
  ];
  const merged = mergeHistoricalForecasts(actual, historical);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].temperature, 0);
  assert.equal(merged[0].historical.temperature, 1);
  assert.equal(merged[1].actualMissing, true);
  assert.equal(merged[1].temperature, null);
  assert.equal(merged[1].historical.temperature, 2);
  assert.equal(Object.hasOwn(actual[0], 'historical'), false);
  assert.deepEqual(mergeHistoricalForecasts(actual, []), actual);
});
