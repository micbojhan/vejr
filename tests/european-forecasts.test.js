import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { cities } from '../src/lib/cities.js';
import { createDmiSiteCache } from '../src/lib/server/dmi-site-cache.js';
import { createEuropeanForecasts } from '../src/lib/server/european-forecasts.js';
import { rawWeatherHistory } from '../src/lib/server/raw-weather-history.js';
import { GET } from '../src/routes/api/european-forecasts/+server.js';
import { GET as getGlobalForecasts } from '../src/routes/api/global-forecasts/+server.js';

const units = { time: 'unixtime', temperature_2m: '°C', apparent_temperature: '°C', precipitation: 'mm', wind_speed_10m: 'm/s', cloud_cover: '%', relative_humidity_2m: '%', pressure_msl: 'hPa' };
const hourly = {
  time: [1797688800, 1797692400], temperature_2m: [3, 4], apparent_temperature: [1, 2],
  precipitation: [0.2, 0.8], wind_speed_10m: [2, 3], cloud_cover: [70, 80],
  relative_humidity_2m: [60, 65], pressure_msl: [1000, 1001]
};

async function directory(t) {
  const dir = await mkdtemp(path.resolve('.env.european-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('henter modeller og deler vedvarende cache pr. model og by', async (t) => {
  const dir = await directory(t);
  let now = Date.parse('2026-12-19T14:00:00Z');
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(url);
    return new Response(JSON.stringify({ hourly_units: units, hourly }));
  };
  const client = () => createEuropeanForecasts({
    fetchImpl, now: () => now, cache: createDmiSiteCache({ directory: dir, now: () => now })
  });
  const first = client();
  const [knmi, sameKnmi, ukmo, ecmwf, ecmwfOpenData, dwdGlobal, dwdAicon, dwdEurope,
    dwdD2, dwdD2Ruc, meteoFrance, meteoFranceEurope, meteoFranceWorld, chmi] = await Promise.all([
    first.fetchKnmiForecast(cities.aarhus),
    first.fetchKnmiForecast(cities.aarhus),
    first.fetchUkmoForecast(cities.aarhus),
    first.fetchEcmwfForecast(cities.aarhus),
    first.fetchEcmwfOpenDataForecast(cities.aarhus),
    first.fetchDwdGlobalForecast(cities.aarhus),
    first.fetchDwdAiconForecast(cities.aarhus),
    first.fetchDwdEuropeForecast(cities.aarhus),
    first.fetchDwdD2Forecast(cities.aarhus),
    first.fetchDwdD2RucForecast(cities.aarhus),
    first.fetchMeteoFranceForecast(cities.aarhus),
    first.fetchMeteoFranceEuropeForecast(cities.aarhus),
    first.fetchMeteoFranceWorldForecast(cities.aarhus),
    first.fetchChmiForecast(cities.aarhus)
  ]);
  assert.deepEqual(knmi, sameKnmi);
  assert.equal(knmi.points[0].precipitation, 0.8);
  assert.equal(ukmo.points[1].precipitation, null);
  assert.equal(ecmwf.points[0].temperature, 3);
  assert.equal(ecmwfOpenData.points[0].temperature, 3);
  assert.equal(dwdGlobal.points[0].temperature, 3);
  assert.equal(dwdAicon.points[0].temperature, 3);
  assert.equal(dwdEurope.points[0].temperature, 3);
  assert.equal(dwdD2.points[0].temperature, 3);
  assert.equal(dwdD2Ruc.points[0].temperature, 3);
  assert.equal(meteoFrance.points[0].temperature, 3);
  assert.equal(meteoFranceEurope.points[0].temperature, 3);
  assert.equal(meteoFranceWorld.points[0].temperature, 3);
  assert.equal(chmi.points[0].temperature, 3);
  const forecastDays = {
    chmi_aladin_central_europe_2km: '4', ecmwf_ifs: '15', ecmwf_ifs025: '15',
    dwd_icon_global: '8', dwd_aicon_global_native: '8', dwd_icon_eu: '5',
    dwd_icon_d2: '3', dwd_icon_d2_ruc_native: '2', knmi_harmonie_arome_europe: '16',
    meteofrance_seamless: '4', meteofrance_arpege_europe: '4', meteofrance_arpege_world: '4',
    ukmo_global_deterministic_10km: '16'
  };
  assert.deepEqual(urls.map((url) => url.searchParams.get('models')).sort(), Object.keys(forecastDays).sort());
  for (const url of urls) assert.equal(url.searchParams.get('forecast_days'), forecastDays[url.searchParams.get('models')]);
  assert.ok(urls.every((url) => url.searchParams.get('daily').split(',').includes('temperature_2m_max')));
  assert.ok(urls.every((url) => url.searchParams.get('daily').split(',').includes('precipitation_sum')));
  assert.ok(urls.every((url) => url.searchParams.get('latitude') === String(cities.aarhus.lat)));
  now += 1_799_999;
  await client().fetchKnmiForecast(cities.aarhus);
  await client().fetchEcmwfForecast(cities.aarhus);
  await client().fetchMeteoFranceForecast(cities.aarhus);
  await client().fetchChmiForecast(cities.aarhus);
  assert.equal(urls.length, 13);
  await client().fetchKnmiForecast(cities.silkeborg);
  assert.equal(urls.length, 14);
  now++;
  await client().fetchKnmiForecast(cities.aarhus);
  assert.equal(urls.length, 15);
});

