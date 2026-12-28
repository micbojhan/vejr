import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, readFile, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createRawWeatherHistory, rawWeatherHistory } from '../src/lib/server/raw-weather-history.js';
import { forecastHistory } from '../src/lib/server/forecast-history.js';
import { getActualGraphHistory } from '../src/lib/server/actual-graph-history.js';
import { GET } from '../src/routes/api/actual-graph-history/+server.js';
import { load } from '../src/routes/+page.server.js';
import { LONG_GRAPH_HISTORY_HOURS } from '../src/lib/graph-history-range.js';

const now = Date.parse('2026-12-20T12:30:00Z');
const collection = (features, links = []) => ({ type: 'FeatureCollection', numberReturned: features.length, features, links });
const stationFeature = (parameterId, observed, value, overrides = {}) => ({
  type: 'Feature', properties: { stationId: '06039', parameterId, observed, value, ...overrides }
});
const municipalityFeature = (parameterId, from, to, value, overrides = {}) => ({
  type: 'Feature', properties: { municipalityId: '0751', parameterId, timeResolution: 'hour', from, to, value, ...overrides }
});

async function setup(t, name) {
  const directory = path.resolve(`.env.actual-history-test-${process.pid}-${name}`);
  await mkdir(directory, { recursive: true });
  t.after(() => rm(directory, { recursive: true, force: true }));
  const history = createRawWeatherHistory({ directory, now: () => now });
  const save = (source, resource, features, extra = {}) => history.save({
    source, resource, fetchedAt: new Date(now).toISOString(), payload: collection(features), ...extra
  });
  return { directory, history, save };
}

