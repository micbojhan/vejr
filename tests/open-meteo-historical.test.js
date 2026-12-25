import assert from 'node:assert/strict';
import test from 'node:test';
import { cities } from '../src/lib/cities.js';
import { createOpenMeteoHistoricalClient, historicalWeatherUrl } from '../src/lib/server/open-meteo-historical.js';

const now = Date.parse('2026-12-20T09:30:00Z');
const times = ['2026-12-20T07:00:00Z', '2026-12-20T08:00:00Z', '2026-12-20T09:00:00Z']
  .map((time) => Date.parse(time) / 1000);
const payload = {
  timezone: 'GMT',
  hourly_units: {
    time: 'unixtime', temperature_2m: '°C', apparent_temperature: '°C',
    precipitation: 'mm', wind_speed_10m: 'm/s', cloud_cover: '%',
    relative_humidity_2m: '%', pressure_msl: 'hPa'
  },
  hourly: {
    time: times,
    temperature_2m: [20, 21, 22],
    apparent_temperature: [19, 20, 21],
    precipitation: [0, 1.2, 0.3],
    wind_speed_10m: [4, 5, 6],
    cloud_cover: [10, 20, 30],
    relative_humidity_2m: [50, 55, 60],
    pressure_msl: [1010, 1011, 1012]
  }
};

test('builds the verified Hurghada ECMWF IFS archive request for the graph window', () => {
  const url = historicalWeatherUrl(cities.hurghada, Date.parse('2026-12-25T10:00:00Z'));
  assert.equal(url.origin, 'https://archive-api.open-meteo.com');
  assert.equal(url.pathname, '/v1/archive');
  assert.equal(url.searchParams.get('latitude'), '27.2579');
  assert.equal(url.searchParams.get('longitude'), '33.8116');
  assert.equal(url.searchParams.get('start_date'), '2026-12-14');
  assert.equal(url.searchParams.get('end_date'), '2026-12-25');
  assert.equal(url.searchParams.get('models'), 'ecmwf_ifs025');
  assert.equal(url.searchParams.get('timezone'), 'UTC');
  assert.equal(url.searchParams.get('timeformat'), 'unixtime');
  assert.equal(url.searchParams.get('wind_speed_unit'), 'ms');
});

test('parses reanalysis metrics, aligns completed-hour precipitation and excludes unfinished hours', async () => {
  let requestUrl;
  const fetchHistoricalWeather = createOpenMeteoHistoricalClient({
    now: () => now,
    fetchImpl: async (url) => {
      requestUrl = url;
      return Response.json(payload);
    }
  });
  const result = await fetchHistoricalWeather(cities.hurghada);
  assert.equal(requestUrl.searchParams.get('models'), 'ecmwf_ifs025');
  assert.equal(result.retrievedAt, '2026-12-20T09:30:00.000Z');
  assert.equal(result.model, 'ecmwf_ifs025');
  assert.deepEqual(result.points.map((point) => point.time), [
    '2026-12-20T07:00:00.000Z', '2026-12-20T08:00:00.000Z'
  ]);
  assert.deepEqual(result.points[0], {
    time: '2026-12-20T07:00:00.000Z', temperature: 20, apparentTemperature: 19,
    windSpeed: 4, cloudCover: 10, humidity: 50, pressure: 1010, precipitation: 1.2
  });
});

test('reports upstream and invalid archive responses instead of returning empty actuals', async () => {
  const unavailable = createOpenMeteoHistoricalClient({
    now: () => now, fetchImpl: async () => new Response('', { status: 503 })
  });
  await assert.rejects(unavailable(cities.hurghada), /HTTP 503/);

  const invalid = createOpenMeteoHistoricalClient({
    now: () => now, fetchImpl: async () => Response.json({ hourly: {} })
  });
  await assert.rejects(invalid(cities.hurghada), /ugyldigt prognosesvar/);
});