test('AICON accepterer manglende variabler kun når Open-Meteo markerer dem som undefined', async (t) => {
  const dir = await directory(t);
  const unsupportedUnits = { ...units, apparent_temperature: 'undefined', cloud_cover: 'undefined' };
  const unavailableValues = { ...hourly, apparent_temperature: [null, null], cloud_cover: [null, null] };
  const client = createEuropeanForecasts({
    fetchImpl: async () => Response.json({ hourly_units: unsupportedUnits, hourly: unavailableValues }),
    cache: createDmiSiteCache({ directory: dir })
  });
  const forecast = await client.fetchDwdAiconForecast(cities.aarhus);
  assert.equal(forecast.points[0].temperature, 3);
  assert.equal(forecast.points[0].apparentTemperature, null);
  assert.equal(forecast.points[0].cloudCover, null);

  const invalidDir = await directory(t);
  const invalidClient = createEuropeanForecasts({
    fetchImpl: async () => Response.json({
      hourly_units: unsupportedUnits,
      hourly: { ...unavailableValues, cloud_cover: [50, null] }
    }),
    cache: createDmiSiteCache({ directory: invalidDir })
  });
  await assert.rejects(invalidClient.fetchDwdAiconForecast(cities.aarhus), /uventede enheder/);
});

test('fejl caches i 30 minutter uden at påvirke den anden model', async (t) => {
  const dir = await directory(t);
  let now = Date.parse('2026-12-19T14:00:00Z');
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(url);
    if (url.searchParams.get('models') === 'knmi_harmonie_arome_europe') return new Response('', { status: 503 });
    return new Response(JSON.stringify({ hourly_units: units, hourly }));
  };
  const client = () => createEuropeanForecasts({
    fetchImpl, now: () => now, cache: createDmiSiteCache({ directory: dir, now: () => now })
  });
  await assert.rejects(client().fetchKnmiForecast(cities.aarhus), /503/);
  await assert.rejects(client().fetchKnmiForecast(cities.aarhus), /503/);
  assert.equal((await client().fetchUkmoForecast(cities.aarhus)).points.length, 2);
  assert.equal((await client().fetchEcmwfForecast(cities.aarhus)).points.length, 2);
  assert.equal(urls.length, 3);
  now += 1_800_000;
  await assert.rejects(client().fetchKnmiForecast(cities.aarhus), /503/);
  assert.equal(urls.length, 4);
});

test('CHMI-forecast udfylder ikke manglende timer efter modelhorisonten', async (t) => {
  const dir = await directory(t);
  const lastHour = Object.fromEntries(Object.entries(hourly).map(([key, values]) =>
    [key, [...values, key === 'time' ? 1797696000 : null]]));
  const client = createEuropeanForecasts({
    fetchImpl: async () => Response.json({ hourly_units: units, hourly: lastHour }),
    cache: createDmiSiteCache({ directory: dir })
  });
  const result = await client.fetchChmiForecast(cities.aarhus);
  assert.equal(result.points[2].temperature, null);
  assert.equal(result.points[2].windSpeed, null);
  assert.equal(result.points[1].precipitation, null);
});