test('maps archived station and municipal metrics, merges pages and preserves real times, gaps and zeroes without writes', async (t) => {
  const { directory, history, save } = await setup(t, 'mapping');
  await save('dmi-observation', 'observation-06039-temp_dry', [
    stationFeature('temp_dry', '2026-12-20T00:00:00Z', 99),
    stationFeature('temp_dry', '2026-12-20T01:00:00Z', 0),
    stationFeature('temp_dry', '2026-12-20T11:10:00Z', 99),
    stationFeature('temp_dry', '2026-12-20T12:00:00+00:00', 4),
    stationFeature('temp_dry', '2026-12-20T13:00:00Z', 99),
    stationFeature('temp_dry', '2026-02-30T11:00:00Z', 99),
    stationFeature('temp_dry', '2026-12-20T10:00:00Z', 99, { stationId: '06072' }),
    stationFeature('temp_dry', '2026-12-20T09:00:00Z', '9')
  ], { payload: collection([
    stationFeature('temp_dry', '2026-12-20T01:00:00Z', 0),
    stationFeature('temp_dry', '2026-12-20T12:00:00Z', 4)
  ], [{ rel: 'next', href: 'https://opendataapi.dmi.dk/v2/metObs/collections/observation/items?offset=2' }]) });
  await save('dmi-observation', 'observation-06039-temp_dry-offset-2', [
    stationFeature('temp_dry', '2026-12-20T00:00:00Z', 99),
    stationFeature('temp_dry', '2026-12-20T11:10:00Z', 99),
    stationFeature('temp_dry', '2026-12-20T13:00:00Z', 99),
    stationFeature('temp_dry', '2026-02-30T11:00:00Z', 99),
    stationFeature('temp_dry', '2026-12-20T10:00:00Z', 99, { stationId: '06072' }),
    stationFeature('temp_dry', '2026-12-20T09:00:00Z', '9'),
    stationFeature('temp_dry', '2026-12-20T11:00:00Z', -2)
  ]);
  for (const [parameter, value] of [['humidity', 80], ['wind_speed', 0], ['pressure_at_sea', 1012]]) {
    await save('dmi-observation', `observation-06039-${parameter}`, [
      stationFeature(parameter, '2026-12-20T11:00:00Z', value)
    ]);
  }
  await save('dmi-observation', 'observation-06072-temp_dry', [
    stationFeature('temp_dry', '2026-12-20T11:00:00Z', 999, { stationId: '06072' })
  ]);
  await save('dmi-observation', 'observation-06039-precip_past1h', [
    stationFeature('precip_past1h', '2026-12-20T11:00:00Z', 7)
  ]);
  for (const [parameter, value] of [['mean_temp', 0], ['mean_wind_speed', 2], ['mean_relative_hum', 90], ['mean_pressure', 1001]]) {
    await save('dmi-climate', `municipality-0751-${parameter}-hour-offset-1000`, [
      municipalityFeature(parameter, '2026-12-20T10:00:00+01:00', '2026-12-20T11:00:00+01:00', value),
      municipalityFeature(parameter, '2026-12-20T12:00:00Z', '2026-12-20T13:00:00Z', 99),
      municipalityFeature(parameter, '2026-12-20T11:10:00Z', '2026-12-20T12:10:00Z', 99),
      municipalityFeature(parameter, '2026-12-20T11:00:00Z', '2026-12-20T12:00:00Z', 99, { municipalityId: '0740' }),
      municipalityFeature(parameter, '2026-12-19T11:00:00Z', '2026-12-20T11:00:00Z', 99, { timeResolution: 'day' })
    ]);
  }
  await save('dmi-climate', 'municipality-0751-mean_temp-day', [
    municipalityFeature('mean_temp', '2026-12-20T10:00:00Z', '2026-12-20T11:00:00Z', 999)
  ]);
  const dbPath = path.join(directory, 'history.sqlite');
  const bytes = await readFile(dbPath);
  const before = await stat(dbPath);
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw new Error('Live fetch forbidden'); });
  const result = await getActualGraphHistory('aarhus', '06039', { now, history });
  assert.equal(fetch.mock.callCount(), 0);
  assert.deepEqual(await readFile(dbPath), bytes);
  assert.equal((await stat(dbPath)).mtimeMs, before.mtimeMs);
  const [station, municipality] = result.sources;
  assert.equal(station.stationId, '06039');
  assert.equal(station.label, 'DMI station: Galten');
  assert.equal(municipality.municipalityId, '0751');
  assert.equal(station.includeInAverage, false);
  assert.equal(municipality.includeInAverage, false);
  assert.deepEqual(station.points.map((point) => point.time), [
    '2026-12-20T01:00:00.000Z', '2026-12-20T10:00:00.000Z',
    '2026-12-20T11:00:00.000Z', '2026-12-20T11:10:00.000Z', '2026-12-20T12:00:00.000Z'
  ]);
  assert.equal(station.points[0].temperature, 0);
  assert.equal(station.points[1].precipitation, 7);
  assert.equal(station.points[2].temperature, -2);
  assert.equal(station.points[2].windSpeed, 0);
  assert.equal(station.points[2].humidity, 80);
  assert.equal(station.points[2].pressure, 1012);
  assert.equal(station.points[2].metadata.temperature.observed, '2026-12-20T11:00:00Z');
  assert.equal(station.points[3].temperature, 99);
  assert.equal(station.points[4].humidity, null);
  assert.equal(municipality.points.length, 1);
  const point = municipality.points[0];
  assert.equal(point.time, '2026-12-20T09:00:00.000Z');
  assert.equal(point.temperature, 0);
  assert.equal(point.windSpeed, 2);
  assert.equal(point.humidity, 90);
  assert.equal(point.pressure, null);
  assert.equal(point.metadata.temperature.from, '2026-12-20T10:00:00+01:00');
  assert.equal(point.metadata.temperature.to, '2026-12-20T11:00:00+01:00');
  assert.ok(result.errors.some((error) => /tryk ved havniveau er ikke verificeret/.test(error)));
  assert.ok(result.errors.some((error) => /ugyldig station/.test(error)));
  assert.ok(result.errors.some((error) => /ugyldig måleværdi/.test(error)));
  assert.ok(!result.errors.some((error) => /side mangler/.test(error)));
  const defaultResult = await getActualGraphHistory('aarhus', undefined, { now, history });
  assert.equal(defaultResult.sources[0].stationId, '06072');
  assert.equal(defaultResult.sources[0].points[0].temperature, 999);
});

