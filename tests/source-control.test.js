import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';

const page = await readFile(new URL('../src/routes/+page.svelte', import.meta.url), 'utf8');
const effect = page.slice(page.indexOf('  $effect(() => {'), page.indexOf('\n</script>'));
const tick = () => new Promise((resolve) => setImmediate(resolve));
const response = (data, status = 200) => ({ ok: status < 400, status, json: async () => data });

function harness() {
  const calls = [];
  let handler = null;
  const ctx = {
    city: { id: 'aarhus', bbcId: '1' }, station: { id: '06072' },
    hasDmiSite: true, hasDmiCoverage: true, hasMetNordicCoverage: true,
    EXTENDED_GRAPH_HISTORY_HOURS: 48, LONG_GRAPH_HISTORY_HOURS: 168,
    setInterval: () => 1, clearInterval: () => {}, untrack: (fn) => fn(),
    $effect: (fn) => { ctx.effect = fn; },
    fetch: async (target) => {
      const url = new URL(target, 'http://localhost');
      calls.push(url);
      if (handler) {
        const handled = handler(url);
        if (handled) return handled;
      }
      if (url.pathname === '/api/weather') return response({
        observations: { temp_dry: { value: 5 } }, updatedAt: '2026-01-01T00:00:00Z',
        forecast: [], forecastExtended: [], forecastAll: [{ time: '2026-01-01T00:00:00Z' }],
        dailyForecast: [], forecastRetrievedAt: '2026-01-01T01:00:00Z'
      });
      if (url.pathname === '/api/european-forecasts') return response({
        knmi: { data: { points: [{ time: '2026-01-01T00:00:00Z' }], retrievedAt: '2026-01-01T01:00:00Z' } },
        ukmo: { data: { points: [], retrievedAt: '2026-01-01T02:00:00Z' } }
      });
      if (url.pathname === '/api/global-forecasts') return response({ gfs: { data: { points: [] } } });
      if (url.pathname === '/api/actual-graph-history') return response({ sources: [], errors: [] });
      return response({ points: [] });
    }
  };
  for (const name of ['weather', 'error', 'longForecast', 'longForecastError', 'ensembleForecast', 'ensembleError',
    'iconForecast', 'iconError', 'dmiSite', 'dmiError', 'yrSite', 'yrError', 'dmiModel', 'dmiModelError',
    'metModel', 'metModelError', 'europeanForecasts', 'europeanError', 'globalForecasts', 'globalError',
    'bbcForecast', 'bbcError', 'climate', 'climateError', 'historicalForecast', 'historicalError',
    'graphHistory', 'graphHistoryError', 'actualHistory', 'actualHistoryError', 'sourceResults', 'controls',
    'failedMaps', 'refreshModel', 'refreshResource', 'loadOlderHistory', 'ensembleLoading', 'iconLoading', 'dmiLoading', 'yrLoading',
    'dmiModelLoading', 'metModelLoading', 'europeanLoading', 'globalLoading', 'bbcLoading', 'climateLoading',
    'historicalLoading', 'graphHistoryLoading', 'actualHistoryLoading']) ctx[name] = null;
  new Function('ctx', `with (ctx) { ${effect} }`)(ctx);
  return { ctx, calls, setHandler: (fn) => { handler = fn; } };
}

