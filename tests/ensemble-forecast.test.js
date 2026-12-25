import assert from 'node:assert/strict';
import test from 'node:test';
import { cities } from '../src/lib/cities.js';
import { createEnsembleForecastClient } from '../src/lib/server/ensemble-forecast.js';
import { createArchivedWeatherFetch, ensembleHourlyVariables } from '../src/lib/server/raw-weather-fetch.js';
import { buildForecastPeriods } from '../src/lib/forecast-periods.js';

const start = Date.parse('2026-12-25T00:00:00Z');

function responseData() {
  const time = Array.from({ length: 23 * 24 }, (_, i) => start / 1000 + i * 3600);
  const values = (value) => time.map(() => value);
  return {
    hourly_units: {
      time: 'unixtime', temperature_2m: '°C', apparent_temperature: '°C', precipitation: 'mm',
      wind_speed_10m: 'm/s', cloud_cover: '%', relative_humidity_2m: '%', pressure_msl: 'hPa'
    },
    hourly: {
      time, temperature_2m: values(21), apparent_temperature: values(20), precipitation: values(0.1),
      wind_speed_10m: values(4), cloud_cover: values(20), relative_humidity_2m: values(60), pressure_msl: values(1010)
    }
  };
}

test('requests and plots the GEFS ensemble mean through all 21 local days', async () => {
  let delay = 0;
  const client = createEnsembleForecastClient({
    now: () => start + 10 * 3_600_000,
    cache: async (key, load) => {
      assert.equal(key, 'gefs-ensemble-hurghada');
      return { data: await load({ setMinimumDelay: (value) => { delay = value; } }) };
    },
    fetchImpl: async (url) => {
      assert.equal(url.hostname, 'ensemble-api.open-meteo.com');
      assert.equal(url.searchParams.get('models'), 'ncep_gefs05_ensemble_mean');
      assert.equal(url.searchParams.get('forecast_days'), '23');
      assert.equal(url.searchParams.get('hourly'), ensembleHourlyVariables);
      return Response.json(responseData());
    }
  });
  const forecast = await client(cities.hurghada);
  assert.equal(delay, 6 * 60 * 60_000);
  assert.equal(forecast.points.length, 552);
  assert.equal(forecast.points[0].precipitation, 0.1);
  assert.equal(forecast.points.at(-1).precipitation, null);
  const periods = buildForecastPeriods({
    sources: [{ id: 'gefs', points: forecast.points, precipitationInterval: 'following-hour' }],
    now: start + 10 * 3_600_000, timeZone: cities.hurghada.timeZone
  });
  assert.equal(periods.daily[21].length, 21);
  assert.equal(periods.daily[21][20].sources[0].means.temperature, 21);
  assert.equal(periods.daily[21][20].sources[0].counts.temperature, 24);
  assert.ok(Math.abs(periods.daily[21][20].sources[0].precipitation.total - 2.4) < 1e-10);
});

test('reports provider errors and invalid units instead of inventing forecasts', async () => {
  const cache = async (_key, load) => ({ data: await load({ setMinimumDelay() {} }) });
  const failed = createEnsembleForecastClient({ cache, fetchImpl: async () => new Response(null, { status: 503 }) });
  await assert.rejects(failed(cities.hurghada), /HTTP 503/);
  const data = responseData();
  data.hourly_units.wind_speed_10m = 'km/h';
  const invalid = createEnsembleForecastClient({ cache, fetchImpl: async () => Response.json(data) });
  await assert.rejects(invalid(cities.hurghada), /uventede enheder/);
});

test('archives and replays only the supported ensemble request for known cities', async () => {
  const saved = [];
  let live = true;
  const wrapped = createArchivedWeatherFetch({
    now: () => start,
    rateLimitCache: { assertAvailable() {} },
    archiveOnly: () => !live,
    archive: {
      save: async (record) => saved.push(record),
      latest: async (identity) => {
        const record = saved.find((item) => item.city === identity.city && item.resource === identity.resource);
        return record && { payloadJson: JSON.stringify(record.payload), fetchedAt: record.fetchedAt };
      }
    },
    fetchImpl: async () => Response.json(responseData())
  });
  let requestUrl;
  const client = createEnsembleForecastClient({
    now: () => start,
    cache: async (_key, load) => ({ data: await load({ setMinimumDelay() {} }) }),
    fetchImpl: async (url, options) => { requestUrl = url; return wrapped(url, options); }
  });
  await client(cities.hurghada);
  assert.deepEqual(saved.map(({ source, resource, city }) => ({ source, resource, city })), [{
    source: 'open-meteo', resource: 'ensemble-ncep_gefs05_mean', city: 'hurghada'
  }]);
  live = false;
  assert.equal((await client(cities.hurghada)).retrievedAt, new Date(start).toISOString());
  const invalid = new URL(requestUrl);
  invalid.searchParams.set('forecast_days', '35');
  assert.equal((await wrapped(invalid)).status, 503);
  invalid.searchParams.set('forecast_days', '23');
  invalid.searchParams.set('latitude', '0');
  assert.equal((await wrapped(invalid)).status, 503);
});