test('selects newest actual values, rejects conflicting values, invalid ranges and future fetches while retaining partial sources', async (t) => {
  const { directory, history, save } = await setup(t, 'partial');
  const observed = '2026-12-20T11:00:00Z';
  await save('dmi-observation', 'observation-06039-temp_dry', [stationFeature('temp_dry', observed, 1)], { fetchedAt: '2026-12-20T11:30:00Z' });
  await save('dmi-observation', 'observation-06039-temp_dry', [stationFeature('temp_dry', observed, 2)]);
  await save('dmi-observation', 'observation-06039-temp_dry', [stationFeature('temp_dry', observed, 999)], { fetchedAt: '2026-12-20T13:00:00Z' });
  await save('dmi-observation', 'observation-06039-wind_speed', [
    stationFeature('wind_speed', observed, -1)
  ]);
  await save('dmi-observation', 'observation-06039-humidity', [
    stationFeature('humidity', observed, 101), stationFeature('humidity', '2026-12-20T12:00:00Z', 1),
    stationFeature('humidity', '2026-12-20T12:00:00Z', 2)
  ]);
  await save('dmi-climate', 'municipality-0751-mean_temp-hour', [
    municipalityFeature('mean_temp', '2026-12-20T10:00:00Z', observed, 3)
  ], { payload: collection([municipalityFeature('mean_temp', '2026-12-20T10:00:00Z', observed, 3)],
    [{ rel: 'next', href: 'https://opendataapi.dmi.dk/v2/climateData/collections/municipalityValue/items?offset=1' }]) });
  const db = new DatabaseSync(path.join(directory, 'history.sqlite'));
  db.prepare("INSERT INTO raw_weather_snapshots (source,resource,city,source_fetched_at,archived_at,payload_json) VALUES (?,?,NULL,?,?,?)")
    .run('dmi-climate', 'municipality-0751-mean_relative_hum-hour', new Date(now).toISOString(), now, '{broken');
  db.close();
  const result = await getActualGraphHistory('aarhus', '06039', { now, history });
  assert.equal(result.sources[0].points[0].temperature, 2);
  assert.equal(result.sources[0].points[0].humidity, null);
  assert.equal(result.sources[0].points[0].windSpeed, null);
  assert.equal(result.sources[1].points[0].temperature, 3);
  assert.ok(result.errors.some((error) => /modstridende/.test(error)));
  assert.ok(result.errors.some((error) => /side mangler/.test(error)));
  assert.ok(result.errors.some((error) => /JSON/.test(error)));
});

test('missing archive is read-only, and unavailable sources have explicit partial errors', async (t) => {
  const directory = path.resolve(`.env.actual-history-test-${process.pid}-missing`);
  t.after(() => rm(directory, { recursive: true, force: true }));
  const history = createRawWeatherHistory({ directory });
  const result = await getActualGraphHistory('aarhus', undefined, { now, history });
  assert.ok(result.sources.every((source) => source.points.length === 0));
  assert.ok(result.errors.some((error) => /ingen gyldige/.test(error)));
  await assert.rejects(stat(directory), { code: 'ENOENT' });
  const failed = await getActualGraphHistory('aarhus', undefined, {
    now, history: { listActualSnapshots: async () => { throw new Error('Unavailable'); } }
  });
  assert.equal(failed.errors.filter((error) => /kunne ikke læses/.test(error)).length, 2);
});

