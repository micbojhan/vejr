import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchLongForecast } from '../src/lib/server/long-forecast.js';

test('viser højst 21 gyldige 24-timers perioder med nedbør og frost', async () => {
  const series = Array.from({ length: 25 }, (_, index) => ({
    time: new Date(Date.UTC(2026, 11, 20 + index)).toISOString(),
    data: { next_24_hours: { details: {
      air_temperature_min: -1,
      air_temperature_max: 4,
      precipitation_amount: 0,
      probability_of_precipitation: 60,
      probability_of_frost: 20
    } } }
  }));
  series.unshift({ time: 'invalid', data: { next_24_hours: { details: {} } } });
  const forecast = await fetchLongForecast(async (url) => {
    assert.equal(url.pathname, '/weatherapi/subseasonal/1.0/complete');
    return { properties: { meta: { updated_at: '2026-12-19T13:00:00Z' }, timeseries: series } };
  });

  assert.equal(forecast.periods.length, 21);
  assert.deepEqual(forecast.periods[0], {
    start: '2026-12-20T00:00:00.000Z',
    end: '2026-12-21T00:00:00.000Z',
    minimum: -1,
    maximum: 4,
    precipitation: 0,
    precipitationProbability: 60,
    frostProbability: 20
  });
  assert.equal(forecast.updatedAt, '2026-12-19T13:00:00Z');
});

test('giver en fejl ved et ugyldigt langtidsprognosesvar', async () => {
  await assert.rejects(fetchLongForecast(async () => ({})), /ugyldigt langtidsprognosesvar/);
});
