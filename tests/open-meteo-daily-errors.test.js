import assert from 'node:assert/strict';
import test from 'node:test';
import { openMeteoCache } from '../src/lib/server/open-meteo-cache.js';
import { createIconClient } from '../src/lib/server/icon.js';
import { createMetModelClient } from '../src/lib/server/met-model.js';
import { rawWeatherHistory } from '../src/lib/server/raw-weather-history.js';
import { GET as getIcon } from '../src/routes/api/icon-forecast/+server.js';
import { GET as getMetModel } from '../src/routes/api/met-model/+server.js';

const city = { lat: 56.1572, lon: 10.2108 };
const hourly_units = { time: 'unixtime', temperature_2m: '°C', apparent_temperature: '°C', precipitation: 'mm', wind_speed_10m: 'm/s', cloud_cover: '%', relative_humidity_2m: '%', pressure_msl: 'hPa' };
const hourly = {
  time: [1797688800, 1797692400], temperature_2m: [3, 4], apparent_temperature: [1, 2],
  precipitation: [0.2, 0.8], wind_speed_10m: [2, 3], cloud_cover: [70, 80],
  relative_humidity_2m: [60, 65], pressure_msl: [1000, 1001]
};
const valid = {
  daily_units: { time: 'unixtime', temperature_2m_max: '°C' },
  daily: { time: [1797638400], temperature_2m_max: [5] }
};

for (const [name, createClient] of [['ICON', createIconClient], ['MET Nordic', createMetModelClient]]) {
  test(`${name}: bevarer timeprognosen ved manglende eller ugyldige dagsdata`, async () => {
    const makeClient = (dailyData) => createClient(async () => Response.json({
      hourly_units, hourly, ...dailyData
    }), () => Date.parse('2026-12-19T14:00:00Z'));
    const baseline = await makeClient(valid)(city);
    assert.equal(baseline.dailyError, undefined);
    for (const dailyData of [
      {},
      { daily: null },
      { daily: { time: '2026-12-19' } },
      { ...valid, daily: { time: [1797638400], temperature_2m_max: [] } },
      { ...valid, daily: { time: [1797638400], temperature_2m_max: ['5'] } },
      { ...valid, daily: { time: [8640000086400], temperature_2m_max: [5] } },
      { ...valid, daily_units: null },
      { ...valid, daily_units: { ...valid.daily_units, time: 'iso8601' } }
    ]) {
      const forecast = await makeClient(dailyData)(city);
      assert.deepEqual(forecast.points, baseline.points);
      assert.equal(forecast.retrievedAt, baseline.retrievedAt);
      assert.deepEqual(forecast.daily, []);
      assert.equal(typeof forecast.dailyError, 'string');
      assert.ok(forecast.dailyError.length > 0);
      assert.equal(Object.hasOwn(forecast, 'dailyUnits'), false);
    }
    const invalidHours = createClient(async () => Response.json({
      hourly_units: { ...hourly_units, wind_speed_10m: 'km/h' }, hourly,
      daily: { time: 'invalid' }
    }));
    await assert.rejects(invalidHours(city), /uventede enheder/);
  });
}

test('begge API-endpoints leverer timeprognose og dailyError fra arkiv uden netværkskald', async (t) => {
  const previousEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'development';
  t.after(() => {
    if (previousEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousEnv;
  });
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('Uventet netværkskald'); });
  t.mock.method(openMeteoCache, 'get', () => undefined);
  const resources = [];
  t.mock.method(rawWeatherHistory, 'latest', async ({ resource }) => {
    resources.push(resource);
    const dailyData = resource === 'forecast-dwd_icon_seamless'
      ? {}
      : { ...valid, daily_units: { ...valid.daily_units, time: 'iso8601' } };
    return {
      payloadJson: JSON.stringify({ hourly_units, hourly, ...dailyData }),
      fetchedAt: '2026-12-19T13:30:00Z'
    };
  });

  for (const get of [getIcon, getMetModel]) {
    const response = await get({ url: new URL('http://localhost/?city=aarhus') });
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.points.length, 2);
    assert.equal(result.points[0].precipitation, 0.8);
    assert.equal(result.retrievedAt, '2026-12-19T13:30:00Z');
    assert.deepEqual(result.daily, []);
    assert.match(result.dailyError, /^Open-Meteo returnerede /);
  }
  assert.deepEqual(resources, ['forecast-dwd_icon_seamless', 'forecast-metno_nordic']);
  assert.equal(globalThis.fetch.mock.callCount(), 0);
});