test('Hurghada reads persisted completed-hour Open-Meteo reanalysis as the comparison reference', async () => {
  const savedAt = '2026-12-20T12:30:00.000Z';
  const older = {
    type: 'observations', city: 'hurghada', source: 'open-meteo-reanalysis',
    savedAt: '2026-12-20T11:45:00.000Z', sourceRetrievedAt: '2026-12-20T11:30:00.000Z',
    observations: { model: 'ecmwf_ifs025', points: [
      { time: '2026-12-20T10:00:00Z', temperature: 19, precipitation: 0.1 }
    ] }
  };
  const latest = {
    ...older, savedAt, sourceRetrievedAt: '2026-12-20T12:15:00.000Z',
    observations: { model: 'ecmwf_ifs025', points: [
      { time: '2026-12-20T10:00:00Z', temperature: 20, apparentTemperature: 18,
        precipitation: 0.2, windSpeed: 4, cloudCover: 10, humidity: 50, pressure: 1012 },
      { time: '2026-12-20T11:00:00Z', temperature: 21 },
      { time: '2026-12-20T12:00:00Z', temperature: 99 }
    ] }
  };
  const observationHistory = { listObservations: async (query) => {
    if (query.source === 'noaa-ghcnh-hegn') return [];
    assert.deepEqual(query, { city: 'hurghada', source: 'open-meteo-reanalysis' });
    return [older, latest];
  } };
  const result = await getActualGraphHistory('hurghada', undefined, { now, observationHistory });
  assert.deepEqual(result.sources.map(({ id }) => id), ['open-meteo-reanalysis', 'noaa-ghcnh-hegn']);
  const [source] = result.sources;
  assert.equal(source.includeInAverage, false);
  assert.deepEqual(source.points.map((point) => point.time), [
    '2026-12-20T10:00:00.000Z', '2026-12-20T11:00:00.000Z'
  ]);
  assert.equal(source.points[0].temperature, 20);
  assert.equal(source.points[0].precipitation, 0.2);
  assert.equal(source.points[0].metadata.temperature.model, 'ecmwf_ifs025');
  assert.equal(source.points[0].metadata.temperature.fetchedAt, latest.sourceRetrievedAt);
  assert.ok(result.errors.some((error) => /ingen gemte målinger/.test(error)));
});

test('Hurghada exposes delayed airport observations separately without replacing reanalysis', async () => {
  const savedAt = '2026-12-20T12:15:00.000Z';
  const point = { time: '2026-12-17T10:00:00.000Z', temperature: 24, windSpeed: 3 };
  const observationHistory = { listObservations: async ({ source }) => source === 'noaa-ghcnh-hegn' ? [{
    type: 'observations', city: 'hurghada', source, savedAt, sourceRetrievedAt: savedAt,
    observations: { station: 'EGI0000HEGN', points: [point] }
  }] : [] };
  const status = { list: async () => [{ key: 'collector-hurghada-ghcnh-observations',
    lastAttempt: now - 60_000, lastSucceeded: 0 }] };
  const result = await getActualGraphHistory('hurghada', undefined, { now, hours: 266, observationHistory, status });
  assert.equal(result.sources[0].id, 'open-meteo-reanalysis');
  const station = result.sources[1];
  assert.equal(station.id, 'noaa-ghcnh-hegn');
  assert.equal(station.points[0].time, point.time);
  assert.equal(station.points[0].temperature, 24);
  assert.equal(station.points[0].windSpeed, 3);
  assert.equal(station.points[0].pressure, null);
  assert.equal(station.points[0].metadata.temperature.observed, point.time);
  assert.ok(result.errors.some((error) => error.includes('2026-12-17T10:00:00.000Z') && error.includes('forsinket')));
  assert.ok(result.errors.some((error) => error.includes('seneste indsamling mislykkedes')));
  const recent = await getActualGraphHistory('hurghada', undefined, { now, observationHistory });
  assert.deepEqual(recent.sources[1].points, []);
  assert.ok(recent.errors.some((error) => /ingen gemte målinger/.test(error)));
});

