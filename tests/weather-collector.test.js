import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createDmiSiteCache } from '../src/lib/server/dmi-site-cache.js';
import { createForecastHistory } from '../src/lib/server/forecast-history.js';
import { recordHistory } from '../src/lib/server/history-recording.js';
import { createWeatherCollector } from '../src/lib/server/weather-collector.js';

const points = [{ time: '2026-12-19T13:00:00Z', temperature: 4 }];
const city = { id: 'aarhus' };
const forecast = { points, retrievedAt: '2026-12-19T12:00:00Z' };

function fixtures() {
  const calls = [];
  const clients = {
    fetchMetForecast: async (place) => {
      calls.push(['met', place.id]);
      return { forecastExtended: points, forecastUpdatedAt: '2026-12-19T11:00:00Z' };
    },
    getYrSite: async (id) => {
      calls.push(['yr', id]);
      return { forecast: { data: forecast, retrievedAt: forecast.retrievedAt }, location: {}, warnings: {}, celestial: {} };
    },
    getDmiSite: async (id) => {
      calls.push(['dmi', id]);
      return { forecast: { data: forecast, retrievedAt: forecast.retrievedAt }, location: {}, warnings: {}, seaLevel: {} };
    },
    getDmiClimate: async (id) => {
      calls.push(['climate', id]);
      const data = (parameterId) => ({
        data: { municipalityId: '0751', parameterId, points: [{ value: 0 }] },
        retrievedAt: forecast.retrievedAt
      });
      return { mean_temp: data('mean_temp'), acc_precip: data('acc_precip'), mean_wind_speed: data('mean_wind_speed') };
    },
    fetchDmiObservations: async () => {
      calls.push(['station']);
      return { observations: { temp_dry: { value: 0, observed: points[0].time } }, updatedAt: forecast.retrievedAt };
    },
    fetchLongForecast: async (place) => { calls.push(['met-long', place.id]); },
    fetchRadarTimeline: async () => { calls.push(['radar']); },
    collectAdditionalCityFeeds: async (id) => { calls.push(['additional', id]); },
    collectAdditionalGlobalFeeds: async () => { calls.push(['additional-global']); },
    collectDmiClimateDetails: async (id) => { calls.push(['climate-details', id]); }
  };
  for (const [method, source] of [
    ['fetchIconForecast', 'icon'], ['fetchMetModel', 'met-model'], ['fetchDmiForecast', 'dmi-model'],
    ['fetchKnmiForecast', 'knmi'], ['fetchUkmoForecast', 'ukmo']
  ]) {
    clients[method] = async (place) => {
      calls.push([source, place.id]);
      return forecast;
    };
  }
  const saved = [];
  const errors = [];
  let pruned = 0;
  const cached = new Map();
  const cache = async (key, load) => {
    if (cached.has(key)) return cached.get(key);
    let minimumDelay;
    try {
      const data = await load({ setMinimumDelay: (value) => { minimumDelay = value; } });
      const result = { data };
      cached.set(key, result);
      assert.equal(minimumDelay, 15 * 60_000);
      return result;
    } catch (error) {
      const result = { error: error.message };
      cached.set(key, result);
      assert.equal(minimumDelay, 15 * 60_000);
      return result;
    }
  };
  return {
    calls, clients, saved, errors, cache, getPruned: () => pruned,
    options: {
      places: [city], clients, cache, spacing: 0, random: () => 0.5,
      prune: async () => { pruned++; },
      snapshotCached: async () => {},
      save: async (value) => { saved.push(value); return []; },
      logger: { error: (...args) => errors.push(args) }
    }
  };
}

test('collects all active JSON weather resources and municipality observations', async () => {
  const fixture = fixtures();
  const collector = createWeatherCollector(fixture.options);
  assert.equal(await collector.runOnce(), true);
  assert.equal(fixture.getPruned(), 1);
  assert.deepEqual(fixture.calls.map(([name]) => name).sort(), [
    'station', 'radar', 'met', 'yr', 'dmi', 'icon', 'met-model', 'dmi-model',
    'knmi', 'ukmo', 'climate', 'climate-details', 'met-long', 'additional', 'additional-global'
  ].sort());
  assert.deepEqual(fixture.saved.flatMap((entry) => entry.forecasts ?? []).map(({ source }) => source).sort(), [
    'met', 'yr', 'dmi', 'icon', 'met-model', 'dmi-model', 'knmi', 'ukmo'
  ].sort());
  const climate = fixture.saved.find((entry) => entry.observations?.length === 3);
  assert.equal(climate.city, 'aarhus');
  assert.deepEqual(climate.observations.map(({ source }) => source), [
    'dmi-climate-0751-mean-temp', 'dmi-climate-0751-acc-precip', 'dmi-climate-0751-mean-wind-speed'
  ]);
  assert.deepEqual(fixture.errors, []);
  await collector.runOnce();
  assert.equal(fixture.calls.length, 15);
  assert.equal(fixture.getPruned(), 2);
});

