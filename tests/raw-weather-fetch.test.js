import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createArchivedWeatherFetch, fetchArchivedWeather, runWithLiveWeather } from '../src/lib/server/raw-weather-fetch.js';
import { createRawWeatherHistory, rawWeatherHistory } from '../src/lib/server/raw-weather-history.js';
import { createMetClient } from '../src/lib/server/met.js';
import { createDmiSiteCache } from '../src/lib/server/dmi-site-cache.js';
import { createIconClient } from '../src/lib/server/icon.js';
import { createOpenMeteoForecastClient } from '../src/lib/server/open-meteo-forecast.js';
import { createObservationClient, fetchDmiObservations } from '../src/lib/server/weather.js';
import { recordHistory } from '../src/lib/server/history-recording.js';
import { cities } from '../src/lib/cities.js';
import { stations } from '../src/lib/stations.js';
import { createRainviewerClient } from '../src/lib/server/rainviewer.js';

const fetchedAt = '2026-12-19T12:34:56.000Z';

test('archives BBC forecast JSON per verified city and replays it without a network request', async () => {
  const saved = [];
  let live = true;
  const archive = {
    save: async (record) => saved.push(record),
    latest: async ({ source, resource, city }) => {
      const record = saved.find((item) => item.source === source && item.resource === resource && item.city === city);
      return record && { payloadJson: JSON.stringify(record.payload), fetchedAt: record.fetchedAt };
    }
  };
  const wrapped = createArchivedWeatherFetch({
    archive, archiveOnly: () => !live, now: () => Date.parse(fetchedAt),
    fetchImpl: async () => Response.json({ forecasts: [{ sample: 1 }] })
  });
  const url = 'https://weather-broker-cdn.api.bbci.co.uk/en/forecast/aggregated/2624652';
  assert.equal((await wrapped(url)).status, 200);
  assert.deepEqual(saved.map(({ source, resource, city, requestUrl, payload }) =>
    ({ source, resource, city, requestUrl, payload })), [{
    source: 'bbc', resource: 'forecast', city: 'aarhus', requestUrl: url, payload: { forecasts: [{ sample: 1 }] }
  }]);
  live = false;
  assert.deepEqual(await (await wrapped(url)).json(), { forecasts: [{ sample: 1 }] });
  assert.equal((await wrapped('https://weather-broker-cdn.api.bbci.co.uk/en/forecast/aggregated/999999999')).status, 503);
});

test('station metadata archive identities separate observation type and page', async () => {
  const saved = [];
  const wrapped = createArchivedWeatherFetch({
    archive: { save: async (record) => saved.push(record) },
    archiveOnly: () => false,
    now: () => Date.parse(fetchedAt),
    fetchImpl: async () => Response.json({ full: ['payload'] })
  });
  const base = (type) => `https://opendataapi.dmi.dk/v2/${type}/collections/station/items?status=Active&limit=1000&datetime=${encodeURIComponent(fetchedAt)}`;
  for (const url of [base('metObs'), `${base('metObs')}&offset=2`, base('oceanObs'), `${base('oceanObs')}&offset=2`]) {
    await wrapped(url);
  }
  assert.deepEqual(saved.map(({ source, resource }) => [source, resource]), [
    ['dmi-station-metadata', 'met-station'],
    ['dmi-station-metadata', 'met-station-offset-2'],
    ['dmi-station-metadata', 'ocean-station'],
    ['dmi-station-metadata', 'ocean-station-offset-2']
  ]);
  assert.deepEqual(saved[0].payload, { full: ['payload'] });
  for (const offset of ['', '-1', '1e3', '9007199254740992', '1&offset=2']) {
    await assert.rejects(wrapped(`${base('metObs')}&offset=${offset}`), /Invalid DMI station metadata page offset/);
  }
  const archived = createArchivedWeatherFetch({
    archiveOnly: () => true,
    archive: { latest: async (details) => ({ fetchedAt, payloadJson: JSON.stringify(details) }) },
    fetchImpl: async () => { throw new Error('network called'); }
  });
  assert.equal((await (await archived(`${base('oceanObs')}&offset=2`)).json()).resource, 'ocean-station-offset-2');
  assert.equal((await (await archived(base('metObs').replace('limit=1000', 'limit=10'))).json()).resource, 'met-station-limit-10');
  assert.equal((await (await archived(base('metObs').replace('&limit=1000', ''))).json()).resource, 'met-station-limit-default');
  for (const url of [base('metObs').replace('Active', 'Inactive'), `${base('metObs')}&offset=1&offset=2`,
    `${base('metObs')}&stationId=123`, base('metObs').replace('limit=1000', 'limit=1001')]) {
    assert.equal((await archived(url)).status, 503);
  }
});

