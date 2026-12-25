import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';
import { buildDailyVisualOverview } from '../src/lib/daily-visual-overview.js';

const hour = 3_600_000;
const at = (value) => Date.parse(value);

test('groups forecast-only inputs by local date and leaves unavailable metrics missing', () => {
  const now = at('2026-12-31T23:30:00Z');
  const sources = [{
    id: 'met', averageGroup: 'met-norway', points: [
      { time: '2026-12-31T23:00:00Z', temperature: 0, precipitation: 0, windSpeed: 0, cloudCover: 5, windGust: 0 },
      { time: '2027-01-01T00:00:00Z', temperature: 2, precipitation: 1.2, windSpeed: 4, cloudCover: 80, windGust: 7 },
      { time: '2027-01-01T01:00:00Z', temperature: null, precipitation: null, windSpeed: null }
    ]
  }];

  const days = buildDailyVisualOverview(sources, now, 'Europe/Copenhagen', 2);
  assert.equal(days[0].date, '2027-01-01');
  assert.equal(days[0].label, 'I dag');
  assert.equal(days[0].forecastHours, 2);
  assert.deepEqual(days[0].temperature, { minimum: 0, maximum: 2, hours: 2 });
  assert.deepEqual(days[0].precipitation, { total: 1.2, hours: 2 });
  assert.deepEqual(days[0].wind, { mean: 2, hours: 2, maximumGust: 7 });
  assert.equal(days[0].sky.label, 'Noget prognosticeret skydække');
  assert.equal(days[1].date, '2027-01-02');
  assert.equal(days[1].temperature, null);
  assert.equal(days[1].precipitation, null);
  assert.equal(days[1].wind, null);
});

test('keeps zero values, uses available single-source values, and handles DST local days', () => {
  const now = at('2026-10-24T22:30:00Z');
  const sources = [{ id: 'met', points: Array.from({ length: 27 }, (_, index) => ({
    time: new Date(at('2026-10-24T22:00:00Z') + index * hour).toISOString(),
    temperature: index === 0 ? 0 : null,
    precipitation: index === 0 ? 0 : null,
    windSpeed: index === 0 ? 0 : null,
    cloudCover: index === 0 ? 0 : null
  })) }];
  const [today, tomorrow] = buildDailyVisualOverview(sources, now, 'Europe/Copenhagen', 2);
  assert.equal(today.date, '2026-10-25');
  assert.equal(today.temperature.minimum, 0);
  assert.equal(today.precipitation.total, 0);
  assert.equal(today.wind.mean, 0);
  assert.equal(today.sky.symbol, '☀');
  assert.equal(tomorrow.date, '2026-10-26');
  assert.equal(tomorrow.forecastHours, 0);
});

test('limits requested span and renders an empty summary without inventing values', () => {
  const days = buildDailyVisualOverview([], at('2026-05-01T12:00:00Z'), 'Europe/Copenhagen', 50);
  assert.equal(days.length, 10);
  assert.equal(days[0].sky.symbol, '—');
  assert.equal(days[0].temperature, null);
  assert.equal(days[0].precipitation, null);
  assert.equal(days[0].wind, null);
});

test('daily precipitation uses only MET next-hour amounts, not uncertain source intervals', () => {
  const now = at('2026-05-01T12:30:00Z');
  const time = '2026-05-01T12:00:00Z';
  const [day] = buildDailyVisualOverview([
    { id: 'yr', points: [{ time, precipitation: 9 }] },
    { id: 'met', duplicateOf: ['yr'], points: [{ time, precipitation: 9 }] },
    { id: 'dmi', points: [{ time, precipitation: 20 }] }
  ], now, 'Europe/Copenhagen', 1);
  assert.deepEqual(day.precipitation, { total: 9, hours: 1 });
  const [withoutMet] = buildDailyVisualOverview([
    { id: 'yr', points: [{ time, precipitation: 9 }] }
  ], now, 'Europe/Copenhagen', 1);
  assert.equal(withoutMet.precipitation, null);
});

test('daily cards select one of seven local days and keep unavailable forecasts explicit', async () => {
  const filename = new URL('../src/lib/DailyVisualOverview.svelte', import.meta.url);
  const source = await readFile(filename, 'utf8');
  let code = compile(source, { generate: 'server', filename: 'DailyVisualOverview.svelte' }).js.code;
  code = code.replace(/from '(\.\/[^']+\.js)'/g, (_, specifier) => `from '${new URL(specifier, filename).href}'`);
  code = code.replace(/from '(svelte(?:\/[^']+)?)'/g, (_, specifier) => `from '${import.meta.resolve(specifier)}'`);
  const { default: DailyVisualOverview } = await import(`data:text/javascript,${encodeURIComponent(code)}`);
  const days = buildDailyVisualOverview([], Date.now(), 'Europe/Copenhagen', 7);
  const body = render(DailyVisualOverview, {
    props: { city: { name: 'Aarhus', timeZone: 'Europe/Copenhagen' }, sources: [], selectedDate: days[1].date }
  }).body;
  assert.equal((body.match(/aria-controls="single-model-meteogram"/g) ?? []).length, 7);
  assert.equal((body.match(/aria-pressed="true"/g) ?? []).length, 1);
  assert.match(body, /Ingen timeprognose tilgængelig/);
});