test('records partial climate data, logs failures and continues collecting other cities', async () => {
  const fixture = fixtures();
  fixture.options.places.push({ id: 'silkeborg' });
  fixture.clients.getDmiClimate = async () => ({
    mean_temp: { error: 'temperature unavailable' },
    acc_precip: { data: { municipalityId: '0740', points: [{ value: 0 }] } },
    mean_wind_speed: { error: 'wind unavailable' }
  });
  fixture.clients.getYrSite = async () => ({ forecast: { error: 'yr unavailable' } });
  fixture.options.prune = async () => { throw new Error('disk full'); };
  const collector = createWeatherCollector(fixture.options);
  await collector.runOnce();
  assert.equal(fixture.saved.filter((entry) => entry.observations?.[0]?.source === 'dmi-climate-0740-acc-precip').length, 2);
  assert.ok(fixture.saved.some((entry) => entry.city === 'silkeborg' && entry.forecasts?.[0].source === 'ukmo'));
  assert.ok(fixture.errors.some(([message]) => message.includes('gammel vejrhistorik')));
  assert.ok(fixture.errors.some(([message]) => message.includes('yr unavailable')));
  assert.ok(fixture.errors.some(([message]) => message.includes('temperature unavailable')));
});

test('does not overlap cycles and stops between upstream jobs', async () => {
  const fixture = fixtures();
  let resume;
  let waiting;
  const started = new Promise((resolve) => { waiting = resolve; });
  fixture.options.spacing = 1;
  fixture.options.wait = () => new Promise((resolve) => { resume = resolve; waiting(); });
  const collector = createWeatherCollector(fixture.options);
  const first = collector.runOnce();
  await started;
  assert.equal(await collector.runOnce(), false);
  collector.stop();
  resume();
  assert.equal(await first, true);
  assert.deepEqual(fixture.calls, []);
});

test('randomizes job order and spacing to spread requests', async () => {
  const first = fixtures();
  const second = fixtures();
  const firstWaits = [];
  const secondWaits = [];
  first.options.random = () => 0;
  second.options.random = () => 0.999;
  first.options.spacing = second.options.spacing = 1_000;
  first.options.wait = async (ms) => { firstWaits.push(ms); };
  second.options.wait = async (ms) => { secondWaits.push(ms); };
  await createWeatherCollector(first.options).runOnce();
  await createWeatherCollector(second.options).runOnce();
  assert.notDeepEqual(first.calls.map(([name]) => name), second.calls.map(([name]) => name));
  assert.equal(firstWaits.length, 15);
  assert.ok(firstWaits.every((ms) => ms === 1_000));
  assert.ok(secondWaits.every((ms) => ms > 2_900 && ms < 3_000));
});

test('stores all city forecasts and municipality observations in SQLite', async (t) => {
  const dir = await mkdtemp(path.resolve('.env.collector-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const history = createForecastHistory({ directory: dir, now: () => Date.parse('2026-12-19T13:30:00Z') });
  const fixture = fixtures();
  fixture.options.places.push({ id: 'silkeborg' });
  fixture.options.save = (value) => recordHistory(value, history);
  fixture.options.prune = () => history.cleanup();
  const collector = createWeatherCollector(fixture.options);
  await collector.runOnce();
  assert.deepEqual(fixture.errors, []);
  const db = new DatabaseSync(path.join(dir, 'history.sqlite'), { readOnly: true });
  try {
    const records = db.prepare('SELECT kind, city, source, record FROM snapshots').all();
    assert.equal(records.length, 23);
    for (const id of ['aarhus', 'silkeborg']) {
      assert.equal(records.filter((row) => row.kind === 'forecast' && row.city === id).length, 8);
      assert.equal(records.filter((row) => row.city === id && row.source.startsWith('dmi-climate-')).length, 3);
    }
    assert.equal(records.filter((row) => row.source === 'dmi-odum-06072').length, 1);
  } finally {
    db.close();
  }
});

test('starts collection without a page request and can be stopped', async () => {
  const fixture = fixtures();
  let started;
  const startedPromise = new Promise((resolve) => { started = resolve; });
  fixture.options.places = [];
  fixture.options.prune = async () => { started(); };
  const collector = createWeatherCollector(fixture.options);
  const timeout = setTimeout(() => started(new Error('Collector started too late')), 2_000);
  collector.start();
  collector.start();
  const result = await startedPromise;
  clearTimeout(timeout);
  collector.stop();
  assert.equal(result, undefined);
});

test('schedules rounds at least 15 minutes apart with random additional delay', async (t) => {
  const fixture = fixtures();
  fixture.options.places = [];
  let time = 0;
  let random = 0;
  fixture.options.now = () => time;
  fixture.options.random = () => random;
  const timers = [];
  t.mock.method(globalThis, 'setTimeout', (callback, delay) => {
    const timer = { callback, delay, unref() {} };
    timers.push(timer);
    return timer;
  });
  t.mock.method(globalThis, 'clearTimeout', () => {});

  const collector = createWeatherCollector(fixture.options);
  collector.start();
  assert.equal(timers[0].delay, 0);
  await timers[0].callback();
  assert.equal(timers[1].delay, 15 * 60_000);
  time += timers[1].delay;
  random = 0.999;
  await timers[1].callback();
  assert.ok(timers[2].delay >= 15 * 60_000);
  assert.ok(timers[2].delay < 17 * 60_000);
  collector.stop();
});

test('persists the minimum collection interval across restarts', async (t) => {
  const dir = await mkdtemp(path.resolve('.env.collector-cache-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const fixture = fixtures();
  let time = Date.parse('2026-12-19T13:00:00Z');
  const create = () => createWeatherCollector({
    ...fixture.options,
    cache: createDmiSiteCache({ directory: dir, now: () => time })
  });
  await create().runOnce();
  assert.equal(fixture.calls.length, 15);
  time += 15 * 60_000 - 1;
  await create().runOnce();
  assert.equal(fixture.calls.length, 15);
  time++;
  await create().runOnce();
  assert.equal(fixture.calls.length, 30);
});
