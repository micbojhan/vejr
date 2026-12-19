import assert from 'node:assert/strict';
import test from 'node:test';
import { cities, getCity } from '../src/lib/cities.js';
import { load } from '../src/routes/+page.server.js';
import { GET as weather } from '../src/routes/api/weather/+server.js';
import { GET as longForecast } from '../src/routes/api/long-forecast/+server.js';
import { GET as iconForecast } from '../src/routes/api/icon-forecast/+server.js';
import { GET as dmiForecast } from '../src/routes/api/dmi-forecast/+server.js';
import { forecastHistory } from '../src/lib/server/forecast-history.js';
import { rawWeatherHistory } from '../src/lib/server/raw-weather-history.js';

const event = (query = '') => ({ url: new URL(`http://localhost/${query}`) });

test('byvalg har en standard og afviser ukendte eller gentagne værdier', async () => {
  assert.equal(getCity(new URLSearchParams()), cities.aarhus);
  assert.equal(load(event('?city=langaa')).city, cities.langaa);
  assert.throws(() => load(event('?city=unknown')), (error) => error.status === 404);
  for (const get of [weather, longForecast, iconForecast, dmiForecast]) {
    for (const query of ['?city=unknown', '?city=', '?city=aarhus&city=hadsten']) {
      assert.equal((await get(event(query))).status, 400);
    }
  }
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
      dmiForecast(request), dmiForecast(request)
    ]);
    assert.ok(responses.every((response) => response.status === 200));
    const met = requests.filter((url) => url.host === 'api.met.no'
      && url.searchParams.get('lat') === String(city.lat)
      && url.searchParams.get('lon') === String(city.lon));
    assert.equal(met.length, 2, city.name);
    const models = requests.filter((url) => url.host === 'api.open-meteo.com'
      && url.searchParams.get('latitude') === String(city.lat)
      && url.searchParams.get('longitude') === String(city.lon));
    assert.equal(models.length, 2, city.name);
    assert.deepEqual(models.map((url) => url.searchParams.get('models')).sort(),
      ['dmi_harmonie_arome_europe', 'dwd_icon_seamless']);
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
