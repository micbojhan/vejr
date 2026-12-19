import assert from 'node:assert/strict';
import test from 'node:test';
import { createIconClient } from '../src/lib/server/icon.js';

test('tilpasser nedbør fra foregående til efterfølgende time og cacher svaret', async () => {
  let now = Date.parse('2026-12-19T14:00:00Z');
  let calls = 0;
  const fetchForecast = createIconClient(async (url) => {
    calls++;
    assert.equal(url.searchParams.get('models'), 'dwd_icon_seamless');
    assert.equal(url.searchParams.get('wind_speed_unit'), 'ms');
    assert.equal(url.searchParams.get('forecast_days'), '16');
    for (const field of ['dew_point_2m', 'rain', 'snowfall', 'weather_code', 'surface_pressure', 'wind_direction_10m', 'wind_gusts_10m']) {
      assert.ok(url.searchParams.get('hourly').split(',').includes(field));
    }
    for (const field of ['shortwave_radiation', 'sunshine_duration', 'wet_bulb_temperature_2m',
      'cloud_cover_low', 'cloud_cover_mid', 'cloud_cover_high', 'wind_speed_80m',
      'wind_direction_120m', 'temperature_180m', 'soil_temperature_54cm',
      'soil_moisture_27_to_81cm', 'visibility', 'snow_depth', 'showers',
      'evapotranspiration', 'cape', 'uv_index', 'uv_index_clear_sky']) {
      assert.ok(url.searchParams.get('hourly').split(',').includes(field));
    }
    for (const field of ['temperature_2m_max', 'temperature_2m_min', 'precipitation_sum', 'rain_sum', 'snowfall_sum', 'weather_code', 'wind_speed_10m_max', 'wind_gusts_10m_max', 'wind_direction_10m_dominant', 'sunrise', 'sunset', 'uv_index_max', 'precipitation_probability_max', 'pressure_msl_mean', 'moon_phase']) {
      assert.ok(url.searchParams.get('daily').split(',').includes(field));
    }
    assert.equal(url.searchParams.get('timezone'), 'UTC');
    return new Response(JSON.stringify({
      hourly_units: { time: 'unixtime', temperature_2m: '°C', apparent_temperature: '°C', precipitation: 'mm', wind_speed_10m: 'm/s', cloud_cover: '%', relative_humidity_2m: '%', pressure_msl: 'hPa' },
      hourly: {
        time: [1797688800, 1797692400, 1797699600],
        temperature_2m: [3, 4, 5],
        apparent_temperature: [1, 2, 3],
        precipitation: [0.2, 0.8, 1.5],
        wind_speed_10m: [2, 3, 4],
        cloud_cover: [70, 80, 90],
        relative_humidity_2m: [60, 65, 70],
        pressure_msl: [1000, 1001, 1002]
      },
      timezone: 'GMT',
      timezone_abbreviation: 'GMT',
      utc_offset_seconds: 0,
      daily_units: { time: 'unixtime', precipitation_sum: 'mm' },
      daily: { time: [1797638400], precipitation_sum: [2.4] }
    }));
  }, () => now);

  const [first, concurrent] = await Promise.all([fetchForecast(), fetchForecast()]);
  assert.deepEqual(first, concurrent);
  assert.equal(first.points[0].precipitation, 0.8);
  assert.deepEqual(first.daily, [{ time: '2026-12-19T00:00:00.000Z', precipitation_sum: 2.4 }]);
  assert.deepEqual(first.dailyUnits, { time: 'unixtime', precipitation_sum: 'mm' });
  assert.equal(first.timezone, 'GMT');
  assert.equal(first.points[1].precipitation, null);
  assert.equal(first.points[2].precipitation, null);
  assert.equal(calls, 1);
  now += 1_799_999;
  await fetchForecast();
  assert.equal(calls, 1);
  now++;
  await fetchForecast();
  assert.equal(calls, 2);
});

test('afviser uventede enheder og forsøger igen ved næste kald', async () => {
  let calls = 0;
  const fetchForecast = createIconClient(async () => {
    calls++;
    return new Response(JSON.stringify({
      hourly_units: { time: 'unixtime', temperature_2m: '°C', apparent_temperature: '°C', precipitation: 'mm', wind_speed_10m: 'km/h', cloud_cover: '%', relative_humidity_2m: '%', pressure_msl: 'hPa' },
      hourly: { time: [1797688800], temperature_2m: [3], apparent_temperature: [1], precipitation: [0], wind_speed_10m: [4], cloud_cover: [80], relative_humidity_2m: [90], pressure_msl: [1000] }
    }));
  });
  await assert.rejects(fetchForecast(), /uventede enheder/);
  await assert.rejects(fetchForecast(), /uventede enheder/);
  assert.equal(calls, 2);
});

test('afviser tomme eller ugyldige prognosepunkter', async () => {
  const units = { time: 'unixtime', temperature_2m: '°C', apparent_temperature: '°C', precipitation: 'mm', wind_speed_10m: 'm/s', cloud_cover: '%', relative_humidity_2m: '%', pressure_msl: 'hPa' };
  const hourly = { time: [1797688800], temperature_2m: [3], apparent_temperature: [1], precipitation: [0], wind_speed_10m: [4], cloud_cover: [80], relative_humidity_2m: [90], pressure_msl: [1000] };
  const response = (values) => createIconClient(async () => new Response(JSON.stringify({ hourly_units: units, hourly: values })));

  const empty = Object.fromEntries(Object.keys(hourly).map((field) => [field, []]));
  await assert.rejects(response(empty)(), /ingen prognosepunkter/);
  await assert.rejects(response({ ...hourly, temperature_2m: ['3'] })(), /ugyldig værdi/);
  await assert.rejects(response({ ...hourly, time: [1797688801] })(), /ugyldigt tidspunkt/);
});