test('archives all station parameters separately and serves them without live requests in production', async (t) => {
  const dir = await mkdtemp(path.resolve('.env.station-archive-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let time = Date.parse(fetchedAt);
  const archive = createRawWeatherHistory({ directory: dir, now: () => time });
  let calls = 0;
  const wrapped = createArchivedWeatherFetch({
    archive, now: () => time,
    fetchImpl: async (url) => {
      calls++;
      return Response.json({ features: [], original: `${url.searchParams.get('stationId')}:${url.searchParams.get('parameterId')}` });
    }
  });
  const client = createObservationClient(wrapped);
  await runWithLiveWeather(async () => {
    for (const id of Object.keys(stations)) await client(id);
  });
  const expectedRequests = Object.keys(stations).length * 8;
  assert.equal(calls, expectedRequests);
  const saved = await archive.list({ source: 'dmi-observation' });
  assert.equal(saved.length, expectedRequests);
  assert.equal(new Set(saved.map((record) => record.resource)).size, expectedRequests);
  assert.ok(saved.every((record) => record.requestUrl?.startsWith('https://opendataapi.dmi.dk/')));
  assert.ok(saved.every((record) => !record.requestUrl.includes('api_key=SECRET')));
  assert.ok(saved.every((record) => JSON.parse(record.payloadJson).original));
  for (const id of Object.keys(stations)) {
    const data = await client(id);
    assert.equal(data.stationId, id);
    assert.equal(data.updatedAt, fetchedAt);
    assert.equal(data.observations.temp_dry, null);
  }
  assert.equal(calls, expectedRequests);
  time += 30 * 24 * 60 * 60 * 1000;
  assert.equal((await archive.cleanup()).deleted, 0);
  time++;
  assert.equal((await archive.cleanup()).deleted, expectedRequests);
});

test('development replays exact latest SQLite archives and rejects unsupported requests', async (t) => {
  const dir = await mkdtemp(path.resolve('.env.raw-weather-fetch-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let time = Date.parse(fetchedAt);
  const archive = createRawWeatherHistory({ directory: dir, now: () => time++ });
  let network = 0;
  const wrapped = createArchivedWeatherFetch({
    archive, archiveOnly: () => true,
    fetchImpl: async () => { network++; throw new Error('network called'); }
  });
  const examples = [
    ['https://api.met.no/weatherapi/locationforecast/2.0/complete?lat=56.1572&lon=10.2108', 'met', 'locationforecast', 'aarhus'],
    ['https://api.open-meteo.com/v1/forecast?latitude=56.1572&longitude=10.2108&models=metno_nordic', 'open-meteo', 'forecast-metno_nordic', 'aarhus'],
    ['https://api.rainviewer.com/public/weather-maps.json', 'rainviewer', 'timeline', null],
    ['https://opendataapi.dmi.dk/v2/metObs/collections/observation/items?stationId=06072&parameterId=temp_dry&api_key=SECRET', 'dmi-observation', 'observation-06072-temp_dry', null],
    ['https://opendataapi.dmi.dk/v2/climateData/collections/municipalityValue/items?municipalityId=0710&parameterId=mean_temp&timeResolution=day&offset=200', 'dmi-climate', 'municipality-0710-mean_temp-day-offset-200', null],
    ['https://www.dmi.dk/NinJo2DmiDk/ninjo2dmidk?cmd=llj&id=2624652', 'dmi-site', 'forecast', 'aarhus'],
    ['https://www.yr.no/api/v0/locations/2-2614030/forecast', 'yr', 'forecast', 'silkeborg'],
    ['https://weather-broker-cdn.api.bbci.co.uk/en/forecast/aggregated/2624652', 'bbc', 'forecast', 'aarhus'],
    ['https://archive-api.open-meteo.com/v1/archive?latitude=27.2579&longitude=33.8116&start_date=2026-12-14&end_date=2026-12-25&hourly=temperature_2m,apparent_temperature,precipitation,wind_speed_10m,cloud_cover,relative_humidity_2m,pressure_msl&timezone=UTC&timeformat=unixtime&wind_speed_unit=ms&models=ecmwf_ifs025',
      'open-meteo', 'historical-ecmwf_ifs025-20261214-20261225', 'hurghada']
  ];
  for (const [url, source, resource, city] of examples) {
    await archive.save({ source, resource, city, fetchedAt, payload: { version: 1 } });
    await archive.save({ source, resource, city, fetchedAt, payload: { version: 2, source } });
    const response = await wrapped(url);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('x-weather-source-fetched-at'), fetchedAt);
    assert.deepEqual(await response.json(), { version: 2, source });
  }
  for (const url of [
    examples[0][0].replace('56.1572', '0'),
    examples[0][0].replace('56.1572&lon=10.2108', '56.1234&lon=9.1234'),
    examples[1][0].replace('metno_nordic', 'unsupported_model'),
    examples.at(-1)[0].replace('ecmwf_ifs025', 'era5'),
    `${examples.at(-1)[0]}&unexpected=1`,
    `${examples.at(-1)[0]}&start_date=2026-12-15`,
    examples.at(-1)[0].replace('end_date=2026-12-25', 'end_date=2026-02-30'),
    examples[4][0].replace('offset=200', 'offset=bad'),
    'https://www.yr.no/api/v0/locations/2-123/forecast',
    'https://weather-broker-cdn.api.bbci.co.uk/en/forecast/aggregated/999999999',
    'https://weather-broker-cdn.api.bbci.co.uk/en/forecast/aggregated/2624652?other=1',
    'https://example.com/weather.json?api_key=SECRET'
  ]) {
    const response = await wrapped(url);
    assert.equal(response.status, 503);
    assert.match((await response.json()).error, /unavailable/i);
  }
  assert.equal((await wrapped(examples[0][0], { method: 'POST' })).status, 503);
  assert.equal(network, 0);

  const db = new DatabaseSync(path.join(dir, 'history.sqlite'));
  try {
    db.prepare(`UPDATE raw_weather_snapshots SET payload_json = '{broken'
      WHERE id = (SELECT max(id) FROM raw_weather_snapshots WHERE source = 'met')`).run();
    assert.equal((await wrapped(examples[0][0])).status, 503);
    db.prepare(`UPDATE raw_weather_snapshots SET payload_json = '{}', source_fetched_at = 'bad'
      WHERE id = (SELECT max(id) FROM raw_weather_snapshots WHERE source = 'met')`).run();
    assert.equal((await wrapped(examples[0][0])).status, 503);
  } finally { db.close(); }
  assert.equal(network, 0);

  const failed = createArchivedWeatherFetch({
    archive: { latest: async () => { throw new Error('broken'); } },
    archiveOnly: () => true,
    fetchImpl: async () => { network++; }
  });
  assert.equal((await failed(examples[0][0])).status, 503);
  assert.equal(network, 0);
});

test('development archive misses use live data once and persist it for later requests', async (t) => {
  const dir = await mkdtemp(path.resolve('.env.raw-weather-fetch-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const now = () => Date.parse(fetchedAt);
  const archive = createRawWeatherHistory({ directory: dir, now });
  let calls = 0;
  const payload = { hourly: { temperature_2m: [3] } };
  const wrapped = createArchivedWeatherFetch({
    archive,
    archiveOnly: () => true,
    now,
    rateLimitCache: { assertAvailable() {}, recordRateLimit() {} },
    fetchImpl: async () => {
      calls++;
      await new Promise((resolve) => setTimeout(resolve, 10));
      return Response.json(payload);
    }
  });
  const url = 'https://api.open-meteo.com/v1/forecast?latitude=56.1572&longitude=10.2108&models=ecmwf_ifs';
  const [first, concurrent] = await Promise.all([wrapped(url), wrapped(url)]);
  assert.deepEqual(await first.json(), payload);
  assert.deepEqual(await concurrent.json(), payload);
  assert.equal(calls, 1);

  const snapshot = await archive.latest({
    source: 'open-meteo', resource: 'forecast-ecmwf_ifs', city: 'aarhus'
  });
  assert.deepEqual(JSON.parse(snapshot.payloadJson), payload);
  assert.equal(snapshot.requestUrl, url);

  const replayed = await wrapped(url);
  assert.deepEqual(await replayed.json(), payload);
  assert.equal(replayed.headers.get('x-weather-source-fetched-at'), fetchedAt);
  assert.equal(calls, 1);
});

test('Open-Meteo fallback stores provider cooldowns and blocks repeated live requests', async () => {
  let calls = 0;
  let blocked = false;
  let cooldown;
  const wrapped = createArchivedWeatherFetch({
    archive: { latest: async () => null, save: async () => {} },
    archiveOnly: () => true,
    rateLimitCache: {
      assertAvailable() {
        if (blocked) throw new Error('Open-Meteo rate-limit cooldown is active');
      },
      recordRateLimit(time, retryAfter) {
        blocked = true;
        cooldown = { time, retryAfter };
      }
    },
    now: () => Date.parse(fetchedAt),
    fetchImpl: async () => {
      calls++;
      return new Response('', { status: 429, headers: { 'retry-after': '1800' } });
    }
  });
  const url = 'https://api.open-meteo.com/v1/forecast?latitude=56.1572&longitude=10.2108&models=ecmwf_ifs';
  assert.equal((await wrapped(url)).status, 429);
  assert.deepEqual(cooldown, { time: Date.parse(fetchedAt), retryAfter: '1800' });
  await assert.rejects(wrapped(url), /rate-limit cooldown is active/);
  assert.equal(calls, 1);
});

test('development falls back on archive misses; saved snapshots are replayed unless live collection is requested', async () => {
  const previous = process.env.NODE_ENV;
  let calls = 0;
  const saves = [];
  let snapshot;
  const wrapped = createArchivedWeatherFetch({
    fetchImpl: async () => { calls++; return Response.json({ live: true }); },
    archive: {
      latest: async () => snapshot ?? null,
      save: async (value) => {
        saves.push(value);
        snapshot = { payloadJson: JSON.stringify(value.payload), fetchedAt: value.fetchedAt };
      }
    },
    now: () => Date.parse(fetchedAt)
  });
  const url = 'https://api.rainviewer.com/public/weather-maps.json';
  try {
    process.env.NODE_ENV = 'development';
    assert.equal((await wrapped(url)).status, 200);
    assert.equal(calls, 1);
    assert.equal(saves.length, 1);
    assert.equal((await wrapped(url)).status, 200);
    assert.equal(calls, 1);

    assert.equal((await runWithLiveWeather(() => wrapped(url))).status, 200);
    assert.equal(calls, 2);
    assert.equal(saves.length, 2);

    process.env.NODE_ENV = 'production';
    assert.equal((await wrapped(url)).status, 200);
    assert.equal(calls, 3);
  } finally {
    if (previous === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous;
  }
});

test('MET cache continues working with archived responses and live 304 responses', async (t) => {
  let time = 0;
  let calls = 0;
  const directory = await mkdtemp(path.resolve('.env.met-cache-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const fetcher = createArchivedWeatherFetch({
    archiveOnly: () => true,
    archive: { latest: async () => ({ payloadJson: '{"forecast":42}', fetchedAt }) },
    fetchImpl: async () => { throw new Error('network called'); }
  });
  const met = createMetClient(fetcher, () => time, { directory });
  const url = new URL('https://api.met.no/weatherapi/locationforecast/2.0/complete?lat=56.1572&lon=10.2108');
  assert.deepEqual(await met(url), { forecast: 42 });
  assert.deepEqual(await met(url), { forecast: 42 });
  const liveMet = createMetClient(async () => {
    calls++;
    return calls === 1 ? new Response('{"forecast":42}', { headers: { 'last-modified': 'Wed, 01 Jan 2025 00:00:00 GMT' } })
      : new Response(null, { status: 304 });
  }, () => time, { directory: path.join(directory, 'live') });
  assert.deepEqual(await liveMet(url), { forecast: 42 });
  time += 31 * 60 * 1000;
  assert.deepEqual(await liveMet(url), { forecast: 42 });
  assert.equal(calls, 2);
});

test('archive reads and misses do not poison collector caches or normalized history', async (t) => {
  const dir = await mkdtemp(path.resolve('.env.raw-weather-cache-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const previous = process.env.NODE_ENV;
  const url = 'https://api.met.no/weatherapi/locationforecast/2.0/complete?lat=56.1572&lon=10.2108';
  let present = false;
  let liveCalls = 0;
  const wrapped = createArchivedWeatherFetch({
    fetchImpl: async () => { liveCalls++; return Response.json({ version: 'live' }); },
    archive: {
      latest: async () => present ? { payloadJson: '{"version":"archive"}', fetchedAt } : null,
      save: async () => {}
    }
  });
  const cache = createDmiSiteCache({ directory: dir });
  const load = async () => {
    const response = await wrapped(url);
    if (!response.ok) throw new Error('archive unavailable');
    return response.json();
  };
  const met = createMetClient(wrapped, undefined, { directory: path.join(dir, 'met') });
  try {
    process.env.NODE_ENV = 'development';
    assert.deepEqual((await cache('test', load)).data, { version: 'live' });
    assert.equal(liveCalls, 1);
    present = true;
    assert.deepEqual(await cache('test', load), { data: { version: 'archive' }, retrievedAt: fetchedAt });
    assert.deepEqual(await met(new URL(url)), { version: 'archive' });
    assert.equal(liveCalls, 1);
    assert.deepEqual((await runWithLiveWeather(() => cache('test', load))).data, { version: 'live' });
    assert.deepEqual(await runWithLiveWeather(() => met(new URL(url))), { version: 'live' });
    assert.equal(liveCalls, 3);
    assert.deepEqual(await met(new URL(url)), { version: 'archive' });
    let historyWrites = 0;
    const history = { saveForecast: async () => { historyWrites++; } };
    const record = { city: 'aarhus', forecasts: [{ source: 'met', points: [{ time: fetchedAt }] }] };
    assert.deepEqual(await recordHistory(record, history), []);
    assert.equal(historyWrites, 0);
    await runWithLiveWeather(() => recordHistory(record, history));
    assert.equal(historyWrites, 1);
  } finally {
    if (previous === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous;
  }
});

test('forecast and observation clients preserve archived source time without sharing live cache', async () => {
  const previous = process.env.NODE_ENV;
  const forecast = {
    hourly_units: { time: 'unixtime', temperature_2m: '°C', apparent_temperature: '°C',
      precipitation: 'mm', wind_speed_10m: 'm/s', cloud_cover: '%',
      relative_humidity_2m: '%', pressure_msl: 'hPa' },
    hourly: { time: [1797771600], temperature_2m: [3], apparent_temperature: [1], precipitation: [0],
      wind_speed_10m: [4], cloud_cover: [80], relative_humidity_2m: [90], pressure_msl: [1000] }
  };
  let liveCalls = 0;
  const wrapped = createArchivedWeatherFetch({
    archive: {
      latest: async ({ source }) => ({ fetchedAt, payloadJson: JSON.stringify(source === 'dmi-observation' ? { features: [] } : forecast) }),
      save: async () => {}
    },
    fetchImpl: async (url) => {
      liveCalls++;
      return Response.json(url.hostname === 'opendataapi.dmi.dk' ? { features: [] } : forecast);
    }
  });
  const icon = createIconClient(wrapped);
  const model = createOpenMeteoForecastClient('metno_nordic', 'MET', wrapped);
  const observations = createObservationClient(wrapped);
  try {
    process.env.NODE_ENV = 'development';
    assert.equal((await icon(cities.aarhus)).retrievedAt, fetchedAt);
    assert.equal((await model(cities.aarhus)).retrievedAt, fetchedAt);
    assert.equal((await observations()).updatedAt, fetchedAt);
    assert.equal(liveCalls, 0);
    await runWithLiveWeather(() => Promise.all([icon(cities.aarhus), model(cities.aarhus), observations()]));
    assert.equal(liveCalls, 10);
    assert.equal((await icon(cities.aarhus)).retrievedAt, fetchedAt);
  } finally {
    if (previous === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous;
  }
});

test('archives complete responses with explicit identities and preserves the response', async () => {
  const cases = [
    ['https://api.met.no/weatherapi/locationforecast/2.0/complete?lat=56.1572&lon=10.2108', 'met', 'locationforecast', 'aarhus'],
    ['https://api.met.no/weatherapi/subseasonal/1.0/complete?lat=56.1697&lon=9.5451', 'met', 'subseasonal', 'silkeborg'],
    ['https://api.open-meteo.com/v1/forecast?latitude=56.1572&longitude=10.2108&models=dwd_icon_seamless', 'open-meteo', 'forecast-dwd_icon_seamless', 'aarhus'],
    ['https://api.open-meteo.com/v1/forecast?latitude=56.1572&longitude=10.2108&models=metno_nordic', 'open-meteo', 'forecast-metno_nordic', 'aarhus'],
    ['https://api.open-meteo.com/v1/forecast?latitude=56.1572&longitude=10.2108&models=dmi_harmonie_arome_europe', 'open-meteo', 'forecast-dmi_harmonie_arome_europe', 'aarhus'],
    ['https://api.open-meteo.com/v1/forecast?latitude=56.1572&longitude=10.2108&models=knmi_harmonie_arome_europe', 'open-meteo', 'forecast-knmi_harmonie_arome_europe', 'aarhus'],
    ['https://api.open-meteo.com/v1/forecast?latitude=56.1572&longitude=10.2108&models=ukmo_global_deterministic_10km', 'open-meteo', 'forecast-ukmo_global_deterministic_10km', 'aarhus'],
    ['https://api.open-meteo.com/v1/forecast?latitude=27.2579&longitude=33.8116&models=ecmwf_ifs', 'open-meteo', 'forecast-ecmwf_ifs', 'hurghada'],
    ['https://api.open-meteo.com/v1/forecast?latitude=56.1572&longitude=10.2108&models=ecmwf_ifs025', 'open-meteo', 'forecast-ecmwf_ifs025', 'aarhus'],
    ['https://api.open-meteo.com/v1/forecast?latitude=56.1572&longitude=10.2108&models=dwd_icon_global', 'open-meteo', 'forecast-dwd_icon_global', 'aarhus'],
    ['https://api.open-meteo.com/v1/forecast?latitude=56.1572&longitude=10.2108&models=dwd_aicon_global_native', 'open-meteo', 'forecast-dwd_aicon_global_native', 'aarhus'],
    ['https://api.open-meteo.com/v1/forecast?latitude=56.1572&longitude=10.2108&models=dwd_icon_eu', 'open-meteo', 'forecast-dwd_icon_eu', 'aarhus'],
    ['https://api.open-meteo.com/v1/forecast?latitude=56.1572&longitude=10.2108&models=dwd_icon_d2', 'open-meteo', 'forecast-dwd_icon_d2', 'aarhus'],
    ['https://api.open-meteo.com/v1/forecast?latitude=56.1572&longitude=10.2108&models=dwd_icon_d2_ruc_native', 'open-meteo', 'forecast-dwd_icon_d2_ruc_native', 'aarhus'],
    ['https://api.open-meteo.com/v1/forecast?latitude=56.1572&longitude=10.2108&models=meteofrance_arpege_europe', 'open-meteo', 'forecast-meteofrance_arpege_europe', 'aarhus'],
    ['https://api.open-meteo.com/v1/forecast?latitude=56.1572&longitude=10.2108&models=meteofrance_arpege_world', 'open-meteo', 'forecast-meteofrance_arpege_world', 'aarhus'],
    ['https://api.open-meteo.com/v1/forecast?latitude=27.2579&longitude=33.8116&models=meteofrance_seamless', 'open-meteo', 'forecast-meteofrance_seamless', 'hurghada'],
    ['https://api.open-meteo.com/v1/forecast?latitude=56.1572&longitude=10.2108&models=chmi_aladin_central_europe_2km', 'open-meteo', 'forecast-chmi_aladin_central_europe_2km', 'aarhus'],
    ['https://api.open-meteo.com/v1/forecast?latitude=27.2579&longitude=33.8116&models=ncep_gfs_seamless', 'open-meteo', 'forecast-ncep_gfs_seamless', 'hurghada'],
    ['https://api.open-meteo.com/v1/forecast?latitude=56.1572&longitude=10.2108&models=cmc_gem_seamless', 'open-meteo', 'forecast-cmc_gem_seamless', 'aarhus'],
    ['https://api.open-meteo.com/v1/forecast?latitude=27.2579&longitude=33.8116&models=jma_seamless', 'open-meteo', 'forecast-jma_seamless', 'hurghada'],
    ['https://api.open-meteo.com/v1/forecast?latitude=27.2579&longitude=33.8116&models=cma_grapes_global', 'open-meteo', 'forecast-cma_grapes_global', 'hurghada'],
    ['https://api.rainviewer.com/public/weather-maps.json', 'rainviewer', 'timeline'],
    ['https://opendataapi.dmi.dk/v2/metObs/collections/observation/items?stationId=06072&parameterId=temp_dry', 'dmi-observation', 'observation-06072-temp_dry'],
    ['https://opendataapi.dmi.dk/v2/climateData/collections/municipalityValue/items?municipalityId=0710&parameterId=mean_temp&timeResolution=hour', 'dmi-climate', 'municipality-0710-mean_temp-hour'],
    ['https://opendataapi.dmi.dk/v2/climateData/collections/municipalityValue/items?municipalityId=0710&parameterId=mean_temp&timeResolution=day', 'dmi-climate', 'municipality-0710-mean_temp-day'],
    ['https://www.dmi.dk/NinJo2DmiDk/ninjo2dmidk?cmd=llj&id=2624652', 'dmi-site', 'forecast', 'aarhus'],
    ['https://www.dmi.dk/dmidk_byvejrWS/rest/json/id/2614030', 'dmi-site', 'location', 'silkeborg'],
    ['https://www.dmi.dk/dmidk_byvejrWS/rest/texts/varsler/geonameid/2614030', 'dmi-site', 'warnings', 'silkeborg'],
    ['https://www.dmi.dk/dmidk_byvejrWS/rest/texts.json/2614030', 'dmi-site', 'texts', 'silkeborg'],
    ['https://www.dmi.dk/dmidk_byvejrWS/rest/vandstand/active', 'dmi-site', 'sea-level-active'],
    ['https://www.dmi.dk/dmidk_byvejrWS/rest/json/Danmark/DK/WarningOverview', 'dmi-site', 'warning-overview'],
    ['https://www.dmi.dk/dmidk_byvejrWS/rest/json/Danmark/DK/land', 'dmi-site', 'national-land'],
    ['https://www.dmi.dk/dmidk_byvejrWS/rest/json/nuv_clear_cloud', 'dmi-site', 'uv-nuv-clear-cloud'],
    ['https://www.dmi.dk/dmidk_byvejrWS/rest/json/uv10min', 'dmi-site', 'uv-uv10min'],
    ['https://www.dmi.dk/dmidk_byvejrWS/rest/json/recent_uv', 'dmi-site', 'uv-recent-uv'],
    ['https://www.dmi.dk/NinJo2DmiDk/ninjo2dmidk?cmd=llj&lon=9.56&lat=56.20&hrs=24', 'dmi-site', 'forecast-coordinates'],
    ['https://www.dmi.dk/NinJo2DmiDk/ninjo2dmidk?cmd=odj&stations=22331&datatype=obs', 'dmi-site', 'sea-level-22331-obs'],
    ['https://www.dmi.dk/NinJo2DmiDk/ninjo2dmidk?cmd=odj&stations=22331&datatype=fcst', 'dmi-site', 'sea-level-22331-fcst'],
    ['https://www.dmi.dk/NinJo2DmiDk/ninjo2dmidk?cmd=odj&stations=20676&datatype=obs', 'dmi-site', 'sea-level-20676-obs'],
    ['https://www.dmi.dk/NinJo2DmiDk/ninjo2dmidk?cmd=odj&stations=20676&datatype=fcst', 'dmi-site', 'sea-level-20676-fcst'],
    ['https://www.dmi.dk/dmidk_byvejrWS/rest/texts/varsler/geonameid/2988507', 'dmi-site', 'warnings-2988507'],
    ['https://www.dmi.dk/dmidk_byvejrWS/rest/texts.json/2623999', 'dmi-site', 'texts-2623999'],
    ['https://www.yr.no/api/v0/locations/2-2614030/forecast', 'yr', 'forecast', 'silkeborg'],
    ['https://www.yr.no/api/v0/locations/2-2614030?language=nb', 'yr', 'location', 'silkeborg'],
    ['https://www.yr.no/api/v0/locations/2-2614030/warnings?language=nb', 'yr', 'warnings', 'silkeborg'],
    ['https://www.yr.no/api/v0/locations/2-2614030/celestialeventsmultipledays', 'yr', 'celestial', 'silkeborg'],
    ['https://www.yr.no/api/v0/locations/2-2614030/forecast/currenthour', 'yr', 'forecast-currenthour', 'silkeborg'],
    ['https://www.yr.no/api/v0/locations/2-2614030/observations', 'yr', 'observations', 'silkeborg'],
    ['https://www.yr.no/api/v0/locations/2-2614030/subseasonalforecast', 'yr', 'subseasonalforecast', 'silkeborg'],
    ['https://www.yr.no/api/v0/locations/2-2614030/celestialeventssingleday?language=nb', 'yr', 'celestial-single-day', 'silkeborg'],
    ['https://www.yr.no/api/v0/locations/2-2614030/warnings/extreme?language=nb', 'yr', 'warnings-extreme', 'silkeborg'],
    ['https://www.yr.no/api/v0/locations/2-2614030/cameras?language=nb', 'yr', 'cameras', 'silkeborg'],
    ['https://www.yr.no/api/v0/articles?language=nb', 'yr', 'articles'],
    ['https://www.yr.no/api/v0/serviceannouncements/web?language=nb', 'yr', 'service-announcements']
  ];
  assert.equal(new Set(cases.map(([, source, resource]) => `${source}/${resource}`)).size, cases.length);
  const records = [];
  const requests = [];
  const payload = { nested: [{ extra: true }], unused: 'complete' };
  const wrapped = createArchivedWeatherFetch({
    fetchImpl: async (...args) => {
      requests.push(args);
      return new Response(JSON.stringify(payload), { headers: { 'x-upstream': 'value' } });
    },
    archive: { save: async (record) => records.push(record) },
    now: () => Date.parse(fetchedAt)
  });
  for (const [url, source, resource, city] of cases) {
    const request = new Request(`${url}${url.includes('?') ? '&' : '?'}api_key=SECRET`, {
      headers: { authorization: 'SECRET' }
    });
    const response = await runWithLiveWeather(() => wrapped(request));
    assert.equal(response.headers.get('x-upstream'), 'value');
    assert.deepEqual(await response.json(), payload);
    const requestUrl = new URL(request.url);
    requestUrl.searchParams.set('api_key', '[REDACTED]');
    assert.deepEqual(records.at(-1), {
      source, resource, ...(city ? { city } : {}), fetchedAt, requestUrl: requestUrl.href, payload
    });
    assert.ok(!JSON.stringify(records.at(-1)).includes('SECRET'));
  }
  assert.equal(requests.length, cases.length);
  assert.equal(records.length, cases.length);
});

test('preserves the full Viborg DMI response through URL archive, quarter-hour snapshot and archive read', async (t) => {
  const dir = await mkdtemp(path.resolve('.env.dmi-timeserie-archive-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let now = Date.parse('2026-12-19T21:01:00Z');
  const archive = createRawWeatherHistory({ directory: dir, now: () => now });
  const timeserie = Array.from({ length: 97 }, (_, index) => {
    const time = new Date(Date.parse('2026-12-19T20:00:00Z') + index * (232 * 3_600_000 / 96));
    const localTime = new Date(time.getTime() + 3_600_000).toISOString();
    return {
      time: localTime.replace(/[-:T]/g, '').replace(/\.\d{3}Z$/, ''),
      localTimeIso: localTime.replace(/Z$/, '+01:00'),
      temp: index - 10,
      symbol: index % 4,
      precip1: index / 100
    };
  });
  const payload = {
    id: '2610319',
    city: 'Viborg',
    country: 'DK',
    longitude: 9.40201,
    latitude: 56.45319,
    timezone: 'Europe/Copenhagen',
    lastupdate: '20261219210024',
    sunrise: '853',
    sunset: '1544',
    timeserie,
    aggData: Array.from({ length: 11 }, (_, index) => ({ time: `202612${19 + index}`, minTemp: index - 10 })),
    sixHourSymbols: Array.from({ length: 9 }, (_, index) => ({ time: `202612${19 + index}000000`, symbol6: index })),
    twelveHourSymbols: Array.from({ length: 9 }, (_, index) => ({ time: `202612${20 + index}120000`, symbol12: index }))
  };
  let liveCalls = 0;
  const liveFetch = createArchivedWeatherFetch({
    archive,
    now: () => now,
    fetchImpl: async () => {
      liveCalls++;
      return Response.json(payload);
    }
  });
  const url = 'https://www.dmi.dk/NinJo2DmiDk/ninjo2dmidk?cmd=llj&id=2610319';
  const liveResponse = await runWithLiveWeather(() => liveFetch(url));
  assert.equal(liveResponse.status, 200);
  assert.deepEqual(await liveResponse.json(), payload);
  assert.equal(liveCalls, 1);
  const saved = await archive.latest({ source: 'dmi-site', resource: 'forecast-2610319' });
  assert.deepEqual(JSON.parse(saved.payloadJson), payload);
  assert.equal(JSON.parse(saved.payloadJson).timeserie.length, 97);
  assert.equal(JSON.parse(saved.payloadJson).timeserie[0].localTimeIso, '2026-12-19T21:00:00.000+01:00');
  assert.equal(JSON.parse(saved.payloadJson).timeserie.at(-1).localTimeIso, '2026-12-29T13:00:00.000+01:00');
  assert.equal(JSON.parse(saved.payloadJson).aggData.length, 11);
  assert.equal(JSON.parse(saved.payloadJson).sixHourSymbols.length, 9);
  assert.equal(JSON.parse(saved.payloadJson).twelveHourSymbols.length, 9);

  now = Date.parse('2026-12-19T21:15:00Z');
  assert.deepEqual(await archive.snapshotLatest(), { created: 1 });
  const snapshot = await archive.latest({ source: 'dmi-site', resource: 'forecast-2610319' });
  assert.deepEqual(JSON.parse(snapshot.payloadJson), payload);
  assert.equal(snapshot.fetchedAt, saved.fetchedAt);

  const archiveOnlyFetch = createArchivedWeatherFetch({
    archive,
    archiveOnly: () => true,
    fetchImpl: async () => { throw new Error('live request must not run'); }
  });
  const response = await archiveOnlyFetch(url);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), payload);
  assert.equal(liveCalls, 1);
});

test('does not archive invalid JSON, HTTP failures, 304s or unrelated resources', async () => {
  let response;
  const records = [];
  const wrapped = createArchivedWeatherFetch({
    fetchImpl: async () => response,
    archive: { save: async (record) => records.push(record) }
  });
  const url = 'https://api.rainviewer.com/public/weather-maps.json';
  response = new Response('invalid');
  await assert.rejects((await wrapped(url)).json(), SyntaxError);
  response = new Response('{"error":true}', { status: 503 });
  assert.equal((await wrapped(url)).status, 503);
  response = new Response(null, { status: 304 });
  assert.equal((await wrapped(url)).status, 304);
  response = new Response('{"ok":true}');
  assert.deepEqual(await (await wrapped('https://example.com/weather.json')).json(), { ok: true });
  assert.deepEqual(records, []);
});

test('climate pages retain distinct bounded identities without archiving query credentials', async () => {
  const records = [];
  const wrapped = createArchivedWeatherFetch({
    fetchImpl: async (url) => new Response(JSON.stringify({ offset: new URL(url).searchParams.get('offset') })),
    archive: { save: async (record) => records.push(record) }
  });
  const base = 'https://opendataapi.dmi.dk/v2/climateData/collections/municipalityValue/items?municipalityId=0710&parameterId=mean_temp&timeResolution=hour';
  for (const suffix of ['', '&offset=0', '&offset=000', '&offset=200', '&offset=0200', '&offset=400']) {
    const response = await wrapped(`${base}${suffix}&api_key=SECRET`);
    assert.deepEqual(await response.json(), { offset: suffix ? suffix.slice(8) : null });
  }
  assert.deepEqual(records.map(({ resource }) => resource), [
    'municipality-0710-mean_temp-hour', 'municipality-0710-mean_temp-hour',
    'municipality-0710-mean_temp-hour', 'municipality-0710-mean_temp-hour-offset-200',
    'municipality-0710-mean_temp-hour-offset-200', 'municipality-0710-mean_temp-hour-offset-400'
  ]);
  assert.ok(records.every((record) => !JSON.stringify(record).includes('SECRET')));

  for (const url of [
    base.replace('0710', '0751'),
    base.replace('mean_temp', 'acc_precip'),
    base.replace('timeResolution=hour', 'timeResolution=day')
  ]) await wrapped(`${url}&offset=200`);
  assert.deepEqual(records.slice(-3).map(({ resource }) => resource), [
    'municipality-0751-mean_temp-hour-offset-200',
    'municipality-0710-acc_precip-hour-offset-200',
    'municipality-0710-mean_temp-day-offset-200'
  ]);

  const longBase = `https://opendataapi.dmi.dk/v2/climateData/collections/municipalityValue/items?municipalityId=0710&parameterId=${'a'.repeat(30)}&timeResolution=${'b'.repeat(15)}`;
  for (const offset of ['1', '2', '9007199254740991']) {
    await wrapped(`${longBase}&offset=${offset}`);
  }
  const longResources = records.slice(-3).map(({ resource }) => resource);
  assert.equal(new Set(longResources).size, 3);
  assert.ok(longResources.every((resource) => resource.length <= 64 && /^[a-zA-Z0-9_-]+$/.test(resource)));
  assert.ok(longResources.every((resource) => resource.startsWith('p-')));
});

test('archives observation pages separately and rejects ambiguous offsets', async () => {
  const records = [];
  const wrapped = createArchivedWeatherFetch({
    fetchImpl: async () => new Response('{}'),
    archive: { save: async (record) => records.push(record) }
  });
  const base = 'https://opendataapi.dmi.dk/v2/metObs/collections/observation/items?stationId=06072&parameterId=temp_dry';
  await runWithLiveWeather(async () => {
    await wrapped(base);
    await wrapped(`${base}&offset=1000`);
    for (const offset of ['-1', '1e3', '9007199254740992', '1&offset=2']) {
      await assert.rejects(wrapped(`${base}&offset=${offset}`), /Invalid DMI observation page offset/);
    }
  });
  assert.deepEqual(records.map(({ resource }) => resource), [
    'observation-06072-temp_dry', 'observation-06072-temp_dry-offset-1000'
  ]);
});

test('rejects ambiguous or invalid climate offsets rather than archiving a wrong page', async () => {
  const records = [];
  const wrapped = createArchivedWeatherFetch({
    fetchImpl: async () => new Response('{}'),
    archive: { save: async (record) => records.push(record) }
  });
  const base = 'https://opendataapi.dmi.dk/v2/climateData/collections/municipalityValue/items?municipalityId=0710&parameterId=mean_temp&timeResolution=day';
  for (const offset of ['', '-1', '1.5', '1e3', '9007199254740992', '1&offset=2']) {
    await assert.rejects(wrapped(`${base}&offset=${offset}`), /Invalid DMI climate page offset/);
  }
  assert.deepEqual(records, []);
});

test('does not invent a city from unknown coordinates or GeoNames IDs', async () => {
  const records = [];
  const wrapped = createArchivedWeatherFetch({
    fetchImpl: async () => new Response('{}'),
    archive: { save: async (record) => records.push(record) }
  });
  await wrapped('https://api.met.no/weatherapi/locationforecast/2.0/complete?lat=0&lon=0');
  await wrapped('https://www.yr.no/api/v0/locations/2-123/forecast');
  await wrapped('https://www.dmi.dk/NinJo2DmiDk/ninjo2dmidk?cmd=llj&lon=9.57&lat=56.20&hrs=24');
  await wrapped('https://www.dmi.dk/NinJo2DmiDk/ninjo2dmidk?cmd=llj&lon=9.56&lat=56.20&hrs=24&hrs=12');
  assert.equal(Object.hasOwn(records[0], 'city'), false);
  assert.equal(Object.hasOwn(records[1], 'city'), false);
  assert.equal(records.length, 2);
});

test('logs and rejects archive failures', async () => {
  const error = new Error('archive unavailable');
  const messages = [];
  const oldError = console.error;
  console.error = (...args) => messages.push(args);
  try {
    const wrapped = createArchivedWeatherFetch({
      fetchImpl: async () => new Response('{}'),
      archive: { save: async () => { throw error; } }
    });
    await assert.rejects(wrapped('https://api.rainviewer.com/public/weather-maps.json'), (actual) => actual === error);
    assert.match(messages[0][0], /archive failed/i);
  } finally {
    console.error = oldError;
  }
});

test('production clients archive only actual upstream requests', async (t) => {
  const originalFetch = globalThis.fetch;
  const originalSave = rawWeatherHistory.save;
  const records = [];
  const directory = await mkdtemp(path.resolve('.env.met-cache-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const getMetJson = createMetClient(fetchArchivedWeather, undefined, { directory });
  const fetchRadarTimeline = createRainviewerClient(fetchArchivedWeather, () => Date.now(), {
    archive: { latest: async () => null }
  });
  let requests = 0;
  const time = Math.floor(Date.now() / 1000);
  globalThis.fetch = async (input) => {
    requests++;
    const url = new URL(input);
    if (url.hostname === 'api.met.no') return new Response('{"unprojected":{"value":42}}');
    if (url.hostname === 'opendataapi.dmi.dk') {
      return new Response('{"features":[],"extra":"kept"}');
    }
    return new Response(JSON.stringify({
      host: 'https://tilecache.rainviewer.com',
      radar: { past: [{ time: time - 600, path: '/v2/radar/one' }, { time, path: '/v2/radar/two' }] },
      extra: 'kept'
    }));
  };
  rawWeatherHistory.save = async (record) => records.push(record);
  try {
    const url = new URL('https://api.met.no/weatherapi/locationforecast/2.0/complete?lat=56.1572&lon=10.2108');
    await getMetJson(url);
    await getMetJson(url);
    await runWithLiveWeather(async () => {
      await fetchDmiObservations();
      await fetchDmiObservations();
    });
    await fetchRadarTimeline();
    await fetchRadarTimeline();
    assert.equal(requests, 10);
    assert.equal(records.length, requests);
    assert.deepEqual(records[0].payload, { unprojected: { value: 42 } });
    assert.equal(records.filter((record) => record.source === 'dmi-observation').length, 8);
    assert.equal(records.at(-1).payload.extra, 'kept');
  } finally {
    globalThis.fetch = originalFetch;
    rawWeatherHistory.save = originalSave;
  }
});
