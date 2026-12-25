import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { PNG } from 'pngjs';
import { createDmiSiteCache } from '../src/lib/server/dmi-site-cache.js';
import { createForecastHistory } from '../src/lib/server/forecast-history.js';
import { createDmiCapabilitiesClient } from '../src/lib/server/dmi-capabilities.js';
import { createDmiMapClient, dmiMapAreas, dmiMapIds, newDmiMapIds } from '../src/lib/server/dmi-map.js';
import { dmiWmsLayers } from '../src/lib/dmi-wms-layers.js';
import { recordHistory } from '../src/lib/server/history-recording.js';
import { createRawWeatherHistory } from '../src/lib/server/raw-weather-history.js';
import { createArchivedWeatherFetch } from '../src/lib/server/raw-weather-fetch.js';
import { createRainAlertClient } from '../src/lib/server/rain-alert.js';
import { createWeatherCollector } from '../src/lib/server/weather-collector.js';
import { createYrSiteClient } from '../src/lib/server/yr-site.js';
import { stations } from '../src/lib/stations.js';
import { cities } from '../src/lib/cities.js';

const points = [{ time: '2026-12-19T13:00:00Z', temperature: 4 }];
const city = { id: 'aarhus' };
const forecast = { points, retrievedAt: '2026-12-19T12:00:00Z' };

function fixtures() {
  const calls = [];
  const clients = {
    fetchMetForecast: async (place) => {
      calls.push(['met', place.id]);
      return { forecastExtended: points, forecastUpdatedAt: '2026-12-19T11:00:00Z' };
    },
    getYrSite: async (id) => {
      calls.push(['yr', id]);
      return { forecast: { data: forecast, retrievedAt: forecast.retrievedAt }, location: {}, warnings: {}, celestial: {} };
    },
    getDmiSite: async (id) => {
      calls.push(['dmi', id]);
      return { forecast: { data: forecast, retrievedAt: forecast.retrievedAt }, location: {}, warnings: {}, seaLevel: {} };
    },
    getDmiClimate: async (id) => {
      calls.push(['climate', id]);
      const data = (parameterId) => ({
        data: { municipalityId: '0751', parameterId, points: [{ value: 0 }] },
        retrievedAt: forecast.retrievedAt
      });
      return { mean_temp: data('mean_temp'), acc_precip: data('acc_precip'), mean_wind_speed: data('mean_wind_speed') };
    },
    fetchDmiObservations: async (stationId) => {
      calls.push(['station', stationId]);
      return { observations: { temp_dry: { value: 0, observed: points[0].time } }, updatedAt: forecast.retrievedAt };
    },
    fetchLongForecast: async (place) => { calls.push(['met-long', place.id]); },
    fetchHistoricalWeather: async (place) => {
      calls.push(['historical-weather', place.id]);
      return { points, retrievedAt: forecast.retrievedAt, model: 'ecmwf_ifs025' };
    },
    fetchHurghadaObservations: async () => {
      calls.push(['ghcnh-observations', 'hurghada']);
      return { points, retrievedAt: forecast.retrievedAt };
    },
    collectDmiMapImage: async () => {},
    collectDmiClimateMaps: async () => {},
    collectDmiRadarFrame: async () => { calls.push(['dmi-radar-frame']); },
    collectDmiSatelliteFrames: async () => { calls.push(['dmi-satellite-frames']); },
    collectDmiWmsFrames: async (_policy, _shouldStop, layer) => { calls.push(['dmi-wms-frames', layer]); },
    fetchRadarTimeline: async () => { calls.push(['radar']); },
    collectAdditionalCityFeeds: async (id) => { calls.push(['additional', id]); },
    collectAdditionalGlobalFeeds: async () => { calls.push(['additional-global']); },
    collectDmiStationMetadata: async () => { calls.push(['station-metadata']); },
    collectDmiClimateDetails: async (id) => { calls.push(['climate-details', id]); },
    collectBbcMaps: async ({ locations }) => { calls.push(['bbc-maps', locations.join(',')]); return { errors: [] }; }
  };
  for (const [method, source] of [
    ['fetchIconForecast', 'icon'], ['fetchMetModel', 'met-model'], ['fetchDmiForecast', 'dmi-model'],
    ['fetchKnmiForecast', 'knmi'], ['fetchUkmoForecast', 'ukmo'], ['fetchEcmwfForecast', 'ecmwf'],
    ['fetchEcmwfOpenDataForecast', 'ecmwf-open-data'],
    ['fetchDwdGlobalForecast', 'dwd-global'], ['fetchDwdAiconForecast', 'dwd-aicon'],
    ['fetchDwdEuropeForecast', 'dwd-eu'], ['fetchDwdD2Forecast', 'dwd-d2'], ['fetchDwdD2RucForecast', 'dwd-d2-ruc'],
    ['fetchMeteoFranceForecast', 'meteofrance'], ['fetchMeteoFranceEuropeForecast', 'meteofrance-europe'],
    ['fetchMeteoFranceWorldForecast', 'meteofrance-world'], ['fetchChmiForecast', 'chmi'],
    ['fetchGfsForecast', 'gfs'], ['fetchEnsembleForecast', 'gefs-ensemble'], ['fetchGemForecast', 'gem'], ['fetchJmaForecast', 'jma'],
    ['fetchCmaForecast', 'cma'], ['fetchBbcForecast', 'bbc']
  ]) {
    clients[method] = async (place) => {
      calls.push([source, place.id]);
      return forecast;
    };
  }
  const saved = [];
  const errors = [];
  let pruned = 0;
  const cached = new Map();
  const cache = async (key, load) => {
    if (cached.has(key)) return cached.get(key);
    let minimumDelay;
    try {
      const data = await load({ setMinimumDelay: (value) => { minimumDelay = value; } });
      const result = { data };
      cached.set(key, result);
      assert.equal(minimumDelay, key === 'collector-hurghada-ghcnh-observations' ? 12 * 60 * 60_000 :
        key === 'collector-hurghada-historical-weather' || key.endsWith('-gefs-ensemble') ? 6 * 60 * 60_000 : 15 * 60_000);
      return result;
    } catch (error) {
      const result = { error: error.message };
      cached.set(key, result);
      assert.equal(minimumDelay, key === 'collector-hurghada-ghcnh-observations' ? 12 * 60 * 60_000 :
        key === 'collector-hurghada-historical-weather' || key.endsWith('-gefs-ensemble') ? 6 * 60 * 60_000 : 15 * 60_000);
      return result;
    }
  };
  return {
    calls, clients, saved, errors, cache, getPruned: () => pruned,
    options: {
      places: [city], stationPlaces: [stations['06072']], clients, cache, spacing: 0, mapEnabled: false, random: () => 0.5,
      prune: async () => { pruned++; },
      snapshotCached: async () => {},
      save: async (value) => { saved.push(value); return []; },
      logger: { error: (...args) => errors.push(args) }
    }
  };
}

test('collects all active JSON weather resources and municipality observations', async () => {
  const fixture = fixtures();
  const collector = createWeatherCollector(fixture.options);
  assert.equal(await collector.runOnce(), true);
  assert.equal(fixture.getPruned(), 1);
  assert.deepEqual(fixture.calls.map(([name]) => name).sort(), [
    'station', 'radar', 'met', 'yr', 'dmi', 'icon', 'met-model', 'dmi-model',
    'knmi', 'ukmo', 'ecmwf', 'ecmwf-open-data', 'dwd-global', 'dwd-aicon', 'dwd-eu', 'dwd-d2', 'dwd-d2-ruc',
    'meteofrance', 'meteofrance-europe', 'meteofrance-world', 'chmi', 'gfs', 'gefs-ensemble', 'gem', 'jma',
    'cma', 'climate', 'climate-details', 'met-long', 'additional', 'additional-global', 'station-metadata'
  ].sort());
  assert.deepEqual(fixture.saved.flatMap((entry) => entry.forecasts ?? []).map(({ source }) => source).sort(), [
    'met', 'yr', 'dmi', 'icon', 'met-model', 'dmi-model', 'knmi', 'ukmo', 'ecmwf', 'ecmwf-open-data',
    'dwd-global', 'dwd-aicon', 'dwd-eu', 'dwd-d2', 'dwd-d2-ruc', 'meteofrance', 'meteofrance-europe',
    'meteofrance-world', 'chmi', 'gfs', 'gefs-ensemble', 'gem', 'jma', 'cma'
  ].sort());
  const climate = fixture.saved.find((entry) => entry.observations?.length === 3);
  assert.equal(climate.city, 'aarhus');
  assert.deepEqual(climate.observations.map(({ source }) => source), [
    'dmi-climate-0751-mean-temp', 'dmi-climate-0751-acc-precip', 'dmi-climate-0751-mean-wind-speed'
  ]);
  assert.deepEqual(fixture.errors, []);
  await collector.runOnce();
  assert.equal(fixture.calls.length, 32);
  assert.equal(fixture.getPruned(), 2);
});

