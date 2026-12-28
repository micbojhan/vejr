import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { cities, getCity, hasDmiSiteCoverage } from '../src/lib/cities.js';
import { stations, stationForCity } from '../src/lib/stations.js';
import { load } from '../src/routes/+page.server.js';
import { forecastHistory } from '../src/lib/server/forecast-history.js';
import { rawWeatherHistory } from '../src/lib/server/raw-weather-history.js';

let weather;
let longForecast;
let iconForecast;
let dmiForecast;
let dmiSite;
let metModel;
let europeanForecasts;
let globalForecasts;
let rainAlert;
let cacheDirectory;
let originalCwd;

before(async () => {
  originalCwd = process.cwd();
  cacheDirectory = await mkdtemp(path.resolve('.env.cities-cache-test-'));
  process.chdir(cacheDirectory);
  ({ GET: weather } = await import('../src/routes/api/weather/+server.js'));
  ({ GET: longForecast } = await import('../src/routes/api/long-forecast/+server.js'));
  ({ GET: iconForecast } = await import('../src/routes/api/icon-forecast/+server.js'));
  ({ GET: dmiForecast } = await import('../src/routes/api/dmi-forecast/+server.js'));
  ({ GET: dmiSite } = await import('../src/routes/api/dmi-site/+server.js'));
  ({ GET: metModel } = await import('../src/routes/api/met-model/+server.js'));
  ({ GET: europeanForecasts } = await import('../src/routes/api/european-forecasts/+server.js'));
  ({ GET: globalForecasts } = await import('../src/routes/api/global-forecasts/+server.js'));
  ({ GET: rainAlert } = await import('../src/routes/api/rain-alert/+server.js'));
});

after(async () => {
  process.chdir(originalCwd);
  await rm(cacheDirectory, { recursive: true, force: true });
});

const event = (query = '') => ({ url: new URL(`http://localhost/${query}`) });

test('byvalg har en standard og afviser ukendte eller gentagne værdier', async () => {
  assert.equal(getCity(new URLSearchParams()), cities.aarhus);
  assert.deepEqual(Object.keys(cities), ['aarhus', 'silkeborg', 'hurghada', 'playa-del-ingles']);
  assert.deepEqual(Object.keys(stations).sort(), ['05135', '06039', '06068', '06072']);
  assert.equal(stationForCity('aarhus').id, '06072');
  assert.equal(load(event('?city=aarhus')).station, stations['06072']);
  assert.equal(load(event('?station=06072')).city, cities.aarhus);
  assert.equal(load(event('?station=06072')).station, stations['06072']);
  assert.equal(stationForCity('silkeborg').id, '06068');
  assert.equal(load(event('?city=playa-del-ingles')).city, cities['playa-del-ingles']);
  assert.equal(load(event('?city=playa-del-ingles')).station, undefined);
  assert.equal(cities['playa-del-ingles'].timeZone, 'Atlantic/Canary');
  assert.equal(hasDmiSiteCoverage(cities['playa-del-ingles']), false);
  for (const removed of ['langaa', 'laurbjerg', 'hadsten', 'sparkaer']) {
    assert.throws(() => load(event(`?city=${removed}`)), (error) => error.status === 404);
  }
  assert.equal(load(event('?city=hurghada')).city, cities.hurghada);
  assert.equal(load(event('?city=hurghada')).station, undefined);
  assert.equal(load(event('?city=hurghada')).climate, null);
  assert.equal(hasDmiSiteCoverage(cities.hurghada), true);
  assert.equal(cities.hurghada.coverage.dmi, false);
  assert.equal(hasDmiSiteCoverage({ coverage: { dmi: false } }), false);
  assert.equal(hasDmiSiteCoverage({ coverage: { dmi: true, dmiSite: false } }), false);
  assert.throws(() => load(event('?city=hurghada&station=06072')), (error) => error.status === 404);
  assert.throws(() => load(event('?city=unknown')), (error) => error.status === 404);
  for (const get of [weather, longForecast, iconForecast, dmiForecast, globalForecasts]) {
    for (const query of ['?city=unknown', '?city=', '?city=aarhus&city=hadsten']) {
      assert.equal((await get(event(query))).status, 400);
    }
  }
});