test('independent weather refresh preserves other data, prevents duplicate requests and retains failures', async () => {
  const { ctx, calls, setHandler } = harness();
  const cleanup = ctx.effect();
  await tick(); await tick();
  let resolve;
  setHandler((url) => url.searchParams.get('part') === 'forecast'
    ? new Promise((done) => { resolve = done; }) : null);
  const first = ctx.controls.forecast.refresh();
  await ctx.controls.forecast.refresh();
  assert.equal(calls.filter((url) => url.searchParams.get('part') === 'forecast').length, 1);
  assert.equal(ctx.controls.weather.loading, true);
  resolve(response({ forecast: [], forecastExtended: [], forecastAll: [{ time: 'new' }], dailyForecast: [],
    forecastRetrievedAt: '2026-01-02T00:00:00Z' }));
  await first;
  assert.equal(ctx.weather.observations.temp_dry.value, 5);
  assert.equal(ctx.weather.forecastRetrievedAt, '2026-01-02T00:00:00Z');
  setHandler(() => response({ error: 'offline' }, 503));
  await ctx.controls.forecast.refresh();
  assert.equal(ctx.weather.forecastAll[0].time, 'new');
  assert.equal(ctx.controls.forecast.error, 'offline');
  setHandler((url) => url.searchParams.get('part') === 'observations'
    ? response({ observations: {}, updatedAt: '2026-01-03T00:00:00Z', observationError: 'offline' }) : null);
  await ctx.controls.observations.refresh();
  assert.equal(ctx.weather.observations.temp_dry.value, 5);
  assert.equal(ctx.weather.updatedAt, null);
  assert.equal(ctx.weather.forecastAll[0].time, 'new');
  cleanup();
});

test('single-model refresh retains failed data and ignores obsolete city responses', async () => {
  const { ctx, calls, setHandler } = harness();
  const cleanup = ctx.effect();
  await tick(); await tick();
  setHandler((url) => url.searchParams.get('source') === 'knmi'
    ? response({ knmi: { error: 'offline' } }) : null);
  await ctx.refreshModel('european', 'knmi');
  assert.equal(calls.at(-1).searchParams.get('source'), 'knmi');
  assert.equal(ctx.europeanForecasts.knmi.data.retrievedAt, '2026-01-01T01:00:00Z');
  assert.equal(ctx.europeanForecasts.ukmo.data.retrievedAt, '2026-01-01T02:00:00Z');
  assert.equal(ctx.sourceResults.european.knmi.error, 'offline');
  ctx.climate = { mean_temp: { data: { points: [{ value: 5 }] } } };
  setHandler((url) => url.pathname === '/api/dmi-climate' ? response({ error: 'offline' }) : null);
  await ctx.controls.climate.refresh();
  assert.equal(ctx.climate.mean_temp.data.points[0].value, 5);
  assert.equal(ctx.sourceResults.climate.error, 'offline');
  let resolve;
  setHandler((url) => url.searchParams.get('part') === 'forecast'
    ? new Promise((done) => { resolve = done; }) : null);
  const pending = ctx.controls.forecast.refresh();
  ctx.city = { id: 'silkeborg' };
  cleanup();
  ctx.effect();
  await tick(); await tick();
  resolve(response({ forecastAll: [{ time: 'old-city' }], dailyForecast: [] }));
  await pending;
  assert.notEqual(ctx.weather.forecastAll[0].time, 'old-city');
});