test('globale modeller dækker begge byer og caches i to timer efter succes', async (t) => {
  const dir = await directory(t);
  let now = Date.parse('2026-12-19T14:00:00Z');
  const urls = [];
  const client = () => createEuropeanForecasts({
    now: () => now,
    fetchImpl: async (url) => {
      urls.push(url);
      return Response.json({ hourly_units: units, hourly });
    },
    cache: createDmiSiteCache({ directory: dir, now: () => now })
  });
  const models = [
    ['fetchGfsForecast', 'ncep_gfs_seamless', '16'],
    ['fetchGemForecast', 'cmc_gem_seamless', '10'],
    ['fetchJmaForecast', 'jma_seamless', '11'],
    ['fetchCmaForecast', 'cma_grapes_global', '10']
  ];
  for (const [method, model, days] of models) {
    for (const city of [cities.aarhus, cities.hurghada]) {
      const forecast = await client()[method](city);
      assert.equal(forecast.points[0].temperature, 3);
      const url = urls.at(-1);
      assert.equal(url.searchParams.get('models'), model);
      assert.equal(url.searchParams.get('forecast_days'), days);
      assert.equal(url.searchParams.get('latitude'), String(city.lat));
      assert.equal(url.searchParams.get('longitude'), String(city.lon));
    }
  }
  now += 2 * 60 * 60_000 - 1;
  for (const [method] of models) await client()[method](cities.hurghada);
  assert.equal(urls.length, 8);
  now++;
  for (const [method] of models) await client()[method](cities.hurghada);
  assert.equal(urls.length, 12);
});

test('global modelfejl genforsøges efter 30 minutter og skjuler ikke andre kilder', async (t) => {
  const dir = await directory(t);
  let now = Date.parse('2026-12-19T14:00:00Z');
  const urls = [];
  const client = () => createEuropeanForecasts({
    now: () => now,
    fetchImpl: async (url) => {
      urls.push(url);
      return url.searchParams.get('models') === 'cmc_gem_seamless'
        ? new Response('', { status: 503 }) : Response.json({ hourly_units: units, hourly });
    },
    cache: createDmiSiteCache({ directory: dir, now: () => now })
  });
  await assert.rejects(client().fetchGemForecast(cities.aarhus), /503/);
  await assert.rejects(client().fetchGemForecast(cities.aarhus), /503/);
  assert.equal((await client().fetchGfsForecast(cities.aarhus)).points[0].temperature, 3);
  assert.equal(urls.length, 2);
  now += 30 * 60_000;
  await assert.rejects(client().fetchGemForecast(cities.aarhus), /503/);
  assert.equal(urls.length, 3);
});

test('JMA kan bruges uden de felter modellen ikke leverer', async (t) => {
  const dir = await directory(t);
  const client = createEuropeanForecasts({
    fetchImpl: async () => Response.json({
      hourly_units: units, hourly: { ...hourly, apparent_temperature: [null, null] }
    }),
    cache: createDmiSiteCache({ directory: dir })
  });
  const forecast = await client.fetchJmaForecast(cities.hurghada);
  assert.equal(forecast.points[0].temperature, 3);
  assert.equal(forecast.points[0].apparentTemperature, null);
});

test('afviser ukendte og gentagne byer uden upstream-kald', async () => {
  for (const search of ['?city=unknown', '?city=aarhus&city=aarhus', '?city=__proto__']) {
    const response = await GET({ url: new URL(`http://localhost/${search}`) });
    assert.equal(response.status, 400);
    assert.equal(response.headers.get('cache-control'), 'no-store');
  }
});

test('en enkelt model kan genindlæses uden forespørgsler til de øvrige modeller', async (t) => {
  const originalEnv = process.env.NODE_ENV;
  t.after(() => {
    if (originalEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = originalEnv;
  });
  process.env.NODE_ENV = 'development';
  const resources = [];
  t.mock.method(rawWeatherHistory, 'latest', async ({ resource }) => {
    resources.push(resource);
    return {
      fetchedAt: '2026-12-19T12:00:00Z',
      payloadJson: JSON.stringify({ hourly_units: units, hourly })
    };
  });
  const european = await GET({ url: new URL('http://localhost/?city=aarhus&source=ecmwf-open-data') });
  const europeanData = await european.json();
  assert.equal(european.status, 200);
  assert.ok(europeanData.ecmwfOpenData.data);
  assert.equal(europeanData.knmi, undefined);
  assert.deepEqual(resources, ['forecast-ecmwf_ifs025']);
  resources.length = 0;
  const global = await getGlobalForecasts({ url: new URL('http://localhost/?city=aarhus&source=gem') });
  const globalData = await global.json();
  assert.equal(global.status, 200);
  assert.ok(globalData.gem.data);
  assert.equal(globalData.gfs, undefined);
  assert.deepEqual(resources, ['forecast-cmc_gem_seamless']);
  resources.length = 0;
  const unsupported = await GET({ url: new URL('http://localhost/?city=hurghada&source=dwd-d2') });
  assert.match((await unsupported.json()).dwdD2.unavailable, /dækker ikke/);
  assert.deepEqual(resources, []);
  for (const get of [GET, getGlobalForecasts]) {
    for (const source of ['unknown', '', 'gfs&source=gfs']) {
      assert.equal((await get({ url: new URL(`http://localhost/?city=aarhus&source=${source}`) })).status, 400);
    }
  }
});
