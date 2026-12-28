import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createAdditionalWeatherFeeds } from '../src/lib/server/additional-weather-feeds.js';
import { createDmiSiteCache } from '../src/lib/server/dmi-site-cache.js';
import { createArchivedWeatherFetch } from '../src/lib/server/raw-weather-fetch.js';

async function fixture(t, fetchImpl) {
  const dir = await mkdtemp(path.resolve('.env.additional-feeds-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const waits = [];
  let time = Date.parse('2026-12-20T00:00:00Z');
  const cache = (provider) => createDmiSiteCache({ directory: path.join(dir, provider), now: () => time });
  const client = () => createAdditionalWeatherFeeds({
    fetchImpl, dmiCache: cache('dmi'), yrCache: cache('yr'),
    random: () => 0.25, wait: async (ms) => waits.push(ms)
  });
  return { dir, client, waits, advance: (ms) => { time += ms; } };
}

test('shutdown completes the active feed and does not request the next one', async (t) => {
  let stopping = false;
  let requests = 0;
  const { client } = await fixture(t, async () => {
    requests++;
    stopping = true;
    return Response.json({});
  });
  await assert.rejects(client().collectAdditionalCityFeeds('aarhus', { shouldStop: () => stopping }), /interrupted by shutdown/);
  assert.equal(requests, 1);
});

test('city collection spaces misses, archives full JSON once and caches only success markers', async (t) => {
  const calls = [];
  const saved = [];
  const payload = [{ unknown: { nested: [false, null, 3] } }];
  const { client, waits, dir } = await fixture(t, createArchivedWeatherFetch({
    fetchImpl: async (url) => {
      calls.push(url);
      return Response.json(payload);
    },
    archive: { save: (record) => saved.push(record) }
  }));
  const { collectAdditionalCityFeeds } = client();
  for (const id of ['__proto__', '2624652', ['aarhus']]) {
    await assert.rejects(collectAdditionalCityFeeds(id), /Unknown city/);
  }
  await collectAdditionalCityFeeds('aarhus');
  await client().collectAdditionalCityFeeds('aarhus');
  const location = 'https://www.yr.no/api/v0/locations/2-2624652';
  assert.deepEqual(calls, [
    'https://www.dmi.dk/dmidk_byvejrWS/rest/texts.json/2624652',
    `${location}/forecast/currenthour`, `${location}/observations`, `${location}/subseasonalforecast`,
    `${location}/celestialeventssingleday?language=nb`, `${location}/warnings/extreme?language=nb`,
    `${location}/cameras?language=nb`
  ]);
  assert.deepEqual(waits, Array(6).fill(1_500));
  assert.equal(saved.length, 7);
  for (const record of saved) {
    assert.equal(record.city, 'aarhus');
    assert.deepEqual(record.payload, payload);
  }
  for (const [provider, key] of [['dmi', 'texts'], ['yr', 'cameras']]) {
    const db = new DatabaseSync(path.join(dir, provider, 'cache.sqlite'));
    try {
      const row = db.prepare('SELECT record_json FROM cache_entries WHERE cache_key = ?')
        .get(`additional-${provider}-${key}-2624652`);
      assert.equal(JSON.parse(row.record_json).result.data, true);
    } finally { db.close(); }
  }
  await collectAdditionalCityFeeds('silkeborg');
  assert.equal(calls.length, 14);
  assert.ok(calls.slice(7).every((url) => url.includes('2614030')));
});

test('city collection requests only feeds supported by the location', async (t) => {
  const calls = [];
  const { client } = await fixture(t, async (url) => {
    calls.push(url);
    return Response.json({});
  });
  const feeds = client();
  await feeds.collectAdditionalCityFeeds('aarhus', { dmi: false });
  assert.equal(calls.length, 6);
  assert.ok(calls.every((url) => url.startsWith('https://www.yr.no/')));
  await feeds.collectAdditionalCityFeeds('aarhus', { yr: false });
  assert.equal(calls.length, 7);
  assert.equal(calls[6], 'https://www.dmi.dk/dmidk_byvejrWS/rest/texts.json/2624652');
});

test('Hurghada city and global feed selection requests Yr without DMI', async (t) => {
  const calls = [];
  const { client } = await fixture(t, async (url) => {
    calls.push(url);
    return Response.json({});
  });
  const feeds = client();
  await feeds.collectAdditionalCityFeeds('hurghada', { dmi: false, yr: true });
  await feeds.collectAdditionalGlobalFeeds({ dmi: false, yr: true });
  assert.equal(calls.length, 8);
  assert.ok(calls.every((url) => url.startsWith('https://www.yr.no/')));
  assert.ok(calls.slice(0, 6).every((url) => url.includes('/locations/2-361291/')));
  assert.deepEqual(calls.slice(6), [
    'https://www.yr.no/api/v0/articles?language=nb',
    'https://www.yr.no/api/v0/serviceannouncements/web?language=nb'
  ]);
});

test('global collection aggregates failures and respects persistent retry floors and Yr headers', async (t) => {
  const calls = [];
  const dmi = 'https://www.dmi.dk/dmidk_byvejrWS/rest';
  const yr = 'https://www.yr.no/api/v0';
  const dmiUrls = [
    `${dmi}/vandstand/active`, `${dmi}/json/Danmark/DK/WarningOverview`,
    `${dmi}/json/Danmark/DK/land`, `${dmi}/json/nuv_clear_cloud`, `${dmi}/json/uv10min`,
    `${dmi}/json/recent_uv`,
    'https://www.dmi.dk/NinJo2DmiDk/ninjo2dmidk?cmd=llj&lon=9.56&lat=56.20&hrs=24',
    'https://www.dmi.dk/NinJo2DmiDk/ninjo2dmidk?cmd=odj&stations=20676&datatype=obs',
    'https://www.dmi.dk/NinJo2DmiDk/ninjo2dmidk?cmd=odj&stations=20676&datatype=fcst',
    ...['2988507', '6940424', '2618425', '3421319', '2611396', '2615876', '2623999']
      .map((id) => `${dmi}/texts/varsler/geonameid/${id}`),
    `${dmi}/texts.json/2623999`
  ];
  const urls = [...dmiUrls, `${yr}/articles?language=nb`, `${yr}/serviceannouncements/web?language=nb`];
  const { client, advance } = await fixture(t, async (url) => {
    calls.push(url);
    if (url === urls[0] && calls.filter((item) => item === url).length === 1) throw new Error('offline');
    if (url === urls[1] && calls.filter((item) => item === url).length === 1) return new Response('not JSON');
    if (url === urls[dmiUrls.length] && calls.filter((item) => item === url).length === 1) return new Response(null, {
      status: 503, headers: { 'cache-control': 'public, MAX-AGE="900"' }
    });
    if (url.startsWith(dmi)) return Response.json({});
    return Response.json({}, { headers: {
      date: 'Sat, 19 Dec 2026 23:50:00 GMT', expires: 'Sun, 20 Dec 2026 00:10:00 GMT'
    } });
  });
  const run = () => client().collectAdditionalGlobalFeeds();
  const check = (error) => {
    assert.ok(error instanceof AggregateError);
    assert.equal(error.errors.length, 3);
    assert.match(error.message, /dmi-sea-level-active: offline; dmi-warning-overview: Invalid JSON; yr-articles: HTTP 503/);
    return true;
  };
  await assert.rejects(run(), check);
  advance(599_999);
  await assert.rejects(run(), check);
  assert.deepEqual(calls, urls);
  advance(1);
  await assert.rejects(run(), /yr-articles: HTTP 503/);
  assert.deepEqual(calls.slice(urls.length), dmiUrls);
  advance(300_000);
  await run();
  assert.deepEqual(calls.slice(urls.length + dmiUrls.length), [urls[dmiUrls.length]]);
  advance(300_000);
  await run();
  assert.deepEqual(calls.slice(urls.length + dmiUrls.length + 1), [...dmiUrls, urls.at(-1)]);
});