test('route matches page defaults and explicit station selection; municipality never follows an unrelated station', async (t) => {
  t.mock.method(Date, 'now', () => now);
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw new Error('Unexpected fetch'); });
  const queries = [];
  const read = t.mock.method(rawWeatherHistory, 'listActualSnapshots', async (query) => { queries.push(query); return []; });
  const readObservations = t.mock.method(forecastHistory, 'listObservations', async () => []);
  for (const [query, municipalityId] of [
    ['', '0751'], ['?city=aarhus', '0751'], ['?city=silkeborg', '0740'],
    ['?station=06068', '0740'], ['?city=aarhus&station=06068', '0751']
  ]) {
    const url = new URL(`http://localhost/api/actual-graph-history${query}`);
    const page = load({ url });
    const response = await GET({ url });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const result = await response.json();
    assert.equal(result.sources[0].stationId, page.station.id);
    assert.equal(result.sources[1].municipalityId, municipalityId);
    assert.ok(queries.at(-2).resources.every((resource) => resource.base.includes(page.station.id)));
    assert.ok(queries.at(-1).resources.every((resource) => resource.base.includes(municipalityId)));
  }
  read.mock.resetCalls();
  for (const query of ['?city=missing', '?city=__proto__', '?city=aarhus&city=aarhus',
    '?station=missing', '?station=06039&station=06039', '?city=hurghada&station=06039',
    '?hours=49', '?hours=265', '?hours=267', '?hours=0266', '?hours=266.0',
    '?hours=266&hours=266', '?hours=50&hours=12']) {
    const response = await GET({ url: new URL(`http://localhost/api/actual-graph-history${query}`) });
    assert.equal(response.status, 400);
  }
  assert.equal(read.mock.callCount(), 0);
  const extended = await GET({ url: new URL('http://localhost/api/actual-graph-history?hours=50') });
  assert.equal(extended.status, 200);
  assert.equal(queries.at(-1).start, Math.ceil((now - 50 * 3_600_000) / 600_000) * 600_000);
  read.mock.resetCalls();
  const outside = await GET({ url: new URL('http://localhost/api/actual-graph-history?city=hurghada') });
  assert.equal(outside.status, 200);
  const result = await outside.json();
  assert.deepEqual(result.sources.map(({ id }) => id), ['open-meteo-reanalysis', 'noaa-ghcnh-hegn']);
  assert.ok(result.errors.some((error) => /indsamlingsjobbet/.test(error)));
  assert.equal(read.mock.callCount(), 0);
  assert.equal(readObservations.mock.callCount(), 2);
  assert.equal(fetch.mock.callCount(), 0);
});

test('uses the exact twelve-hour UTC window at ten-minute precision across midnight and DST', async () => {
  for (const clock of ['2026-03-29T04:00:00Z', '2026-10-25T04:30:00Z', '2026-12-20T00:33:00Z']) {
    const end = Date.parse(clock);
    const start = Math.ceil((end - 12 * 3_600_000) / 600_000) * 600_000;
    const history = { listActualSnapshots: async (query) => {
      assert.equal(query.start, start);
      assert.equal(query.end, end);
      if (query.source !== 'dmi-observation') return [];
      return [{ resource: 'observation-06039-temp_dry', fetchedAt: clock,
        payloadJson: JSON.stringify(collection([start - 3_600_000, start, Math.floor(end / 3_600_000) * 3_600_000, end + 3_600_000]
          .map((time) => stationFeature('temp_dry', new Date(time).toISOString(), 0)))) }];
    } };
    const result = await getActualGraphHistory('aarhus', '06039', { now: end, history });
    assert.equal(result.sources[0].points.length, 2);
    assert.equal(Date.parse(result.sources[0].points[0].time), start);
    assert.equal(Date.parse(result.sources[0].points[1].time), Math.floor(end / 3_600_000) * 3_600_000);
  }
});

