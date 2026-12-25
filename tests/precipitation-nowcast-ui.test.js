import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';

const filename = new URL('../src/lib/PrecipitationNowcast.svelte', import.meta.url);
const source = await readFile(filename, 'utf8');
let code = compile(source, { generate: 'server', filename: 'PrecipitationNowcast.svelte' }).js.code;
code = code.replace("import { dev } from '$app/environment';", 'const dev = true;');
code = code.replace(/from '(\.\/[^']+\.js)'/g, (_, specifier) =>
  `from '${new URL(specifier, filename).href}'`);
code = code.replace(/from '(svelte(?:\/[^']+)?)'/g, (_, specifier) =>
  `from '${import.meta.resolve(specifier)}'`);
const { default: PrecipitationNowcast, validRadarNowcast } = await import(`data:text/javascript,${encodeURIComponent(code)}`);

const now = Date.parse('2026-12-19T13:00:00Z');
const capturedAt = new Date(now).toISOString();
const observation = {
  time: now - 5 * 60_000, capturedAt, kind: 'observation',
  url: `/api/dmi-radar-frames/${now - 5 * 60_000}`
};
const forecast = {
  time: now + 5 * 60_000, referenceTime: now - 5 * 60_000,
  capturedAt, kind: 'forecast',
  url: `/api/dmi-radar-frames/forecast-${now - 5 * 60_000}-${now + 5 * 60_000}`
};
const city = { id: 'aarhus', name: 'Aarhus' };
const nowcast = {
  cityId: 'aarhus', generatedAt: capturedAt, windowStart: now,
  windowEnd: now + 90 * 60_000, coverage: 'unknown',
  frames: [observation, forecast]
};

test('accepts the exact archived observation and forecast representation only', () => {
  assert.equal(validRadarNowcast(nowcast, 'aarhus'), true);
  for (const invalid of [
    { ...nowcast, cityId: 'hurghada' },
    { ...nowcast, coverage: 'covered' },
    { ...nowcast, frames: [{ ...forecast, url: 'https://example.com/frame.png' }] },
    { ...nowcast, frames: [{ ...forecast, referenceTime: now - 31 * 60_000 }] },
    { ...nowcast, frames: [{ ...observation, kind: 'forecast' }] }
  ]) assert.equal(validRadarNowcast(invalid, 'aarhus'), false);
});

test('labels observations and forecasts separately and never interprets missing data as dry', () => {
  const body = render(PrecipitationNowcast, { props: { city, nowcast } }).body;
  assert.match(body, /Opdater radardata/);
  assert.match(body, /Billeddata hentet:/);
  assert.match(body, /Observation/);
  assert.match(body, /Prognose/);
  assert.match(body, /Radardækning er ukendt/);
  assert.match(body, /fravær af farver eller billeder må ikke læses som tørvejr/);
  assert.match(body, /ikke et lokalt 10 km-kort/);
  const forecastBody = render(PrecipitationNowcast, {
    props: { city, nowcast: { ...nowcast, frames: [forecast] } }
  }).body;
  assert.match(forecastBody, /Prognosens referencetid/);
});

test('states that other cities are unsupported rather than implying dry conditions', () => {
  const body = render(PrecipitationNowcast, {
    props: { city: { id: 'silkeborg', name: 'Silkeborg' } }
  }).body;
  assert.match(body, /ikke understøttet for Silkeborg/);
  assert.match(body, /kun Aarhus/);
  assert.doesNotMatch(body, /Ingen nedbør|Det er tørt|Der er tørt/);
});
