import assert from 'node:assert/strict';
import test from 'node:test';
import { createArchivedWeatherFetch } from '../src/lib/server/raw-weather-fetch.js';
import { rawWeatherHistory } from '../src/lib/server/raw-weather-history.js';
import { fetchMetJson } from '../src/lib/server/met.js';
import { fetchDmiObservations } from '../src/lib/server/weather.js';
import { fetchRadarTimeline } from '../src/lib/server/rainviewer.js';

const fetchedAt = '2026-12-19T12:34:56.000Z';

test('archives complete responses with explicit identities and preserves the response', async () => {
  const cases = [
    ['https://api.met.no/weatherapi/locationforecast/2.0/complete?lat=56.1572&lon=10.2108', 'met', 'locationforecast', 'aarhus'],
    ['https://api.met.no/weatherapi/subseasonal/1.0/complete?lat=56.1697&lon=9.5451', 'met', 'subseasonal', 'silkeborg'],
    ['https://api.open-meteo.com/v1/forecast?latitude=56.1572&longitude=10.2108&models=dwd_icon_seamless', 'open-meteo', 'forecast-dwd_icon_seamless', 'aarhus'],
    ['https://api.open-meteo.com/v1/forecast?latitude=56.1572&longitude=10.2108&models=metno_nordic', 'open-meteo', 'forecast-metno_nordic', 'aarhus'],
    ['https://api.open-meteo.com/v1/forecast?latitude=56.1572&longitude=10.2108&models=dmi_harmonie_arome_europe', 'open-meteo', 'forecast-dmi_harmonie_arome_europe', 'aarhus'],
    ['https://api.open-meteo.com/v1/forecast?latitude=56.1572&longitude=10.2108&models=knmi_harmonie_arome_europe', 'open-meteo', 'forecast-knmi_harmonie_arome_europe', 'aarhus'],
    ['https://api.open-meteo.com/v1/forecast?latitude=56.1572&longitude=10.2108&models=ukmo_global_deterministic_10km', 'open-meteo', 'forecast-ukmo_global_deterministic_10km', 'aarhus'],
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
    ['https://www.dmi.dk/NinJo2DmiDk/ninjo2dmidk?cmd=odj&stations=22331&datatype=obs', 'dmi-site', 'sea-level-22331-obs'],
    ['https://www.dmi.dk/NinJo2DmiDk/ninjo2dmidk?cmd=odj&stations=22331&datatype=fcst', 'dmi-site', 'sea-level-22331-fcst'],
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
    const response = await wrapped(request);
    assert.equal(response.headers.get('x-upstream'), 'value');
    assert.deepEqual(await response.json(), payload);
    assert.deepEqual(records.at(-1), { source, resource, ...(city ? { city } : {}), fetchedAt, payload });
    assert.ok(!JSON.stringify(records.at(-1)).includes('SECRET'));
  }
  assert.equal(requests.length, cases.length);
  assert.equal(records.length, cases.length);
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
  assert.equal(Object.hasOwn(records[0], 'city'), false);
  assert.equal(Object.hasOwn(records[1], 'city'), false);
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

test('production in-memory clients archive only actual upstream requests', async () => {
  const originalFetch = globalThis.fetch;
  const originalSave = rawWeatherHistory.save;
  const records = [];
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
    await fetchMetJson(url);
    await fetchMetJson(url);
    await fetchDmiObservations();
    await fetchDmiObservations();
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