test('extended actual history includes available measurements from yesterday without future values', async () => {
  const target = now - 40 * 3_600_000 - 30 * 60_000;
  const history = { listActualSnapshots: async (query) => {
    assert.equal(query.start, Math.ceil((now - 50 * 3_600_000) / 600_000) * 600_000);
    if (query.source !== 'dmi-observation') return [];
    return [{ resource: 'observation-06039-temp_dry', fetchedAt: new Date(now).toISOString(),
      payloadJson: JSON.stringify(collection([
        stationFeature('temp_dry', new Date(target).toISOString(), 7),
        stationFeature('temp_dry', new Date(now + 3_600_000).toISOString(), 99)
      ])) }];
  } };
  const result = await getActualGraphHistory('aarhus', '06039', { now, history, hours: 50 });
  assert.deepEqual(result.sources[0].points.map((point) => point.temperature), [7]);
  await assert.rejects(getActualGraphHistory('aarhus', undefined, { now, history, hours: 51 }), /request/);
});

test('long actual history reads older archived station and municipality measurements at the window boundary', async (t) => {
  const { history, save } = await setup(t, 'long');
  const hour = 3_600_000;
  const start = now - LONG_GRAPH_HISTORY_HOURS * hour;
  const stamp = (time) => new Date(time).toISOString();
  await save('dmi-observation', 'observation-06039-temp_dry', [
    stationFeature('temp_dry', stamp(start - 600_000), 99),
    stationFeature('temp_dry', stamp(start), 1),
    stationFeature('temp_dry', stamp(start + hour), 2)
  ], { fetchedAt: stamp(start + 2 * hour) });
  await save('dmi-climate', 'municipality-0751-mean_temp-hour', [
    municipalityFeature('mean_temp', stamp(start + 30 * 60_000), stamp(start + 90 * 60_000), 3)
  ], { fetchedAt: stamp(start + 2 * hour) });
  await save('dmi-observation', 'observation-06039-temp_dry', [
    stationFeature('temp_dry', stamp(start + hour), 4)
  ], { fetchedAt: stamp(start + 3 * hour) });
  const result = await getActualGraphHistory('aarhus', '06039', { now, history, hours: LONG_GRAPH_HISTORY_HOURS });
  assert.deepEqual(result.sources[0].points.map((point) => [Date.parse(point.time), point.temperature]),
    [[start, 1], [start + hour, 4]]);
  assert.deepEqual(result.sources[1].points.map((point) => point.temperature), [3]);
  for (const hours of [265, 267, '266']) {
    await assert.rejects(getActualGraphHistory('aarhus', undefined, { now, history, hours }), /request/);
  }
  t.mock.method(Date, 'now', () => now);
  t.mock.method(rawWeatherHistory, 'listActualSnapshots', (query) => history.listActualSnapshots(query));
  const response = await GET({ url: new URL(`http://localhost/api/actual-graph-history?station=06039&hours=${LONG_GRAPH_HISTORY_HOURS}`) });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), result);
});

test('backfilled observation pages are available without replacing live archive snapshots', async (t) => {
  const { history, save } = await setup(t, 'backfill');
  await save('dmi-observation', 'observation-06039-temp_dry', [
    stationFeature('temp_dry', '2026-12-20T11:00:00Z', 2)
  ]);
  await save('dmi-observation-backfill', 'observation-06039-temp_dry', [
    stationFeature('temp_dry', '2026-12-20T11:10:00Z', 3)
  ]);
  const result = await getActualGraphHistory('aarhus', '06039', { now, history });
  assert.deepEqual(result.sources[0].points.map((point) => point.temperature), [2, 3]);
  const latest = await history.latest({ source: 'dmi-observation', resource: 'observation-06039-temp_dry' });
  assert.equal(JSON.parse(latest.payloadJson).features[0].properties.value, 2);
});

