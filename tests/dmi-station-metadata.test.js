import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { createDmiStationMetadataCollector } from '../src/lib/server/dmi-station-metadata.js';
import { createDmiSiteCache } from '../src/lib/server/dmi-site-cache.js';
import { createArchivedWeatherFetch } from '../src/lib/server/raw-weather-fetch.js';
import { createRawWeatherHistory } from '../src/lib/server/raw-weather-history.js';

const start = Date.parse('2026-12-19T12:34:56.000Z');
const feature = (id) => ({ type: 'Feature', properties: { id }, geometry: null });
const page = (features, extra = {}) => ({ type: 'FeatureCollection', features, ...extra });

test('shutdown stops queued station metadata requests after the current page', async () => {
  let stopping = false;
  let requests = 0;
  const collect = createDmiStationMetadataCollector({
    now: () => start, wait: async () => {},
    cache: async (_key, load) => {
      try { return { data: await load({ setMinimumDelay() {} }) }; }
      catch (error) { return { error: error.message }; }
    },
    fetchImpl: async () => {
      requests++;
      stopping = true;
      return Response.json(page([feature('x')]));
    }
  });
  await assert.rejects(collect(() => stopping), AggregateError);
  assert.equal(requests, 1);
});

test('collects and archives both paginated station datasets, caches and retains full pages', async (t) => {
  const directory = await mkdtemp(path.resolve('.env.station-metadata-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let time = start;
  const now = () => time;
  const archive = createRawWeatherHistory({ directory: path.join(directory, 'history'), now });
  const cache = createDmiSiteCache({ directory: path.join(directory, 'cache'), now });
  const requests = [];
  const wrapped = createArchivedWeatherFetch({
    archive, now,
    fetchImpl: async (input, options) => {
      const url = new URL(input);
      requests.push(url);
      assert.equal(options.redirect, 'error');
      assert.equal(url.searchParams.get('datetime'), new Date(time).toISOString());
      assert.equal(url.searchParams.get('status'), 'Active');
      const offset = Number(url.searchParams.get('offset'));
      if (url.pathname.includes('/metObs/')) {
        const next = new URL(url);
        next.searchParams.set('offset', '2');
        return Response.json(offset === 0
          ? page([feature('a'), feature('b')], { numberReturned: 2, numberMatched: 3, links: [{ rel: 'next', href: next.href }], extra: 'preserve' })
          : page([feature('c')], { numberReturned: 1, numberMatched: 3 }));
      }
      return Response.json(offset === 0 ? page([feature('sea')]) : page([]));
    }
  });
  const collect = createDmiStationMetadataCollector({ fetchImpl: wrapped, cache, now, wait: async () => {} });
  assert.deepEqual(await collect(), { metObs: { pages: 2, stations: 3 }, oceanObs: { pages: 2, stations: 1 } });
  assert.equal(requests.length, 4);
  const snapshots = await archive.list({ source: 'dmi-station-metadata' });
  assert.deepEqual(new Set(snapshots.map((row) => row.resource)),
    new Set(['met-station', 'met-station-offset-2', 'ocean-station', 'ocean-station-offset-1']));
  assert.equal(JSON.parse(snapshots.find((row) => row.resource === 'met-station').payloadJson).extra, 'preserve');
  await collect();
  assert.equal(requests.length, 4);
  time += 30 * 60_000;
  await collect();
  assert.equal(requests.length, 8);
  time = start + 30 * 24 * 60 * 60_000 + 1;
  assert.equal((await archive.cleanup()).deleted, 4);
});

test('rejects unsafe pagination and malformed or incomplete responses without following links', async () => {
  const invalid = [
    (url) => page([feature('x')], { links: [{ rel: 'next', href: `https://evil.example/?offset=1` }] }),
    (url) => page([feature('x')], { links: [{ rel: 'next', href: `${url}&offset=1` }] }),
    (url) => page([feature('x')], { links: [{ rel: 'next', href: url.replace('status=Active', 'status=Inactive').replace('offset=0', 'offset=1') }] }),
    () => page([], { numberMatched: 1 }),
    () => page([feature('x')], { numberReturned: 0 }),
    () => page([null]),
    () => page([], { links: [{ rel: 'next', href: '?offset=0' }] })
  ];
  for (const payload of invalid) {
    const calls = [];
    const collect = createDmiStationMetadataCollector({
      fetchImpl: async (url) => { calls.push(url); return Response.json(payload(url)); },
      cache: async (_key, load) => {
        try { return { data: await load({ setMinimumDelay() {} }) }; }
        catch (error) { return { error: error.message }; }
      },
      now: () => start, wait: async () => {}
    });
    await assert.rejects(collect(), AggregateError);
    assert.equal(calls.length, 2);
    assert.ok(calls.every((url) => new URL(url).hostname === 'opendataapi.dmi.dk'));
  }
});

test('fails closed at page limit and when total changes', async () => {
  for (const changing of [false, true]) {
    let calls = 0;
    const collect = createDmiStationMetadataCollector({
      fetchImpl: async (input) => {
        calls++;
        const offset = Number(new URL(input).searchParams.get('offset'));
        return Response.json(page([feature('x')], changing ? { numberMatched: offset === 0 ? 50 : 51 } : {}));
      },
      cache: async (_key, load) => {
        try { return { data: await load({ setMinimumDelay() {} }) }; }
        catch (error) { return { error: error.message }; }
      },
      now: () => start, wait: async () => {}
    });
    await assert.rejects(collect(), (error) => {
      assert.ok(error.errors.every((failure) => failure.message.includes(changing ? 'total' : 'page limit')));
      return true;
    });
    assert.equal(calls, changing ? 4 : 40);
  }
});
