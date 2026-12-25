import assert from 'node:assert/strict';
import test from 'node:test';
import { cities } from '../src/lib/cities.js';
import { createBbcForecastClient, parseBbcForecast } from '../src/lib/server/bbc-forecast.js';
import { GET } from '../src/routes/api/bbc-forecast/+server.js';

const row = (localDate, timeslot, values = {}) => ({
  localDate, timeslot, temperatureC: 6, feelsLikeTemperatureC: 4, windSpeedKph: 36,
  gustSpeedKph: 18, humidity: 80, precipitationProbabilityInPercent: 40, ...values
});
const payload = (reports, id = '2624652') => ({
  location: { id }, issueDate: '2026-12-24T23:59:28+01:00',
  forecasts: [{ detailed: { reports } }]
});

test('normalizes BBC forecasts using the city timezone and converts wind to m/s', () => {
  const parsed = parseBbcForecast(payload([row('2026-12-25', '02:00')]), cities.aarhus);
  assert.equal(parsed.issuedAt, '2026-12-24T23:59:28+01:00');
  assert.deepEqual(parsed.points[0], {
    time: '2026-12-25T01:00:00.000Z', temperature: 6, apparentTemperature: 4,
    windSpeed: 10, windGust: 5, humidity: 80, precipitationProbability: 40,
    precipitation: null, pressure: null, cloudCover: null
  });
  const egypt = parseBbcForecast(payload([row('2026-12-25', '02:00')], '361291'), cities.hurghada);
  assert.equal(egypt.points[0].time, '2026-12-25T00:00:00.000Z');
});

test('does not assign ambiguous or nonexistent daylight-saving times to the wrong hour', () => {
  const result = parseBbcForecast(payload([
    row('2026-03-29', '02:00'), row('2026-03-29', '03:00'),
    row('2026-10-25', '02:00'), row('2026-10-25', '03:00')
  ]), cities.aarhus);
  assert.deepEqual(result.points.map((point) => point.time), [
    '2026-03-29T01:00:00.000Z', '2026-10-25T02:00:00.000Z'
  ]);
  assert.throws(() => parseBbcForecast(payload([row('2026-02-30', '12:00')]), cities.aarhus), /ingen gyldige/);
  assert.throws(() => parseBbcForecast(payload([row('2026-12-25', '02:00')], '361291'), cities.aarhus), /ugyldigt/);
});

test('applies per-location cache policy and surfaces upstream errors', async () => {
  const delays = [];
  const requests = [];
  const cache = async (key, load) => ({
    data: await load({
      setMinimumDelay: (value) => delays.push(value),
      setExpiresAt: () => {},
      setRequestUrl: (url) => requests.push([key, url])
    }),
    retrievedAt: '2026-12-25T01:00:00.000Z'
  });
  const client = createBbcForecastClient({
    cache,
    fetchImpl: async () => Response.json(payload([row('2026-12-25', '02:00')]), {
      headers: { 'cache-control': 'max-age=120' }
    })
  });
  const result = await client(cities.aarhus);
  assert.equal(result.retrievedAt, '2026-12-25T01:00:00.000Z');
  assert.deepEqual(delays, [900000, 120000]);
  assert.match(requests[0][1], /aggregated\/2624652$/);
  await assert.rejects(client(cities.silkeborg), /ikke tilgængelig/);
  const failed = createBbcForecastClient({ cache, fetchImpl: async () => new Response('', { status: 503 }) });
  await assert.rejects(failed(cities.aarhus), /HTTP 503/);
});

test('preserves a longer BBC retry-after and does not hide a throttling error', async () => {
  const delays = [];
  const client = createBbcForecastClient({
    archive: { latest: async () => null },
    cache: async (_key, load) => {
      try {
        return { data: await load({ setMinimumDelay: (value) => delays.push(value), setExpiresAt() {} }) };
      } catch (error) {
        return { error: error.message };
      }
    },
    fetchImpl: async () => new Response('', { status: 429, headers: { 'retry-after': '3600' } })
  });
  await assert.rejects(client(cities.aarhus), /HTTP 429/);
  assert.deepEqual(delays, [900000, 3600000]);
});

test('serves the last archived forecast with its original fetch time and a visible upstream error', async () => {
  const fetchedAt = '2026-12-25T00:00:00.000Z';
  const client = createBbcForecastClient({
    now: () => Date.parse('2026-12-25T01:00:00.000Z'),
    cache: async () => ({ error: 'BBC svarede med HTTP 503' }),
    archive: { latest: async ({ city }) => city === 'aarhus'
      ? { fetchedAt, payloadJson: JSON.stringify(payload([row('2026-12-25', '02:00')])) } : null }
  });
  const result = await client(cities.aarhus);
  assert.equal(result.retrievedAt, fetchedAt);
  assert.equal(result.staleError, 'BBC svarede med HTTP 503');
  assert.equal(result.points[0].temperature, 6);
  await assert.rejects(client(cities.hurghada), /HTTP 503/);
  const expired = createBbcForecastClient({
    now: () => Date.parse('2026-12-25T01:00:00.000Z'),
    cache: async () => ({ error: 'BBC svarede med HTTP 503' }),
    archive: { latest: async () => ({ fetchedAt: '2026-10-01T00:00:00Z', payloadJson: '{}' }) }
  });
  await assert.rejects(expired(cities.aarhus), /for gammel/);
});

test('route rejects unsupported and invalid cities without fetching', async () => {
  for (const search of ['?city=silkeborg', '?city=unknown', '?city=aarhus&city=hurghada']) {
    const response = await GET({ url: new URL(`http://localhost/api/bbc-forecast${search}`) });
    assert.equal(response.status, 400);
    assert.ok((await response.json()).error);
  }
});