test('records only actual job attempts and preserves failure status on a cached retry', async () => {
  const fixture = fixtures();
  const records = [];
  fixture.options.status = { record: async (...entry) => records.push(entry) };
  fixture.clients.fetchIconForecast = async () => { throw new Error('test failure'); };
  const collector = createWeatherCollector(fixture.options);
  await collector.runOnce();
  const failure = records.find(([key]) => key === 'collector-aarhus-icon');
  assert.equal(failure[1], false);
  assert.equal(records.find(([key]) => key === 'collector-aarhus-met')[1], true);
  const count = records.length;
  await collector.runOnce();
  assert.equal(records.length, count);
});

test('records a failed job when its cache lock is unavailable', async () => {
  const fixture = fixtures();
  const records = [];
  fixture.options.status = { record: async (...entry) => records.push(entry) };
  fixture.options.cache = async (key, load) => {
    if (key === 'collector-aarhus-climate-details') throw new Error('DMI cache lock unavailable');
    return fixture.cache(key, load);
  };
  await createWeatherCollector(fixture.options).runOnce();
  assert.equal(records.find(([key]) => key === 'collector-aarhus-climate-details')?.[1], false);
  assert.equal(records.find(([key]) => key === 'collector-aarhus-met')?.[1], true);
  assert.ok(fixture.errors.some(([message]) => message.includes('collector-aarhus-climate-details')));
});

test('logs a status write failure when the cache is unavailable', async () => {
  const fixture = fixtures();
  fixture.options.status = { record: async (key) => {
    if (key === 'collector-aarhus-climate-details') throw new Error('status unavailable');
  } };
  fixture.options.cache = async (key, load) => {
    if (key === 'collector-aarhus-climate-details') throw new Error('DMI cache lock unavailable');
    return fixture.cache(key, load);
  };
  await createWeatherCollector(fixture.options).runOnce();
  assert.ok(fixture.errors.some(([message]) => message.includes('Kunne ikke gemme indsamlingsstatus')));
  assert.ok(fixture.errors.some(([message]) => message.includes('collector-aarhus-climate-details')));
});