test('hourly precipitation matches the preceding completed hour, with transparent intervals and no sea-level assumption', async (t) => {
  const { history, save } = await setup(t, 'precipitation');
  await save('dmi-observation', 'observation-06039-precip_past1h', [
    stationFeature('precip_past1h', '2026-12-20T11:00:00Z', 0),
    stationFeature('precip_past1h', '2026-12-20T12:00:00Z', 2),
    stationFeature('precip_past1h', '2026-12-20T13:00:00Z', 999),
    stationFeature('precip_past1h', '2026-12-20T12:10:00Z', 999),
    stationFeature('precip_past1h', '2026-12-20T10:00:00Z', -1)
  ]);
  await save('dmi-climate', 'municipality-0751-acc_precip-hour', [
    municipalityFeature('acc_precip', '2026-12-20T11:00:00Z', '2026-12-20T12:00:00Z', 3),
    municipalityFeature('acc_precip', '2026-12-20T12:00:00Z', '2026-12-20T13:00:00Z', 999),
    municipalityFeature('acc_precip', '2026-12-20T09:00:00Z', '2026-12-20T11:00:00Z', 999)
  ]);
  await save('dmi-climate', 'municipality-0751-mean_pressure-hour', [
    municipalityFeature('mean_pressure', '2026-12-20T11:00:00Z', '2026-12-20T12:00:00Z', 1000)
  ]);
  const result = await getActualGraphHistory('aarhus', '06039', { now, history });
  const [station, municipality] = result.sources;
  assert.deepEqual(station.points.map((point) => [point.time, point.precipitation]), [
    ['2026-12-20T10:00:00.000Z', 0], ['2026-12-20T11:00:00.000Z', 2], ['2026-12-20T11:10:00.000Z', 999]
  ]);
  assert.equal(station.points[1].metadata.precipitation.observed, '2026-12-20T12:00:00Z');
  assert.equal(station.points[1].metadata.precipitation.from, '2026-12-20T11:00:00.000Z');
  assert.equal(station.points[1].metadata.precipitation.to, '2026-12-20T12:00:00Z');
  assert.match(station.points[1].details.precipitation, /Nedbør i perioden.*11:00.*12:00/);
  assert.deepEqual(municipality.points.map((point) => [point.time, point.precipitation]), [
    ['2026-12-20T11:00:00.000Z', 3]
  ]);
  assert.equal(municipality.points[0].metadata.precipitation.semantics, 'hourly-accumulation');
  assert.equal(municipality.points[0].pressure, null);
});