test('selective site and climate refreshes preserve siblings and failed sea-level data', async () => {
  const { ctx, calls, setHandler } = harness();
  const cleanup = ctx.effect();
  await tick(); await tick();
  ctx.yrSite = { forecast: { data: { points: [1] } }, warnings: { data: { warnings: [] }, retrievedAt: 'old' } };
  ctx.dmiSite = { forecast: { data: { points: [1] } }, location: { data: {} }, warnings: { data: {} },
    seaLevel: { data: { observations: { data: { values: [1] }, retrievedAt: 'old' },
      forecast: { data: { values: [2] }, retrievedAt: 'other' } } } };
  ctx.climate = { municipality: { id: '0751' }, mean_temp: { data: { points: [1] } },
    acc_precip: { data: { points: [2] } } };
  setHandler((url) => {
    const resource = url.searchParams.get('resource');
    if (resource === 'warnings') return response({ warnings: { error: 'offline' } });
    if (resource === 'sea-observations') return response({ seaLevel: { data: { observations: { error: 'offline' } } } });
    if (resource === 'mean_temp') return response({ municipality: { id: '0751' }, mean_temp: { data: { points: [3] } } });
    return null;
  });
  await ctx.refreshResource('yr', 'warnings');
  assert.equal(calls.at(-1).pathname, '/api/yr-site');
  assert.equal(calls.at(-1).searchParams.get('resource'), 'warnings');
  assert.deepEqual(ctx.yrSite.forecast.data.points, [1]);
  assert.equal(ctx.yrSite.warnings.retrievedAt, 'old');
  assert.equal(ctx.sourceResults.yr.warnings.error, 'offline');
  await ctx.refreshResource('dmi', 'sea-observations');
  assert.equal(calls.at(-1).searchParams.get('resource'), 'sea-observations');
  assert.deepEqual(ctx.dmiSite.seaLevel.data.observations.data.values, [1]);
  assert.deepEqual(ctx.dmiSite.seaLevel.data.forecast.data.values, [2]);
  assert.equal(ctx.sourceResults.dmi.seaLevel.data.observations.error, 'offline');
  ctx.sourceResults.dmi.seaLevel = { error: 'both unavailable' };
  setHandler((url) => url.searchParams.get('resource') === 'sea-forecast'
    ? response({ seaLevel: { data: { forecast: { data: { values: [4] } } } } }) : null);
  await ctx.refreshResource('dmi', 'sea-forecast');
  assert.equal(ctx.sourceResults.dmi.seaLevel.data.observations.error, 'both unavailable');
  assert.deepEqual(ctx.dmiSite.seaLevel.data.forecast.data.values, [4]);
  ctx.dmiSite = null;
  await ctx.refreshResource('dmi', 'sea-forecast');
  assert.equal(ctx.dmiSite.location.error, 'Ikke hentet');
  assert.equal(ctx.dmiSite.seaLevel.data.observations.error, 'Ikke hentet');
  setHandler((url) => url.searchParams.get('resource') === 'mean_temp'
    ? response({ municipality: { id: '0751' }, mean_temp: { data: { points: [3] } } }) : null);
  await ctx.refreshResource('climate', 'mean_temp');
  assert.equal(calls.at(-1).pathname, '/api/dmi-climate');
  assert.deepEqual(ctx.climate.mean_temp.data.points, [3]);
  assert.deepEqual(ctx.climate.acc_precip.data.points, [2]);
  setHandler(() => response({ error: 'offline' }, 503));
  await ctx.refreshResource('climate', 'mean_temp');
  assert.equal(ctx.controls['climate:mean_temp'].error, 'offline');
  assert.deepEqual(ctx.climate.mean_temp.data.points, [3]);
  cleanup();
});

test('selective resource requests ignore old-city responses and concurrent clicks', async () => {
  const { ctx, calls, setHandler } = harness();
  const cleanup = ctx.effect();
  await tick(); await tick();
  let resolve;
  setHandler((url) => url.searchParams.get('resource') === 'location'
    ? new Promise((done) => { resolve = done; }) : null);
  const pending = ctx.refreshResource('yr', 'location');
  await ctx.refreshResource('yr', 'location');
  assert.equal(calls.filter((url) => url.searchParams.get('resource') === 'location').length, 1);
  ctx.city = { id: 'silkeborg' };
  cleanup();
  const cleanupNext = ctx.effect();
  await tick(); await tick();
  resolve(response({ location: { data: { name: 'old-city' } } }));
  await pending;
  assert.notEqual(ctx.yrSite?.location?.data?.name, 'old-city');
  cleanupNext();
});

test('source control distinguishes unknown timestamps and retained failures', async () => {
  const source = await readFile(new URL('../src/lib/SourceControl.svelte', import.meta.url), 'utf8');
  compile(source, { generate: 'client' });
  let code = compile(source, { generate: 'server' }).js.code;
  code = code.replace(/from '(svelte(?:\/[^']+)?)'/g, (_, specifier) => `from '${import.meta.resolve(specifier)}'`);
  const { default: Component } = await import(`data:text/javascript,${encodeURIComponent(code)}`);
  const body = render(Component, { props: { label: 'Kilde', items: [
    { label: 'Ukendt', time: 'not-a-date' },
    { label: 'Arkiv', time: '2026-01-01T00:00:00Z', error: 'offline', retained: true }
  ] } }).body;
  assert.match(body, /Ukendt: [\s\S]*?hentetid ukendt/);
  assert.match(body, /datetime="2026-01-01T00:00:00Z"/);
  assert.match(body, /offline \(seneste gode data vises\)/);
});