test('Hurghada bruger DMI- og Yr-stedprognoser, afviser regionale modeller og henter globale modeller', async (t) => {
  const previousEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'development';
  t.after(() => {
    if (previousEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousEnv;
  });
  const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new Error('Uventet netværkskald'); });
  const latest = t.mock.method(rawWeatherHistory, 'latest', async ({ source, resource }) => {
    if (source === 'dmi-site') {
      const payloads = {
        forecast: {
          id: '361291', timezone: 'Africa/Cairo',
          timeserie: [{ localTimeIso: '2026-12-19T14:00:00+02:00', temp: 25, windSpeed: 3 }]
        },
        location: {
          regionalForecast: {
            area: 'Hurghada', headline: 'Solrigt', date: '2026-12-19',
            valid: '2026-12-19', weatherForecast: 'Solrigt og tørt'
          },
          sun: []
        },
        warnings: { warnings: [] }
      };
      return {
        payloadJson: JSON.stringify(payloads[resource]),
        fetchedAt: '2026-12-19T12:00:00Z'
      };
    }
    return ({
    payloadJson: JSON.stringify({
      hourly: {
        time: [1797688800], temperature_2m: [25], apparent_temperature: [25],
        precipitation: [0], wind_speed_10m: [3], cloud_cover: [10],
        relative_humidity_2m: [30], pressure_msl: [1010]
      },
      hourly_units: {
        time: 'unixtime', temperature_2m: '°C', apparent_temperature: '°C', precipitation: 'mm',
        wind_speed_10m: 'm/s', cloud_cover: '%', relative_humidity_2m: '%', pressure_msl: 'hPa'
      }
    }),
    fetchedAt: '2026-12-19T12:00:00Z'
    });
  });
  const request = event('?city=hurghada');
  for (const get of [dmiForecast, metModel, rainAlert]) {
    const response = await get(request);
    assert.equal(response.status, 400);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.match((await response.json()).error, /denne by|Aarhus/);
  }
  assert.equal(latest.mock.callCount(), 0);

  const dmiResponse = await dmiSite(request);
  assert.equal(dmiResponse.status, 200);
  const dmiData = await dmiResponse.json();
  assert.equal(dmiData.forecast.data.points[0].temperature, 25);
  assert.equal(dmiData.location.data.regionalForecast.area, 'Hurghada');
  assert.equal(latest.mock.callCount(), 3);

  const response = await europeanForecasts(request);
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.match(data.knmi.unavailable, /dækker ikke/);
  assert.equal(data.ukmo.data.points[0].temperature, 25);
  assert.equal(data.ecmwf.data.points[0].temperature, 25);
  assert.equal(data.ecmwfOpenData.data.points[0].temperature, 25);
  assert.equal(data.dwdGlobal.data.points[0].temperature, 25);
  assert.equal(data.dwdAicon.data.points[0].temperature, 25);
  assert.equal(data.dwdEurope.unavailable.includes('dækker ikke'), true);
  assert.equal(data.dwdD2.unavailable.includes('dækker ikke'), true);
  assert.equal(data.meteofrance.data.points[0].temperature, 25);
  assert.equal(data.meteofranceWorld.data.points[0].temperature, 25);
  assert.equal(data.meteofranceEurope.unavailable.includes('dækker ikke'), true);
  assert.match(data.chmi.unavailable, /dækker ikke/);
  assert.equal(data.ecmwf.data.retrievedAt, '2026-12-19T12:00:00Z');
  const modelArchives = latest.mock.calls.map((call) => call.arguments[0])
    .filter(({ source }) => source === 'open-meteo');
  assert.equal(modelArchives.length, 7);
  assert.deepEqual(modelArchives.sort((a, b) => a.resource.localeCompare(b.resource)), [
    { source: 'open-meteo', resource: 'forecast-dwd_aicon_global_native', city: 'hurghada' },
    { source: 'open-meteo', resource: 'forecast-dwd_icon_global', city: 'hurghada' },
    { source: 'open-meteo', resource: 'forecast-ecmwf_ifs', city: 'hurghada' },
    { source: 'open-meteo', resource: 'forecast-ecmwf_ifs025', city: 'hurghada' },
    { source: 'open-meteo', resource: 'forecast-meteofrance_arpege_world', city: 'hurghada' },
    { source: 'open-meteo', resource: 'forecast-meteofrance_seamless', city: 'hurghada' },
    { source: 'open-meteo', resource: 'forecast-ukmo_global_deterministic_10km', city: 'hurghada' }
  ]);
  const globalResponse = await globalForecasts(request);
  const globalData = await globalResponse.json();
  for (const source of ['gfs', 'gem', 'jma', 'cma']) {
    assert.equal(globalData[source].data.points[0].temperature, 25);
    assert.equal(globalData[source].data.retrievedAt, '2026-12-19T12:00:00Z');
  }
  assert.equal(latest.mock.callCount(), 14);
  assert.deepEqual(latest.mock.calls.slice(10).map((call) => call.arguments[0].resource).sort(),
    ['forecast-cma_grapes_global', 'forecast-cmc_gem_seamless', 'forecast-jma_seamless', 'forecast-ncep_gfs_seamless']);
  assert.equal(fetch.mock.callCount(), 0);
});