test('reads compact long-parameter pagination identities without mixing similarly prefixed resources', async (t) => {
  const { history, save } = await setup(t, 'compact');
  const offset = 9007199254740991;
  const digits = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
  let compact = '';
  for (let value = BigInt(offset); value > 0n; value /= 62n) compact = digits[Number(value % 62n)] + compact;
  await save('dmi-climate', 'municipality-0751-mean_relative_hum-hour', [], {
    payload: collection([], [{
      rel: 'next', href: `https://opendataapi.dmi.dk/v2/climateData/collections/municipalityValue/items?offset=${offset}`
    }])
  });
  const feature = municipalityFeature('mean_relative_hum', '2026-12-20T11:00:00Z', '2026-12-20T12:00:00Z', 85);
  await save('dmi-climate', `p-0751-mean_relative_hum-hour-${compact}`, [feature]);
  await save('dmi-climate', 'municipality-0751-mean_relative_hum-hour-offset-1bad', [
    { ...feature, properties: { ...feature.properties, value: 99 } }
  ]);
  const result = await getActualGraphHistory('aarhus', '06039', { now, history });
  assert.equal(result.sources[1].points[0].humidity, 85);
  assert.ok(!result.errors.some((error) => /side mangler/.test(error)));
});

  test('pagination warnings follow selected fetches, not superseded incomplete station or municipality snapshots', async () => {
    for (const municipality of [false, true]) {
      const parameter = municipality ? 'mean_temp' : 'temp_dry';
      const resource = municipality ? 'municipality-0751-mean_temp-hour' : 'observation-06039-temp_dry';
      const endpoint = municipality ? 'climateData/collections/municipalityValue' : 'metObs/collections/observation';
      const self = (round, offset) => `https://opendataapi.dmi.dk/v2/${endpoint}/items?datetime=${round}&limit=1000&offset=${offset}`;
      const feature = (value) => municipality
        ? municipalityFeature(parameter, '2026-12-20T10:00:00Z', '2026-12-20T11:00:00Z', value)
        : stationFeature(parameter, '2026-12-20T11:00:00Z', value);
      const row = (name, fetchedAt, features, links) => ({
        resource: name, fetchedAt, payloadJson: JSON.stringify(collection(features, links))
      });
      const rows = [
        row(resource, '2026-12-20T11:10:00Z', [feature(1)], [
          { rel: 'self', href: self('old', 0) }, { rel: 'next', href: self('old', 47) }
        ]),
        row(resource, '2026-12-20T12:00:00Z', [feature(2)], [
          { rel: 'self', href: self('new', 0) }, { rel: 'next', href: self('new', 1) }
        ]),
        row(`${resource}-offset-1`, '2026-12-20T12:00:01Z', [], [
          { rel: 'self', href: self('new', 1) }, { rel: 'next', href: self('new', 1) }
        ])
      ];
      const history = { listActualSnapshots: async (query) =>
        query.source === (municipality ? 'dmi-climate' : 'dmi-observation') ? rows : [] };
      const result = await getActualGraphHistory('aarhus', '06039', { now, history });
      assert.equal(result.sources[municipality ? 1 : 0].points[0].temperature, 2);
      assert.ok(!result.errors.some((error) => /side mangler|sidelinks/.test(error)), result.errors.join('\n'));
    }
  });

  test('an unrelated or stale page cannot establish completeness of selected pagination', async () => {
    const base = 'observation-06039-temp_dry';
    const url = (round, offset) => `https://opendataapi.dmi.dk/v2/metObs/collections/observation/items?datetime=${round}&offset=${offset}`;
    for (const [pageRound, pageTime, nextRound] of [
      ['old', '2026-12-20T12:01:00Z', 'new'], ['new', '2026-12-20T11:00:00Z', 'new'],
      ['new', '2026-12-20T12:01:00Z', 'changed-query']
    ]) {
      const rows = [
        { resource: base, fetchedAt: '2026-12-20T12:00:00Z', payloadJson: JSON.stringify(collection([
          stationFeature('temp_dry', '2026-12-20T11:00:00Z', 2)
        ], [{ rel: 'self', href: url('new', 0) }, { rel: 'next', href: url(nextRound, 1) }])) },
        { resource: `${base}-offset-1`, fetchedAt: pageTime,
          payloadJson: JSON.stringify(collection([], [{ rel: 'self', href: url(pageRound, 1) }])) }
      ];
      const history = { listActualSnapshots: async (query) => query.source === 'dmi-observation' ? rows : [] };
      const result = await getActualGraphHistory('aarhus', '06039', { now, history });
      assert.equal(result.sources[0].points[0].temperature, 2);
      assert.ok(result.errors.some((error) => /side mangler/.test(error)));
    }
  });

  test('incomplete older fetches remain explicit when they still supply actual selected points', async () => {
    const resource = 'observation-06039-temp_dry';
    const rows = [
      { resource, fetchedAt: '2026-12-20T11:00:00Z', payloadJson: JSON.stringify(collection([
        stationFeature('temp_dry', '2026-12-20T01:00:00Z', 1)
      ], [{ rel: 'next', href: 'https://opendataapi.dmi.dk/v2/metObs/collections/observation/items?offset=47' }])) },
      { resource, fetchedAt: '2026-12-20T12:00:00Z', payloadJson: JSON.stringify(collection([
        stationFeature('temp_dry', '2026-12-20T11:00:00Z', 2)
      ])) }
    ];
    const history = { listActualSnapshots: async (query) => query.source === 'dmi-observation' ? rows : [] };
    const result = await getActualGraphHistory('aarhus', '06039', { now, history });
    assert.equal(result.sources[0].points.length, 2);
    assert.ok(result.errors.some((error) => /side mangler/.test(error)));
  });