test('collector stores Yr celestial responses using its live context', async (t) => {
  const dir = await mkdtemp(path.resolve('.env.yr-collector-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const archive = createRawWeatherHistory({ directory: dir });
  const now = () => Date.parse('2026-12-20T00:00:00Z');
  const celestial = { days: [{ date: '2026-12-20T00:00:00+01:00', sun: { events: [] }, moon: { events: [] } }] };
  const calls = [];
  const fetchImpl = createArchivedWeatherFetch({
    archive, now,
    fetchImpl: async (url) => {
      calls.push(url);
      const body = url.includes('/celestialeventsmultipledays') ? celestial
        : url.includes('/forecast') ? { status: { code: 'Ok' }, shortIntervals: [
          { start: '2026-12-20T01:00:00+01:00', end: '2026-12-20T02:00:00+01:00', temperature: { value: 5 } }
        ], longIntervals: [], dayIntervals: [] }
        : url.includes('/warnings') ? { status: { code: 'Ok' }, warnings: [] }
        : { id: '2-2624652', name: 'Aarhus', position: { lat: 56, lon: 10 }, timeZone: 'Europe/Copenhagen' };
      return Response.json(body);
    }
  });
  const fixture = fixtures();
  fixture.clients.getYrSite = createYrSiteClient({
    fetchImpl, archive, now, cache: createDmiSiteCache({ directory: dir, now })
  });
  const collector = createWeatherCollector(fixture.options);
  await collector.runOnce();
  assert.equal(calls.filter((url) => url.includes('/celestialeventsmultipledays')).length, 1);
  const saved = await archive.latest({ source: 'yr', resource: 'celestial', city: 'aarhus' });
  assert.deepEqual(JSON.parse(saved.payloadJson), celestial);
  assert.deepEqual(fixture.errors, []);
});

test('saves the full MET forecast rather than only the plotted points', async () => {
  const fixture = fixtures();
  const complete = [...points, { time: '2026-12-24T13:00:00Z', temperature: 7 }];
  fixture.clients.fetchMetForecast = async () => ({
    forecastExtended: points, forecastAll: complete, forecastUpdatedAt: '2026-12-19T11:00:00Z',
    forecastRetrievedAt: forecast.retrievedAt
  });
  await createWeatherCollector(fixture.options).runOnce();
  const met = fixture.saved.flatMap((entry) => entry.forecasts ?? []).find((entry) => entry.source === 'met');
  assert.deepEqual(met.points, complete);
  assert.equal(met.sourceRetrievedAt, forecast.retrievedAt);
  assert.equal(met.sourceIssuedAt, '2026-12-19T11:00:00Z');
});

test('preserves archived BBC points but reports a failed refresh as a failed job', async () => {
  const fixture = fixtures();
  fixture.options.places = [cities.aarhus];
  fixture.clients.fetchBbcForecast = async () => ({ ...forecast, staleError: 'BBC svarede med HTTP 503' });
  const records = [];
  fixture.options.status = { record: async (...entry) => records.push(entry) };
  await createWeatherCollector(fixture.options).runOnce();
  assert.ok(fixture.saved.some((entry) => entry.forecasts?.[0]?.source === 'bbc'));
  assert.equal(records.find(([key]) => key === 'collector-aarhus-bbc')[1], false);
  assert.ok(fixture.errors.some(([message]) => message.includes('HTTP 503')));
});

test('continues collecting other sources when BBC map collection is partially unsuccessful', async () => {
  const fixture = fixtures();
  fixture.options.places = [cities.hurghada];
  fixture.options.mapEnabled = true;
  const records = [];
  fixture.options.status = { record: async (...entry) => records.push(entry) };
  fixture.clients.collectBbcMaps = async ({ maxTiles, locations }) => {
    assert.equal(maxTiles, 24);
    assert.deepEqual(locations, ['361291']);
    return { errors: ['tile:world-satellite'] };
  };
  await createWeatherCollector(fixture.options).runOnce();
  assert.equal(records.find(([key]) => key === 'collector-bbc-maps')[1], false);
  assert.ok(fixture.errors.some(([message]) => message.includes('tile:world-satellite')));
  assert.ok(fixture.saved.some((entry) => entry.forecasts?.[0]?.source === 'bbc'));
});

test('collects Hurghada DMI site data and global sources without regional DMI feeds', async () => {
  const fixture = fixtures();
  fixture.options.places = [cities.hurghada];
  fixture.options.mapEnabled = true;
  let archivedMaps = 0;
  fixture.clients.collectDmiMapImage = async () => { archivedMaps++; };
  fixture.clients.collectDmiClimateMaps = async () => { archivedMaps++; };
  fixture.clients.collectDmiRadarFrame = async () => { archivedMaps++; };
  const additional = [];
  const globals = [];
  fixture.clients.collectAdditionalCityFeeds = async (id, { dmi, yr }) => {
    fixture.calls.push(['additional', id]);
    additional.push([id, { dmi, yr }]);
  };
  fixture.clients.collectAdditionalGlobalFeeds = async ({ dmi, yr }) => {
    fixture.calls.push(['additional-global']);
    globals.push({ dmi, yr });
  };
  await createWeatherCollector(fixture.options).runOnce();
  assert.deepEqual(fixture.calls.map(([name]) => name).sort(),
    ['met', 'yr', 'dmi', 'met-long', 'additional', 'additional-global', 'icon', 'ukmo', 'ecmwf',
      'ecmwf-open-data', 'dwd-global', 'dwd-aicon', 'meteofrance', 'meteofrance-world',
      'gfs', 'gefs-ensemble', 'gem', 'jma', 'cma', 'historical-weather', 'ghcnh-observations', 'bbc', 'bbc-maps'].sort());
  assert.deepEqual(fixture.calls[0], ['historical-weather', 'hurghada']);
  assert.deepEqual(fixture.calls[1], ['ghcnh-observations', 'hurghada']);
  assert.deepEqual(additional, [['hurghada', { dmi: false, yr: true }]]);
  assert.deepEqual(globals, [{ dmi: false, yr: true }]);
  assert.equal(archivedMaps, 0);
  assert.deepEqual(fixture.calls.filter(([name]) => name === 'bbc-maps'), [['bbc-maps', '361291']]);
  assert.deepEqual(fixture.saved.filter(({ forecasts }) => forecasts?.length)
    .map(({ city, forecasts }) => [city, forecasts[0].source]).sort(),
    [['hurghada', 'met'], ['hurghada', 'yr'], ['hurghada', 'dmi'], ['hurghada', 'icon'], ['hurghada', 'ukmo'],
      ['hurghada', 'ecmwf'], ['hurghada', 'ecmwf-open-data'], ['hurghada', 'dwd-global'],
      ['hurghada', 'dwd-aicon'], ['hurghada', 'meteofrance'], ['hurghada', 'meteofrance-world'],
      ['hurghada', 'gfs'], ['hurghada', 'gefs-ensemble'], ['hurghada', 'gem'], ['hurghada', 'jma'], ['hurghada', 'cma'],
      ['hurghada', 'bbc']].sort());
  const actual = fixture.saved.find((entry) => entry.observations?.[0]?.source === 'open-meteo-reanalysis');
  assert.equal(actual.city, 'hurghada');
  assert.deepEqual(actual.observations[0], {
    source: 'open-meteo-reanalysis', sourceRetrievedAt: forecast.retrievedAt,
    observations: { model: 'ecmwf_ifs025', points }
  });
  const station = fixture.saved.find((entry) => entry.observations?.[0]?.source === 'noaa-ghcnh-hegn');
  assert.equal(station.city, 'hurghada');
  assert.deepEqual(station.observations[0].observations, { station: 'EGI0000HEGN', points });
  assert.deepEqual(fixture.errors, []);
  fixture.options.places = [cities.aarhus, cities.hurghada];
  fixture.options.mapEnabled = false;
  await createWeatherCollector(fixture.options).runOnce();
  assert.deepEqual(globals, [{ dmi: false, yr: true }, { dmi: true, yr: true }]);
});

test('mixed Danish and Hurghada collection keeps Danish DMI feeds only for Danish cities', async () => {
  const fixture = fixtures();
  fixture.options.places = [cities.aarhus, cities.hurghada];
  const additional = [];
  const globals = [];
  fixture.clients.collectAdditionalCityFeeds = async (id, { dmi, yr }) => additional.push([id, { dmi, yr }]);
  fixture.clients.collectAdditionalGlobalFeeds = async ({ dmi, yr }) => globals.push({ dmi, yr });
  await createWeatherCollector(fixture.options).runOnce();
  assert.deepEqual(additional.sort(), [
    ['aarhus', { dmi: true, yr: true }],
    ['hurghada', { dmi: false, yr: true }]
  ]);
  assert.deepEqual(globals, [{ dmi: true, yr: true }]);
  for (const name of ['met', 'yr', 'dmi', 'met-long', 'bbc', 'meteofrance', 'meteofrance-world',
    'ecmwf-open-data', 'dwd-global', 'dwd-aicon', 'gfs', 'gefs-ensemble', 'gem', 'jma', 'cma']) {
    assert.deepEqual(fixture.calls.filter(([job]) => job === name).map(([, id]) => id).sort(), ['aarhus', 'hurghada']);
  }
  assert.deepEqual(fixture.calls.filter(([job]) => job === 'historical-weather').map(([, id]) => id), ['hurghada']);
  for (const name of ['dmi-model', 'climate', 'climate-details', 'met-model', 'knmi',
    'chmi', 'dwd-eu', 'dwd-d2', 'dwd-d2-ruc', 'meteofrance-europe']) {
    assert.deepEqual(fixture.calls.filter(([job]) => job === name).map(([, id]) => id), ['aarhus']);
  }
  assert.deepEqual(fixture.errors, []);
});

test('GHCNh cooldown survives restart and a failed refresh does not replace archived observations', async (t) => {
  const directory = await mkdtemp(path.resolve('.env.ghcnh-collector-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const fixture = fixtures();
  fixture.options.places = [cities.hurghada];
  let time = Date.parse('2026-12-20T12:30:00Z');
  fixture.options.now = () => time;
  fixture.options.cache = createDmiSiteCache({ directory, now: () => time });
  await createWeatherCollector(fixture.options).runOnce();
  assert.equal(fixture.calls.filter(([name]) => name === 'ghcnh-observations').length, 1);
  const saved = fixture.saved.filter((entry) => entry.observations?.[0]?.source === 'noaa-ghcnh-hegn').length;
  let attempts = 0;
  fixture.clients.fetchHurghadaObservations = async ({ policy }) => {
    attempts++;
    policy.setMinimumDelay(48 * 60 * 60_000);
    throw new Error('test outage');
  };
  time += 60 * 60_000;
  fixture.options.cache = createDmiSiteCache({ directory, now: () => time });
  await createWeatherCollector(fixture.options).runOnce();
  assert.equal(attempts, 0);
  time += 11 * 60 * 60_000;
  await createWeatherCollector(fixture.options).runOnce();
  assert.equal(attempts, 1);
  assert.equal(fixture.saved.filter((entry) => entry.observations?.[0]?.source === 'noaa-ghcnh-hegn').length, saved);
  assert.ok(fixture.errors.some(([message]) => message.includes('test outage')));
  time += 24 * 60 * 60_000;
  await createWeatherCollector(fixture.options).runOnce();
  assert.equal(attempts, 1);
});

test('collects each station once independently of cities and persists separate station keys', async () => {
  const fixture = fixtures();
  fixture.options.places.push({ id: 'silkeborg' });
  fixture.options.stationPlaces = [...Object.values(stations), stations['06072']];
  const collector = createWeatherCollector(fixture.options);
  await collector.runOnce();
  assert.deepEqual(fixture.calls.filter(([name]) => name === 'station').map(([, id]) => id).sort(),
    Object.keys(stations).sort());
  const records = fixture.saved.filter((entry) => entry.observations?.[0]?.source.startsWith('dmi-') &&
    !entry.observations[0].source.startsWith('dmi-climate-'));
  assert.equal(records.length, Object.keys(stations).length);
  assert.ok(records.every((entry) => entry.city === undefined));
  assert.deepEqual(records.map((entry) => entry.observations[0].source).sort(),
    Object.keys(stations).map((id) => id === '06072' ? 'dmi-odum-06072' : `dmi-station-${id}`).sort());
  await collector.runOnce();
  assert.equal(fixture.calls.filter(([name]) => name === 'station').length, Object.keys(stations).length);
});

test('persists partial observations and enforces station cooldown after errors across restarts', async (t) => {
  const dir = await mkdtemp(path.resolve('.env.collector-station-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const fixture = fixtures();
  let time = Date.parse('2026-12-19T13:00:00Z');
  let calls = 0;
  fixture.clients.fetchDmiObservations = async () => {
    calls++;
    return {
      observations: { precip_past1h: { value: 0, observed: points[0].time } },
      observationError: 'temp_dry: HTTP 503', updatedAt: forecast.retrievedAt
    };
  };
  const create = () => createWeatherCollector({
    ...fixture.options, cache: createDmiSiteCache({ directory: dir, now: () => time })
  });
  await create().runOnce();
  assert.equal(calls, 1);
  assert.ok(fixture.saved.some((entry) => entry.observations?.[0]?.source === 'dmi-odum-06072' &&
    entry.observations[0].observations.precip_past1h.value === 0));
  assert.ok(fixture.errors.some(([message]) => message.includes('temp_dry: HTTP 503')));
  time += 15 * 60_000 - 1;
  await create().runOnce();
  assert.equal(calls, 1);
  time++;
  await create().runOnce();
  assert.equal(calls, 2);
});

test('records partial climate data, logs failures and continues collecting other cities', async () => {
  const fixture = fixtures();
  fixture.options.places.push({ id: 'silkeborg' });
  fixture.clients.getDmiClimate = async () => ({
    mean_temp: { error: 'temperature unavailable' },
    acc_precip: { data: { municipalityId: '0740', points: [{ value: 0 }] } },
    mean_wind_speed: { error: 'wind unavailable' }
  });
  fixture.clients.getYrSite = async () => ({ forecast: { error: 'yr unavailable' } });
  fixture.options.prune = async () => { throw new Error('disk full'); };
  const collector = createWeatherCollector(fixture.options);
  await collector.runOnce();
  assert.equal(fixture.saved.filter((entry) => entry.observations?.[0]?.source === 'dmi-climate-0740-acc-precip').length, 2);
  assert.ok(fixture.saved.some((entry) => entry.city === 'silkeborg' && entry.forecasts?.[0].source === 'ukmo'));
  assert.ok(fixture.errors.some(([message]) => message.includes('gammel vejrhistorik')));
  assert.ok(fixture.errors.some(([message]) => message.includes('yr unavailable')));
  assert.ok(fixture.errors.some(([message]) => message.includes('temperature unavailable')));
});

test('does not overlap cycles and stops between upstream jobs', async () => {
  const fixture = fixtures();
  let resume;
  let waiting;
  const started = new Promise((resolve) => { waiting = resolve; });
  fixture.options.spacing = 1;
  fixture.options.wait = () => new Promise((resolve) => { resume = resolve; waiting(); });
  const collector = createWeatherCollector(fixture.options);
  const first = collector.runOnce();
  await started;
  assert.equal(await collector.runOnce(), false);
  collector.stop();
  resume();
  assert.equal(await first, true);
  assert.deepEqual(fixture.calls, []);
});

test('shutdown waits for the current collection and prevents further jobs', async () => {
  const fixture = fixtures();
  let release;
  let started;
  const entered = new Promise((resolve) => { started = resolve; });
  fixture.options.prune = async () => {
    started();
    await new Promise((resolve) => { release = resolve; });
  };
  const collector = createWeatherCollector(fixture.options);
  const running = collector.runOnce();
  await entered;
  let stopped = false;
  const stopping = collector.stop().then(() => { stopped = true; });
  await Promise.resolve();
  assert.equal(stopped, false);
  release();
  await Promise.all([running, stopping]);
  assert.equal(stopped, true);
  assert.deepEqual(fixture.calls, []);
});

test('shutdown waits for an independent snapshot already in progress', async (t) => {
  const fixture = fixtures();
  const timers = [];
  t.mock.method(globalThis, 'setTimeout', (callback) => {
    const timer = { callback, unref() {} };
    timers.push(timer);
    return timer;
  });
  t.mock.method(globalThis, 'clearTimeout', () => {});
  let release;
  fixture.options.snapshotCached = () => new Promise((resolve) => { release = resolve; });
  const collector = createWeatherCollector(fixture.options);
  collector.start();
  const snapshot = timers[1].callback();
  let stopped = false;
  const stopping = collector.stop().then(() => { stopped = true; });
  await Promise.resolve();
  assert.equal(stopped, false);
  release();
  await Promise.all([snapshot, stopping]);
  assert.equal(stopped, true);
});

test('randomizes job order and spacing to spread requests', async () => {
  const first = fixtures();
  const second = fixtures();
  const firstWaits = [];
  const secondWaits = [];
  first.options.random = () => 0;
  second.options.random = () => 0.999;
  first.options.spacing = second.options.spacing = 1_000;
  first.options.wait = async (ms) => { firstWaits.push(ms); };
  second.options.wait = async (ms) => { secondWaits.push(ms); };
  await createWeatherCollector(first.options).runOnce();
  await createWeatherCollector(second.options).runOnce();
  assert.notDeepEqual(first.calls.map(([name]) => name), second.calls.map(([name]) => name));
  assert.equal(firstWaits.length, first.calls.length);
  assert.ok(firstWaits.every((ms) => ms === 1_000));
  assert.ok(secondWaits.every((ms) => ms > 2_900 && ms < 3_000));
});

test('continues collecting other sources while a large radar series is downloading', async () => {
  const fixture = fixtures();
  fixture.options.mapEnabled = true;
  fixture.options.mapSpacing = 0;
  fixture.options.wait = async () => {};
  fixture.options.mapClient = { area: async () => {}, capabilities: async () => {}, forecast: async () => {} };
  fixture.options.nextMapLocation = async () => newDmiMapIds[0];
  let release;
  let otherStarted;
  let radarStarted;
  const other = new Promise((resolve) => { otherStarted = resolve; });
  const radar = new Promise((resolve) => { radarStarted = resolve; });
  fixture.clients.collectDmiRadarFrame = () => {
    radarStarted();
    return new Promise((resolve) => { release = resolve; });
  };
  fixture.clients.fetchRadarTimeline = async () => { otherStarted(); };
  const running = createWeatherCollector(fixture.options).runOnce();
  await Promise.all([other, radar]);
  assert.equal(typeof release, 'function');
  release();
  await running;
});

test('repeats image collection independently while the regular provider round is still running', async (t) => {
  const fixture = fixtures();
  const timers = [];
  t.mock.method(globalThis, 'setTimeout', (callback, delay) => {
    const timer = { callback, delay, unref() {} };
    timers.push(timer);
    return timer;
  });
  t.mock.method(globalThis, 'clearTimeout', () => {});
  fixture.options.mapEnabled = true;
  fixture.options.mapSpacing = 0;
  fixture.options.spacing = 0;
  fixture.options.wait = async () => {};
  fixture.options.mapClient = { area: async () => {}, capabilities: async () => {}, forecast: async () => {} };
  fixture.options.cache = async (_key, load) => ({ data: await load({ setMinimumDelay() {} }) });
  fixture.options.logger = { error: (...args) => fixture.errors.push(args) };
  let imageCollections = 0;
  fixture.clients.collectDmiMapImage = async () => { imageCollections++; };
  let releaseMain;
  let mainStarted;
  const started = new Promise((resolve) => { mainStarted = resolve; });
  fixture.clients.fetchMetForecast = async () => {
    mainStarted();
    await new Promise((resolve) => { releaseMain = resolve; });
    return { forecastExtended: points };
  };
  const collector = createWeatherCollector(fixture.options);
  collector.start();
  const mainCycle = timers[0].callback();
  try {
    await started;
    assert.equal(imageCollections, 5);
    await timers[1].callback();
    assert.equal(imageCollections, 10);
  } finally {
    releaseMain();
    await mainCycle;
    await collector.stop();
  }
});

test('a cached legacy image group does not suppress independent current-image jobs', async () => {
  const fixture = fixtures();
  await fixture.cache('collector-dmi-map-images', async (policy) => {
    policy.setMinimumDelay(15 * 60_000);
    return { saved: true };
  });
  const kinds = [];
  fixture.clients.collectDmiMapImage = async (_policy, _shouldStop, kind) => kinds.push(kind);
  fixture.options.mapEnabled = true;
  fixture.options.mapSpacing = 0;
  fixture.options.wait = async () => {};
  fixture.options.mapClient = { area: async () => {}, capabilities: async () => {}, forecast: async () => {} };
  fixture.options.nextMapLocation = async () => newDmiMapIds[0];
  await createWeatherCollector(fixture.options).runOnce();
  assert.deepEqual(kinds, ['pressure', 'radar', 'satellite', 'base-osm', 'base-states']);
  assert.deepEqual(fixture.calls.filter(([name]) => name === 'bbc-maps'), [['bbc-maps', '']]);
  assert.deepEqual(fixture.errors, []);
});

test('samples cached JSON every 15 minutes even while a collection round is running', async (t) => {
  const fixture = fixtures();
  const timers = [];
  t.mock.method(globalThis, 'setTimeout', (callback, delay) => {
    const timer = { callback, delay, unref() {} };
    timers.push(timer);
    return timer;
  });
  t.mock.method(globalThis, 'clearTimeout', () => {});
  let release;
  let started;
  const startedPromise = new Promise((resolve) => { started = resolve; });
  fixture.options.spacing = 1;
  fixture.options.wait = () => new Promise((resolve) => { release = resolve; started(); });
  let snapshots = 0;
  fixture.options.snapshotCached = async () => { snapshots++; };
  const collector = createWeatherCollector(fixture.options);
  collector.start();
  assert.equal(timers[1].delay, 15 * 60_000);
  const collecting = timers[0].callback();
  await startedPromise;
  await timers[1].callback();
  assert.equal(snapshots, 1);
  assert.equal(timers[2].delay, 15 * 60_000);
  collector.stop();
  release();
  await collecting;
});

test('stores all city forecasts and municipality observations in SQLite', async (t) => {
  const dir = await mkdtemp(path.resolve('.env.collector-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const history = createForecastHistory({ directory: dir, now: () => Date.parse('2026-12-19T13:30:00Z') });
  const fixture = fixtures();
  fixture.options.places.push({ id: 'silkeborg' });
  fixture.options.save = (value) => recordHistory(value, history);
  fixture.options.prune = () => history.cleanup();
  const collector = createWeatherCollector(fixture.options);
  await collector.runOnce();
  assert.deepEqual(fixture.errors, []);
  const db = new DatabaseSync(path.join(dir, 'history.sqlite'), { readOnly: true });
  try {
    const records = db.prepare('SELECT kind, city, source, record FROM snapshots').all();
    assert.equal(records.length, 55);
    for (const id of ['aarhus', 'silkeborg']) {
      assert.equal(records.filter((row) => row.kind === 'forecast' && row.city === id).length, 24);
      assert.ok(records.some((row) => row.city === id && row.source === 'gefs-ensemble'));
      assert.equal(records.filter((row) => row.city === id && row.source.startsWith('dmi-climate-')).length, 3);
    }
    assert.equal(records.filter((row) => row.source === 'dmi-odum-06072').length, 1);
  } finally {
    db.close();
  }
});

test('starts collection without a page request and can be stopped', async () => {
  const fixture = fixtures();
  let started;
  const startedPromise = new Promise((resolve) => { started = resolve; });
  fixture.options.places = [];
  fixture.options.prune = async () => { started(); };
  const collector = createWeatherCollector(fixture.options);
  const timeout = setTimeout(() => started(new Error('Collector started too late')), 2_000);
  collector.start();
  collector.start();
  const result = await startedPromise;
  clearTimeout(timeout);
  collector.stop();
  assert.equal(result, undefined);
});

test('schedules rounds at least 15 minutes apart with random additional delay', async (t) => {
  const fixture = fixtures();
  fixture.options.places = [];
  let time = 0;
  let random = 0;
  fixture.options.now = () => time;
  fixture.options.random = () => random;
  const timers = [];
  t.mock.method(globalThis, 'setTimeout', (callback, delay) => {
    const timer = { callback, delay, unref() {} };
    timers.push(timer);
    return timer;
  });
  t.mock.method(globalThis, 'clearTimeout', () => {});

  const collector = createWeatherCollector(fixture.options);
  collector.start();
  assert.equal(timers[0].delay, 0);
  await timers[0].callback();
  assert.equal(timers[1].delay, 15 * 60_000);
  time += timers[1].delay;
  random = 0.999;
  await timers[1].callback();
  assert.ok(timers[2].delay >= 15 * 60_000);
  assert.ok(timers[2].delay < 17 * 60_000);
  collector.stop();
});

test('persists the minimum collection interval across restarts', async (t) => {
  const dir = await mkdtemp(path.resolve('.env.collector-cache-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const fixture = fixtures();
  let time = Date.parse('2026-12-19T13:00:00Z');
  const create = () => createWeatherCollector({
    ...fixture.options,
    cache: createDmiSiteCache({ directory: dir, now: () => time })
  });
  await create().runOnce();
  assert.equal(fixture.calls.length, 32);
  time += 15 * 60_000 - 1;
  await create().runOnce();
  assert.equal(fixture.calls.length, 32);
  time++;
  await create().runOnce();
  assert.equal(fixture.calls.length, 63);
  assert.equal(fixture.calls.filter(([name]) => name === 'gefs-ensemble').length, 1);
});

test('collects DMI image frames through the persistent 15-minute collector cooldown', async (t) => {
  const dir = await mkdtemp(path.resolve('.env.collector-dmi-image-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const fixture = fixtures();
  let time = Date.parse('2026-12-19T13:00:00Z');
  let imageCollections = 0;
  let satelliteCollections = 0;
  let wmsCollections = 0;
  fixture.clients.collectDmiRadarFrame = async () => { imageCollections++; };
  fixture.clients.collectDmiSatelliteFrames = async () => { satelliteCollections++; };
  fixture.clients.collectDmiWmsFrames = async () => { wmsCollections++; };
  const create = () => createWeatherCollector({
    ...fixture.options,
    mapEnabled: true,
    mapSpacing: 0,
    wait: async () => {},
    mapClient: { area: async () => {}, capabilities: async () => {}, forecast: async () => {} },
    nextMapLocation: async () => newDmiMapIds[0],
    cache: createDmiSiteCache({ directory: dir, now: () => time })
  });
  await create().runOnce();
  assert.equal(imageCollections, 1);
  assert.equal(satelliteCollections, 5);
  assert.equal(wmsCollections, 16);
  time += 15 * 60_000 - 1;
  await create().runOnce();
  assert.equal(imageCollections, 1);
  assert.equal(satelliteCollections, 5);
  assert.equal(wmsCollections, 16);
  time++;
  await create().runOnce();
  assert.equal(imageCollections, 2);
  assert.equal(satelliteCollections, 10);
  assert.equal(wmsCollections, 32);
});

test('stale radar and satellite locks do not block sibling image resources', async (t) => {
  const dir = await mkdtemp(path.resolve('.env.collector-dmi-image-lock-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(path.join(dir, 'collector-dmi-radar-frame.lock'));
  await mkdir(path.join(dir, 'collector-dmi-satellite-msg-hrv.lock'));
  await mkdir(path.join(dir, 'collector-dmi-wms-radar.lock'));
  const fixture = fixtures();
  let radarCollections = 0;
  const satelliteCollections = [];
  const wmsCollections = [];
  fixture.clients.collectDmiRadarFrame = async () => { radarCollections++; };
  fixture.clients.collectDmiSatelliteFrames = async (_policy, _shouldStop, layer) => { satelliteCollections.push(layer); };
  fixture.clients.collectDmiWmsFrames = async (_policy, _shouldStop, layer) => { wmsCollections.push(layer); };
  const collector = createWeatherCollector({
    ...fixture.options,
    mapEnabled: true,
    mapSpacing: 0,
    wait: async () => {},
    mapClient: { area: async () => {}, capabilities: async () => {}, forecast: async () => {} },
    nextMapLocation: async () => newDmiMapIds[0],
    cache: createDmiSiteCache({ directory: dir })
  });
  await collector.runOnce();
  assert.deepEqual(satelliteCollections, ['msg_ir', 'cloud_top', 'sattest', 'hr_overview']);
  assert.deepEqual(wmsCollections, dmiWmsLayers.filter(({ id }) => id !== 'radar').map(({ id }) => id));
  assert.equal(radarCollections, 0);
  assert.ok(fixture.errors.some(([message]) => message.includes('collector-dmi-radar-frame')));
  assert.ok(fixture.errors.some(([message]) => message.includes('collector-dmi-satellite-msg-hrv')));
  assert.ok(fixture.errors.some(([message]) => message.includes('collector-dmi-wms-radar')));
});

test('preserves radar Retry-After across collection rounds', async (t) => {
  const dir = await mkdtemp(path.resolve('.env.collector-dmi-retry-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const fixture = fixtures();
  let time = Date.parse('2026-12-19T13:00:00Z');
  let calls = 0;
  fixture.clients.collectDmiRadarFrame = async (policy) => {
    calls++;
    policy.setMinimumDelay(60 * 60_000);
    throw new Error('DMI HTTP 429');
  };
  const create = () => createWeatherCollector({
    ...fixture.options, mapEnabled: true, mapSpacing: 0, wait: async () => {},
    mapClient: { area: async () => {}, capabilities: async () => {}, forecast: async () => {} },
    nextMapLocation: async () => newDmiMapIds[0],
    cache: createDmiSiteCache({ directory: dir, now: () => time })
  });
  await create().runOnce();
  time += 15 * 60_000;
  await create().runOnce();
  assert.equal(calls, 1);
  time += 45 * 60_000;
  await create().runOnce();
  assert.equal(calls, 2);

  let satelliteCalls = 0;
  let radarCalls = 0;
  fixture.clients.collectDmiSatelliteFrames = async (policy) => {
    satelliteCalls++;
    policy.setMinimumDelay(60 * 60_000);
    const error = new Error('DMI HTTP 429');
    error.throttled = true;
    throw error;
  };
  fixture.clients.collectDmiRadarFrame = async () => { radarCalls++; };
  const createSatellite = () => createWeatherCollector({
    ...fixture.options, mapEnabled: true, mapSpacing: 0, wait: async () => {},
    mapClient: { area: async () => {}, capabilities: async () => {}, forecast: async () => {} },
    nextMapLocation: async () => newDmiMapIds[0],
    cache: createDmiSiteCache({ directory: path.join(dir, 'satellite'), now: () => time })
  });
  await createSatellite().runOnce();
  time += 15 * 60_000;
  await createSatellite().runOnce();
  assert.equal(satelliteCalls, 2);
  assert.equal(radarCalls, 2);
  time += 45 * 60_000;
  await createSatellite().runOnce();
  assert.equal(satelliteCalls, 4);
  assert.equal(radarCalls, 3);
});

test('queues bounded 503 retries with increasing delays and stops after success', async (t) => {
  const dir = await mkdtemp(path.resolve('.env.collector-retry-queue-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const timers = [];
  t.mock.method(globalThis, 'setTimeout', (callback, delay) => {
    const timer = { callback, delay, cleared: false, unref() {} };
    timers.push(timer);
    return timer;
  });
  t.mock.method(globalThis, 'clearTimeout', (timer) => { timer.cleared = true; });
  const fire = async (timer) => { timer.cleared = true; await timer.callback(); };
  const retryTimer = (delay) => timers.findLast((timer) => !timer.cleared && timer.delay === delay);
  const fixture = fixtures();
  let time = Date.parse('2026-12-19T13:00:00Z');
  let calls = 0;
  fixture.clients.collectDmiRadarFrame = async () => {
    calls++;
    if (calls <= 2) {
      const error = new Error('DMI HTTP 503');
      error.throttled = true;
      error.httpStatus = 503;
      throw error;
    }
  };
  const collector = createWeatherCollector({
    ...fixture.options, now: () => time, mapEnabled: true, mapSpacing: 0, spacing: 0,
    wait: async () => {}, cache: createDmiSiteCache({ directory: dir, now: () => time })
  });
  collector.start();
  try {
    await fire(timers[1]);
    assert.equal(calls, 1);
    const first = retryTimer(5 * 60_000);
    assert.ok(first);
    time += 5 * 60_000 - 1;
    await fire(first);
    assert.equal(calls, 1);
    assert.ok(retryTimer(1));
    time++;
    await fire(retryTimer(1));
    assert.equal(calls, 2);
    assert.ok(retryTimer(10 * 60_000));
    time += 10 * 60_000;
    await fire(retryTimer(10 * 60_000));
    assert.equal(calls, 3);
    assert.equal(retryTimer(20 * 60_000), undefined);
  } finally {
    await collector.stop();
  }
});

test('restores a queued 429 retry after restart without bypassing Retry-After', async (t) => {
  const dir = await mkdtemp(path.resolve('.env.collector-retry-restart-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const timers = [];
  t.mock.method(globalThis, 'setTimeout', (callback, delay) => {
    const timer = { callback, delay, cleared: false, unref() {} };
    timers.push(timer);
    return timer;
  });
  t.mock.method(globalThis, 'clearTimeout', (timer) => { timer.cleared = true; });
  const fire = async (timer) => { timer.cleared = true; await timer.callback(); };
  const retryTimer = (delay) => timers.findLast((timer) => !timer.cleared && timer.delay === delay);
  const fixture = fixtures();
  let time = Date.parse('2026-12-19T13:00:00Z');
  let calls = 0;
  fixture.clients.collectDmiRadarFrame = async (policy) => {
    calls++;
    if (calls === 1) {
      policy.setMinimumDelay(60 * 60_000);
      const error = new Error('DMI HTTP 429');
      error.throttled = true;
      error.httpStatus = 429;
      throw error;
    }
  };
  const create = () => createWeatherCollector({
    ...fixture.options, now: () => time, mapEnabled: true, mapSpacing: 0, spacing: 0,
    wait: async () => {}, cache: createDmiSiteCache({ directory: dir, now: () => time })
  });
  const first = create();
  first.start();
  await fire(timers[1]);
  assert.equal(calls, 1);
  const pending = retryTimer(60 * 60_000);
  assert.ok(pending);
  await first.stop();
  assert.equal(pending.cleared, true);

  const restarted = create();
  const start = timers.length;
  restarted.start();
  try {
    await fire(timers[start + 1]);
    assert.equal(calls, 1);
    const restored = retryTimer(60 * 60_000);
    assert.ok(restored);
    time += 60 * 60_000 - 1;
    await fire(restored);
    assert.equal(calls, 1);
    time++;
    await fire(retryTimer(1));
    assert.equal(calls, 2);
  } finally {
    await restarted.stop();
  }
});

test('limits rapid 429 retries even without a Retry-After header', async (t) => {
  const dir = await mkdtemp(path.resolve('.env.collector-retry-limit-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const timers = [];
  t.mock.method(globalThis, 'setTimeout', (callback, delay) => {
    const timer = { callback, delay, cleared: false, unref() {} };
    timers.push(timer);
    return timer;
  });
  t.mock.method(globalThis, 'clearTimeout', (timer) => { timer.cleared = true; });
  const fire = async (timer) => { timer.cleared = true; await timer.callback(); };
  const retryTimer = (delay) => timers.findLast((timer) => !timer.cleared && timer.delay === delay);
  const fixture = fixtures();
  let time = Date.parse('2026-12-19T13:00:00Z');
  let calls = 0;
  fixture.clients.collectDmiRadarFrame = async () => {
    calls++;
    const error = new Error('DMI HTTP 429');
    error.throttled = true;
    error.httpStatus = 429;
    throw error;
  };
  const collector = createWeatherCollector({
    ...fixture.options, now: () => time, mapEnabled: true, mapSpacing: 0, spacing: 0,
    wait: async () => {}, cache: createDmiSiteCache({ directory: dir, now: () => time })
  });
  collector.start();
  try {
    await fire(timers[1]);
    for (const delay of [15, 15, 20]) {
      const timer = retryTimer(delay * 60_000);
      assert.ok(timer);
      time += delay * 60_000;
      await fire(timer);
    }
    assert.equal(calls, 4);
    assert.equal(retryTimer(40 * 60_000), undefined);
  } finally {
    await collector.stop();
  }
});

test('limits independent image jobs to two workers', async () => {
  const fixture = fixtures();
  let active = 0;
  let maximum = 0;
  let calls = 0;
  async function collect() {
    active++;
    maximum = Math.max(maximum, active);
    calls++;
    await new Promise((resolve) => setImmediate(resolve));
    active--;
    return { saved: 0, attempts: 0 };
  }
  fixture.clients.collectDmiMapImage = collect;
  fixture.clients.collectDmiRadarFrame = collect;
  fixture.clients.collectDmiSatelliteFrames = collect;
  fixture.clients.collectDmiWmsFrames = collect;
  fixture.clients.collectDmiClimateMaps = collect;
  const collector = createWeatherCollector({
    ...fixture.options, mapEnabled: true, mapSpacing: 0, wait: async () => {},
    mapClient: { area: async () => {}, capabilities: async () => {}, forecast: async () => {} },
    nextMapLocation: async () => newDmiMapIds[0]
  });
  await collector.runOnce();
  assert.equal(maximum, 2);
  assert.equal(active, 0);
  assert.equal(calls, 28);
});

test('rotates all new map locations across restarts, caches each resource and archives only actual responses', async (t) => {
  const dir = await mkdtemp(path.resolve('.env.collector-map-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const fixture = fixtures();
  let time = Date.parse('2026-12-19T13:00:00Z');
  const history = createRawWeatherHistory({ directory: dir, now: () => time });
  const calls = [];
  const xml = '<?xml version="1.0"?><WMT_MS_Capabilities><Capability/></WMT_MS_Capabilities>';
  const fetchImpl = async (input) => {
    const url = String(input);
    calls.push(url);
    return new Response(url.includes('GetCapabilities') ? xml : ' { "complete": [1, null, "æ"] } ');
  };
  const getCapabilities = createDmiCapabilitiesClient({
    fetchImpl, archive: history, now: () => time,
    cache: createDmiSiteCache({ directory: path.join(dir, 'cache'), now: () => time })
  });
  const client = createDmiMapClient({
    archive: history, now: () => time, fetchImpl, getCapabilities
  });
  const create = () => createWeatherCollector({
    ...fixture.options, mapEnabled: true, mapSpacing: 0, mapClient: client,
    nextMapLocation: () => history.nextDmiMapLocation(newDmiMapIds),
    cache: createDmiSiteCache({ directory: path.join(dir, 'cache'), now: () => time })
  });
  assert.equal(new Set(dmiMapIds).size, 494);
  assert.equal(newDmiMapIds.length, 491);
  assert.deepEqual(dmiMapIds.filter((id) => !newDmiMapIds.includes(id)).sort(), ['2614030', '2620956', '2624652']);
  await create().runOnce();
  assert.equal(calls.filter((url) => url.includes('cmd=llj')).length, 20);
  assert.equal(calls.length, 33);
  let rows = await history.list({ source: 'dmi-map' });
  assert.equal(rows.length, 33);
  const capability = rows.find((row) => row.resource === 'wms-capabilities');
  assert.deepEqual(JSON.parse(capability.payloadJson), { xml });
  assert.deepEqual(JSON.parse(rows.find((row) => row.resource.startsWith('forecast-')).payloadJson),
    { complete: [1, null, 'æ'] });
  assert.deepEqual(JSON.parse(rows.find((row) => row.resource.startsWith('area-')).payloadJson),
    { complete: [1, null, 'æ'] });
  assert.deepEqual(rows.filter((row) => row.resource.startsWith('area-')).map((row) => row.resource).sort(),
    dmiMapAreas.map((area) => `area-${area.replaceAll('/', '-').replaceAll('.', '_')}`).sort());

  // A restart inside the cooldown advances the rotation, but reuses the four fixed resources.
  await create().runOnce();
  assert.equal(calls.length, 53);
  assert.equal(calls.filter((url) => url.includes('GetCapabilities')).length, 1);
  for (let i = 0; i < 6; i++) {
    time += 16 * 60_000;
    const before = calls.length;
    await create().runOnce();
    assert.equal(calls.slice(before).filter((url) => url.includes('cmd=llj')).length, 20);
  }
  const forecasts = calls.filter((url) => url.includes('cmd=llj')).map((url) => new URL(url).searchParams.get('id'));
  assert.equal(new Set(forecasts).size, 160);
  assert.ok(forecasts.every((id) => newDmiMapIds.includes(id)));
  rows = await history.list({ source: 'dmi-map' });
  const beforeSnapshot = rows.length;
  const resources = new Set(rows.map((row) => row.resource)).size;
  await history.save({ source: 'other', resource: 'forecast', fetchedAt: new Date(time).toISOString(), payload: { ok: true } });
  time += 16 * 60_000;
  assert.equal((await history.snapshotLatest()).created, resources + 1);
  assert.equal((await history.list({ source: 'dmi-map' })).length, beforeSnapshot + resources);
  assert.equal((await history.list({ source: 'other' })).length, 2);
  time += 31 * 24 * 60 * 60_000;
  await history.cleanup();
  assert.equal((await history.list({ source: 'dmi-map' })).length, 0);
});

test('archives the complete DMI map forecast rather than only the plotted period', async () => {
  const saved = [];
  const payload = {
    id: '2610319',
    timeserie: Array.from({ length: 97 }, (_, index) => ({ time: index, temp: index })),
    aggData: [{ minTemp: 1 }],
    sixHourSymbols: [{ symbol: 2 }],
    twelveHourSymbols: [{ symbol: 3 }]
  };
  const client = createDmiMapClient({
    fetchImpl: async (url) => {
      assert.equal(new URL(url).searchParams.get('id'), '2610319');
      return Response.json(payload);
    },
    archive: { save: async (record) => saved.push(record) }
  });
  await client.forecast('2610319');
  assert.equal(saved.length, 1);
  assert.equal(saved[0].source, 'dmi-map');
  assert.equal(saved[0].resource, 'forecast-2610319');
  assert.deepEqual(saved[0].payload, payload);
});

test('logs unavailable map services, continues other resources and spreads map requests', async () => {
  const fixture = fixtures();
  fixture.options.places.push({ id: 'silkeborg' }, { id: 'hadsten' });
  const waits = [];
  const collected = [];
  let next = 0;
  const mapClient = {
    area: async (area) => { collected.push(area); if (area === dmiMapAreas[0]) throw new Error('HTTP 503'); },
    capabilities: async () => { throw new Error('XML unavailable'); },
    forecast: async (id) => { collected.push(id); if (next === 1) throw new Error('forecast offline'); }
  };
  await createWeatherCollector({
    ...fixture.options, mapEnabled: true, mapClient, mapSpacing: 5_000,
    nextMapLocation: async () => newDmiMapIds[next++],
    wait: async (ms) => waits.push(ms), random: () => 0.5
  }).runOnce();
  assert.equal(collected.length, dmiMapAreas.length + 20);
  assert.equal(waits.filter((delay) => delay === 10_000).length, 61);
  assert.ok(fixture.errors.some(([message]) => message.includes('HTTP 503')));
  assert.ok(fixture.errors.some(([message]) => message.includes('XML unavailable')));
  assert.ok(fixture.errors.some(([message]) => message.includes('forecast offline')));
});

test('rejects failed or malformed map responses without archiving them', async () => {
  const saved = [];
  let response = new Response('unavailable', { status: 503 });
  const fetchImpl = async () => response;
  const archive = { save: async (value) => saved.push(value) };
  const getCapabilities = createDmiCapabilitiesClient({
    fetchImpl, archive,
    cache: async (_key, load) => {
      try { return { data: await load({ setMinimumDelay() {} }) }; }
      catch (error) { return { error: error.message }; }
    }
  });
  const client = createDmiMapClient({ fetchImpl, archive, getCapabilities });
  await assert.rejects(client.area(dmiMapAreas[0]), /HTTP 503/);
  response = new Response('not json');
  await assert.rejects(client.forecast(newDmiMapIds[0]), /invalid JSON/);
  response = new Response('<ServiceExceptionReport/>');
  await assert.rejects(client.capabilities(), /invalid WMS capabilities/);
  assert.deepEqual(saved, []);
});

async function sharedCapabilitiesFixture(t) {
  const dir = await mkdtemp(path.resolve('.env.shared-capabilities-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const fixture = fixtures();
  const state = { time: Date.parse('2026-12-19T13:00:00Z'), calls: 0, images: 0, fail: false };
  const now = () => state.time;
  const history = createRawWeatherHistory({ directory: dir, now });
  const reference = new Date(state.time).toISOString();
  const times = Array.from({ length: 19 }, (_, i) => new Date(state.time + i * 300_000).toISOString());
  const xml = `<WMT_MS_Capabilities><Capability><Layer><Layer><Name>nowcast_radar</Name>
    <Extent name="time">${times.join(',')}</Extent>
    <Extent name="reference_time" default="${reference}">${reference}</Extent>
    </Layer></Layer></Capability></WMT_MS_Capabilities>`;
  const png = new PNG({ width: 512, height: 512 });
  png.data.fill(255);
  png.data.set([22, 225, 206, 255], 0);
  const wet = PNG.sync.write(png);
  const fetchCapabilities = async (url) => {
    assert.equal(url.searchParams.get('REQUEST'), 'GetCapabilities');
    state.calls++;
    return state.fail ? new Response('unavailable', { status: 503 }) : new Response(xml);
  };
  const capabilitiesClient = () => createDmiCapabilitiesClient({
    fetchImpl: fetchCapabilities, archive: history, now,
    cache: createDmiSiteCache({ directory: path.join(dir, 'collector-cache'), now })
  });
  const rain = () => createRainAlertClient(async (url) => {
    assert.equal(url.searchParams.get('REQUEST'), 'GetMap');
    state.images++;
    return new Response(wet, { headers: { 'content-type': 'image/png' } });
  }, now, { getCapabilities: capabilitiesClient() });
  let index = 0;
  const collector = () => createWeatherCollector({
    ...fixture.options, mapEnabled: true, mapSpacing: 0,
    cache: createDmiSiteCache({ directory: path.join(dir, 'collector-cache'), now }),
    nextMapLocation: async () => newDmiMapIds[index++ % newDmiMapIds.length],
    mapClient: { area: async () => {}, forecast: async () => {}, capabilities: capabilitiesClient() }
  });
  return { state, history, fixture, rain, collector, xml };
}

test('collector and rain alert share capabilities and cooldown across restarts without duplicate archives', async (t) => {
  const { state, history, fixture, rain, collector, xml } = await sharedCapabilitiesFixture(t);
  await collector().runOnce();
  assert.equal(state.calls, 1);
  const first = (await history.list({ source: 'dmi-map', resource: 'wms-capabilities' }))[0];
  assert.deepEqual(JSON.parse(first.payloadJson), { xml });
  const alert = rain();
  assert.equal((await alert()).firstRain, new Date(state.time).toISOString());
  assert.equal(state.calls, 1);
  assert.equal(state.images, 3);

  state.time += 5 * 60_000;
  assert.equal((await alert()).firstRain, new Date(state.time).toISOString());
  assert.equal(state.calls, 1);
  assert.equal(state.images, 6);
  await collector().runOnce();
  assert.equal(state.calls, 1);
  assert.deepEqual(await history.list({ source: 'dmi-map', resource: 'wms-capabilities' }), [first]);

  state.time += 10 * 60_000 - 1;
  await rain()();
  assert.equal(state.calls, 1);
  state.time++;
  await Promise.all([collector().runOnce(), rain()()]);
  assert.equal(state.calls, 2);
  const rows = await history.list({ source: 'dmi-map', resource: 'wms-capabilities' });
  assert.equal(rows.length, 2);
  assert.equal(rows[0].fetchedAt, first.fetchedAt);
  assert.equal(rows[1].fetchedAt, new Date(state.time).toISOString());
  assert.deepEqual(fixture.errors, []);
});

test('shared failed capabilities are cached across restarts and do not stop the collector', async (t) => {
  const { state, history, fixture, rain, collector } = await sharedCapabilitiesFixture(t);
  state.fail = true;
  await assert.rejects(rain()(), /HTTP 503/);
  await collector().runOnce();
  assert.equal(state.calls, 1);
  assert.ok(fixture.errors.some(([message]) => message.includes('HTTP 503')));
  assert.ok(fixture.calls.some(([name]) => name === 'met'));
  assert.equal((await history.list({ source: 'dmi-map' })).length, 0);
  state.time += 15 * 60_000 - 1;
  await assert.rejects(rain()(), /HTTP 503/);
  assert.equal(state.calls, 1);
  state.time++;
  state.fail = false;
  await collector().runOnce();
  assert.equal(state.calls, 2);
  assert.equal((await history.list({ source: 'dmi-map', resource: 'wms-capabilities' })).length, 1);
  await rain()();
  assert.equal(state.calls, 2);
});

test('shared capabilities propagate 503 Retry-After through their persistent cache', async (t) => {
  const dir = await mkdtemp(path.resolve('.env.capabilities-retry-after-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let time = Date.parse('2026-12-19T13:00:00Z');
  let calls = 0;
  const create = () => createDmiCapabilitiesClient({
    now: () => time, cache: createDmiSiteCache({ directory: dir, now: () => time }),
    archiveOnly: () => false,
    fetchImpl: async () => {
      calls++;
      return new Response(null, { status: 503, headers: { 'Retry-After': new Date(time + 60 * 60_000).toUTCString() } });
    }
  });
  const expected = time + 60 * 60_000;
  for (const getCapabilities of [create(), create()]) {
    await assert.rejects(getCapabilities(), (error) =>
      error.throttled === true && error.httpStatus === 503 && error.retryAt === expected);
  }
  assert.equal(calls, 1);
});

test('rain alert can populate the persistent capabilities cache for the collector', async (t) => {
  const { state, history, rain, collector } = await sharedCapabilitiesFixture(t);
  await rain()();
  const [snapshot] = await history.list({ source: 'dmi-map', resource: 'wms-capabilities' });
  assert.equal(state.calls, 1);
  state.time += 60_000;
  await collector().runOnce();
  assert.equal(state.calls, 1);
  assert.deepEqual(await history.list({ source: 'dmi-map', resource: 'wms-capabilities' }), [snapshot]);
});

test('preserves the previous collector capabilities cooldown when upgrading the cache format', async (t) => {
  const dir = await mkdtemp(path.resolve('.env.legacy-capabilities-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let time = Date.parse('2026-12-19T13:00:00Z');
  const now = () => time;
  const archive = createRawWeatherHistory({ directory: dir, now });
  const xml = '<WMT_MS_Capabilities><Capability/></WMT_MS_Capabilities>';
  const fetchedAt = new Date(time).toISOString();
  await archive.save({ source: 'dmi-map', resource: 'wms-capabilities', fetchedAt, payload: { xml, fetchedAt } });
  const cache = createDmiSiteCache({ directory: path.join(dir, 'cache'), now });
  await cache('collector-dmi-map-capabilities', async (policy) => {
    policy.setMinimumDelay(15 * 60_000);
    return { saved: true };
  });
  let requests = 0;
  const getCapabilities = createDmiCapabilitiesClient({
    cache: createDmiSiteCache({ directory: path.join(dir, 'cache'), now }), archive, now,
    fetchImpl: async () => { requests++; return new Response(xml); }
  });
  time += 15 * 60_000 - 1;
  assert.deepEqual(await getCapabilities(), { xml, fetchedAt });
  assert.equal(requests, 0);
  time++;
  assert.deepEqual(await getCapabilities(), { xml, fetchedAt: new Date(time).toISOString() });
  assert.equal(requests, 1);
  assert.equal((await archive.list({ source: 'dmi-map', resource: 'wms-capabilities' })).length, 2);
});