test('manglende prognoser forhindrer ikke de andre modeller i at svare', async (t) => {
  const previousEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'development';
  t.after(() => {
    if (previousEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousEnv;
  });
  const requests = [];
  const fetch = t.mock.method(globalThis, 'fetch', async (input) => {
    requests.push(new URL(input));
    throw new Error('Forventet livefejl for manglende arkivdata');
  });
  t.mock.method(console, 'error', () => {});
  const latest = t.mock.method(rawWeatherHistory, 'latest', async ({ resource }) =>
    ['forecast-ecmwf_ifs', 'forecast-meteofrance_seamless', 'forecast-cmc_gem_seamless',
      'forecast-cma_grapes_global'].includes(resource) ? null : ({
    payloadJson: JSON.stringify({
      hourly: { time: [1797688800], temperature_2m: [3], apparent_temperature: [1], precipitation: [0],
        wind_speed_10m: [4], cloud_cover: [80], relative_humidity_2m: [90], pressure_msl: [1000] },
      hourly_units: { time: 'unixtime', temperature_2m: '°C', apparent_temperature: '°C', precipitation: 'mm',
        wind_speed_10m: 'm/s', cloud_cover: '%', relative_humidity_2m: '%', pressure_msl: 'hPa' }
    }),
    fetchedAt: '2026-12-19T12:00:00Z'
  }));
  const response = await europeanForecasts(event('?city=silkeborg'));
  const data = await response.json();
  assert.equal(response.status, 200);
  assert.equal(data.knmi.data.points[0].temperature, 3);
  assert.equal(data.ukmo.data.points[0].temperature, 3);
  assert.equal(data.chmi.data.points[0].temperature, 3);
  assert.match(data.ecmwf.error, /ikke tilgængelig/);
  assert.match(data.meteofrance.error, /ikke tilgængelig/);
  assert.ok(latest.mock.calls.some((call) => call.arguments[0].resource === 'forecast-chmi_aladin_central_europe_2km'));
  const globalResponse = await globalForecasts(event('?city=silkeborg'));
  const globalData = await globalResponse.json();
  assert.equal(globalData.gfs.data.points[0].temperature, 3);
  assert.equal(globalData.jma.data.points[0].temperature, 3);
  assert.match(globalData.gem.error, /ikke tilgængelig/);
  assert.match(globalData.cma.error, /ikke tilgængelig/);
  assert.equal(fetch.mock.callCount(), 4);
  assert.deepEqual(requests.map((url) => url.searchParams.get('models')).sort(),
    ['cma_grapes_global', 'cmc_gem_seamless', 'ecmwf_ifs', 'meteofrance_seamless']);
});

test('alle prognoser bruger den valgte by og caches adskilt', async (t) => {
  t.mock.method(forecastHistory, 'saveForecast', async () => {});
  t.mock.method(forecastHistory, 'saveObservations', async () => {});
  const saveRaw = t.mock.method(rawWeatherHistory, 'save', async () => {});
  t.mock.method(rawWeatherHistory, 'latest', async () => ({
    payloadJson: '{"features":[]}', fetchedAt: '2026-12-19T12:00:00Z'
  }));
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  const requests = [];
  globalThis.fetch = async (url) => {
    requests.push(url);
    if (url.host === 'opendataapi.dmi.dk') {
      return Response.json({ features: [] });
    }
    if (url.host === 'api.met.no') {
      return Response.json({ properties: { timeseries: [] } });
    }
    const hourly = {
      time: [1797688800], temperature_2m: [3], apparent_temperature: [1], precipitation: [0],
      wind_speed_10m: [4], cloud_cover: [80], relative_humidity_2m: [90], pressure_msl: [1000]
    };
    const hourly_units = {
      time: 'unixtime', temperature_2m: '°C', apparent_temperature: '°C', precipitation: 'mm',
      wind_speed_10m: 'm/s', cloud_cover: '%', relative_humidity_2m: '%', pressure_msl: 'hPa'
    };
    return Response.json({ hourly, hourly_units });
  };

  for (const city of Object.values(cities)) {
    const request = event(`?city=${city.id}`);
    const responses = await Promise.all([
      weather(request), longForecast(request), iconForecast(request), iconForecast(request),
      ...(city.coverage.dmi ? [dmiForecast(request), dmiForecast(request)] : [])
    ]);
    assert.ok(responses.every((response) => response.status === 200));
    if (!city.coverage.dmi) assert.equal((await dmiForecast(request)).status, 400);
    const met = requests.filter((url) => url.host === 'api.met.no'
      && url.searchParams.get('lat') === String(city.lat)
      && url.searchParams.get('lon') === String(city.lon));
    assert.equal(met.length, 2, city.name);
    const models = requests.filter((url) => url.host === 'api.open-meteo.com'
      && url.searchParams.get('latitude') === String(city.lat)
      && url.searchParams.get('longitude') === String(city.lon));
    assert.equal(models.length, city.coverage.dmi ? 2 : 1, city.name);
    assert.deepEqual(models.map((url) => url.searchParams.get('models')).sort(),
      city.coverage.dmi ? ['dmi_harmonie_arome_europe', 'dwd_icon_seamless'] : ['dwd_icon_seamless']);
  }
  assert.equal(requests.filter((url) => url.host === 'opendataapi.dmi.dk').length, 0);
  const count = requests.length;
  assert.equal((await weather(event())).status, 200);
  assert.equal((await longForecast(event())).status, 200);
  assert.equal((await iconForecast(event())).status, 200);
  assert.equal((await dmiForecast(event())).status, 200);
  assert.equal(requests.length, count);
  assert.equal(saveRaw.mock.callCount(), count);
});
