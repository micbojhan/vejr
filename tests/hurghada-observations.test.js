import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { fetchHurghadaObservations, parseHurghadaObservations } from '../src/lib/server/hurghada-observations.js';
import { createForecastHistory } from '../src/lib/server/forecast-history.js';
import { getActualGraphHistory } from '../src/lib/server/actual-graph-history.js';

const now = Date.parse('2027-01-03T12:00:00Z');
const header = ['STATION', 'DATE', ...['temperature', 'wind_speed'].flatMap((name) =>
  [name, `${name}_Measurement_Code`, `${name}_Quality_Code`, `${name}_Report_Type`,
    `${name}_Source_Code`, `${name}_Source_Station_ID`])];
const row = ({ date = '2026-12-31T23:00:00', temp = '20.0', wind = '4.1',
  tempQuality = '', windQuality = '', source = '413', station = 'EGI0000HEGN',
  report = 'FM15', origin = 'ICAO-HEGN' } = {}) => [
  station, date, temp, '', tempQuality, report, source, origin,
  wind, '', windQuality, report, source, origin
].join('|');
const body = (...rows) => `${header.join('|')}\n${rows.join('\n')}\n`;

test('parses only valid airport observations, preserves missing values and rejects conflicting duplicates', () => {
  const parsed = parseHurghadaObservations(body(
    row(), row({ date: '2027-01-01T00:00:00', temp: '0', wind: '0', source: '223', tempQuality: '1', windQuality: '1' }),
    row({ date: '2027-01-01T01:00:00', temp: '25', wind: '8', tempQuality: 's', windQuality: 's' }),
    row({ date: '2027-01-01T02:00:00', temp: '21' }),
    row({ date: '2027-01-01T02:00:00', temp: '22' }),
    row({ date: '2027-01-01T03:00:00', source: '999' }),
    row({ date: '2027-01-01T04:00:00', origin: 'OTHER' })
  ), { now });
  assert.deepEqual(parsed.slice(0, 3), [
    { time: '2026-12-31T23:00:00.000Z', temperature: 20, windSpeed: 4.1 },
    { time: '2027-01-01T00:00:00.000Z', temperature: 0, windSpeed: 0 },
    { time: '2027-01-01T01:00:00.000Z', temperature: null, windSpeed: null }
  ]);
  assert.equal(parsed[3].temperature, null);
  assert.equal(parsed[3].windSpeed, 4.1);
  assert.equal(parsed[4].temperature, null);
  assert.equal(parsed[5].windSpeed, null);
  assert.throws(() => parseHurghadaObservations('wrong|header\n', { now }), /dataformat/);
  assert.throws(() => parseHurghadaObservations(body(row({ station: 'OTHER' })), { now }), /stationsdata/);
  assert.throws(() => parseHurghadaObservations(body(row({ date: '2026-02-30T00:00:00' })), { now }), /tidspunkt/);
});

test('fetches both station years at year boundary and fails closed on upstream errors or excessive size', async () => {
  const calls = [];
  const result = await fetchHurghadaObservations({ now, fetchImpl: async (url, options) => {
    calls.push(url);
    assert.ok(options.signal);
    return new Response(body(row({ date: url.includes('/2026/') ? '2026-12-31T23:00:00' : '2027-01-01T00:00:00' })));
  } });
  assert.equal(calls.length, 2);
  assert.deepEqual(result.points.map((point) => point.time), ['2026-12-31T23:00:00.000Z', '2027-01-01T00:00:00.000Z']);
  await assert.rejects(fetchHurghadaObservations({ now, fetchImpl: async () => new Response('', { status: 503 }) }), /HTTP 503/);
  await assert.rejects(fetchHurghadaObservations({ now, fetchImpl: async () => new Response('', { status: 206 }) }), /HTTP 206/);
  await assert.rejects(fetchHurghadaObservations({ now, fetchImpl: async () =>
    new Response('', { headers: { 'content-length': String(17 * 1024 * 1024) } }) }), /for stor/);
});

test('preserves provider Retry-After deadlines, including invalid deadlines', async () => {
  let delay;
  let expiry;
  const policy = {
    setMinimumDelay: (value) => { delay = value; },
    setExpiresAt: (value) => { expiry = value; }
  };
  const request = (retryAfter) => fetchHurghadaObservations({
    now, policy, fetchImpl: async () => new Response('', { status: 429, headers: { 'Retry-After': retryAfter } })
  });
  await assert.rejects(request('172800'), /HTTP 429/);
  assert.equal(delay, 172_800_000);
  await assert.rejects(request('Wed, 06 Jan 2027 12:00:00 GMT'), /HTTP 429/);
  assert.equal(expiry, Date.parse('2027-01-06T12:00:00Z'));
  await assert.rejects(request('not-a-deadline'), /manuel undersøgelse/);
  assert.equal(expiry, Number.MAX_SAFE_INTEGER);
});

test('fetched station observations survive archiving and remain separate from reanalysis', async (t) => {
  const directory = await mkdtemp(path.resolve('.env.ghcnh-history-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const history = createForecastHistory({ directory, now: () => now });
  const fetched = await fetchHurghadaObservations({ now, fetchImpl: async (url) =>
    new Response(body(row({ date: url.includes('/2026/') ? '2026-12-31T23:00:00' : '2027-01-01T00:00:00' }))) });
  await history.saveObservations({ city: 'hurghada', source: 'noaa-ghcnh-hegn',
    sourceRetrievedAt: fetched.retrievedAt, observations: { station: 'EGI0000HEGN', points: fetched.points } });
  const result = await getActualGraphHistory('hurghada', undefined, {
    now, hours: 266, observationHistory: history, status: { list: async () => [] }
  });
  assert.equal(result.sources[0].id, 'open-meteo-reanalysis');
  assert.equal(result.sources[1].id, 'noaa-ghcnh-hegn');
  assert.equal(result.sources[1].points[0].temperature, 20);
  assert.equal(result.sources[1].points[0].metadata.temperature.observed, '2026-12-31T23:00:00.000Z');
  assert.ok(result.errors.some((error) => error.includes('forsinket')));
});
