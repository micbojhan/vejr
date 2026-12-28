import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { PNG } from 'pngjs';
import { createRainviewerClient } from '../src/lib/server/rainviewer.js';
import { createRainviewerTileClient } from '../src/lib/server/rainviewer-tiles.js';
import { createNordicRadarClient } from '../src/lib/server/nordic-radar.js';
import { createArchivedWeatherFetch } from '../src/lib/server/raw-weather-fetch.js';
import { createRawWeatherHistory } from '../src/lib/server/raw-weather-history.js';

const now = Date.parse('2026-12-19T15:00:00Z');
const frames = Array.from({ length: 5 }, (_, i) => ({
  time: now / 1000 - (4 - i) * 600,
  path: `/v2/radar/frame${i}`
}));
const response = (data) => new Response(JSON.stringify(data));

async function createCacheDirectory(t) {
  const directory = await mkdtemp(path.resolve('.env.met-radar-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test('henter og deler RainViewer-tidslinjen og bevarer seneste tidspunkt', async () => {
  let calls = 0;
  const fetchTimeline = createRainviewerClient(async () => {
    calls++;
    return response({ host: 'https://tilecache.rainviewer.com', radar: { past: frames } });
  }, () => now);
  const [first, second] = await Promise.all([fetchTimeline(), fetchTimeline()]);
  assert.deepEqual(first, second);
  assert.deepEqual(first.frames, [frames[0], frames[2], frames[4]]);
  assert.equal(first.retrievedAt, new Date(now).toISOString());
  await fetchTimeline();
  assert.equal(calls, 1);
});

test('afviser gamle, fejlformede eller usikre radartidslinjer', async () => {
  const badHost = createRainviewerClient(async () => response({ host: 'https://other.example', radar: { past: frames } }), () => now);
  await assert.rejects(badHost(), /ugyldig/);
  const badPath = createRainviewerClient(async () => response({
    host: 'https://tilecache.rainviewer.com', radar: { past: [...frames, { time: now / 1000, path: '/v2/radar/../wrong' }] }
  }), () => now);
  await assert.rejects(badPath(), /ugyldigt/);
  const stale = createRainviewerClient(async () => response({
    host: 'https://tilecache.rainviewer.com', radar: { past: frames.slice(0, 2) }
  }), () => now + 60_000);
  await assert.rejects(stale(), /for gammel/);
});

test('genbruger RainViewer-tidslinjen fra SQLite efter genstart indtil den udløber', async (t) => {
  const directory = await createCacheDirectory(t);
  let time = now;
  let calls = 0;
  const archive = createRawWeatherHistory({ directory, now: () => time });
  const fetcher = createArchivedWeatherFetch({
    archive,
    now: () => time,
    archiveOnly: () => false,
    fetchImpl: async () => {
      calls++;
      return response({ host: 'https://tilecache.rainviewer.com', radar: { past: frames } });
    }
  });
  const first = createRainviewerClient(fetcher, () => time, { archive });
  const original = await first();
  const restarted = createRainviewerClient(fetcher, () => time, { archive });
  time += 299_999;
  const cached = await restarted();
  assert.deepEqual(cached.frames, [frames[0], frames[2], frames[4]]);
  assert.equal(cached.retrievedAt, original.retrievedAt);
  assert.equal(calls, 1);
  time++;
  await restarted();
  assert.equal(calls, 2);
});

test('cacher efterspurgte RainViewer-fliser i SQLite og respekterer udløbstiden', async (t) => {
  const directory = await createCacheDirectory(t);
  const png = PNG.sync.write(new PNG({ width: 512, height: 512 }));
  let time = now;
  let calls = 0;
  const options = {
    directory,
    now: () => time,
    getTimeline: async () => ({ frames }),
    fetchImpl: async (url) => {
      calls++;
      assert.equal(url, 'https://tilecache.rainviewer.com/v2/radar/frame4/512/5/16/9/2/1_0.png');
      return new Response(png, { headers: { 'Content-Type': 'image/png', 'Cache-Control': 'max-age=120' } });
    }
  };
  const first = createRainviewerTileClient(options);
  const [tile, sameTile] = await Promise.all([first('radar/frame4/5/16/9'), first('radar/frame4/5/16/9')]);
  assert.deepEqual(tile.image, png);
  assert.deepEqual(sameTile.image, png);
  assert.equal(calls, 1);
  const db = new DatabaseSync(path.join(directory, 'tiles.sqlite'), { readOnly: true });
  try {
    assert.equal(db.prepare('SELECT count(*) AS count FROM rainviewer_tiles').get().count, 1);
  } finally {
    db.close();
  }
  const restarted = createRainviewerTileClient(options);
  time += 119_999;
  assert.deepEqual((await restarted('radar/frame4/5/16/9')).image, png);
  assert.equal(calls, 1);
  time++;
  await restarted('radar/frame4/5/16/9');
  assert.equal(calls, 2);
});

test('gemmer ikke RainViewer-fliser med no-store og afviser ugyldige forespørgsler', async (t) => {
  const directory = await createCacheDirectory(t);
  const png = PNG.sync.write(new PNG({ width: 512, height: 512 }));
  let calls = 0;
  const client = createRainviewerTileClient({
    directory,
    now: () => now,
    getTimeline: async () => ({ frames }),
    fetchImpl: async () => {
      calls++;
      return new Response(png, { headers: { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' } });
    }
  });
  assert.throws(() => client('coverage/0/8/1/1'), /Ugyldig/);
  assert.throws(() => client('coverage/0/5/32/1'), /Ugyldig/);
  await assert.rejects(client('radar/unknown/5/16/9'), /ikke tilgængeligt/);
  assert.equal(calls, 0);
  await client('coverage/0/5/16/9');
  await client('coverage/0/5/16/9');
  assert.equal(calls, 2);
});

test('begrænser dækningsflisens oplyste cachetid til 24 timer', async (t) => {
  const directory = await createCacheDirectory(t);
  const png = PNG.sync.write(new PNG({ width: 512, height: 512 }));
  const client = createRainviewerTileClient({
    directory,
    now: () => now,
    fetchImpl: async () => new Response(png, {
      headers: { 'Content-Type': 'image/png', 'Cache-Control': 'max-age=172800' }
    })
  });
  const tile = await client('coverage/0/5/16/9');
  assert.equal(tile.expiresAt, now + 24 * 60 * 60 * 1000);
});

test('afviser ugyldige RainViewer-billeder uden at cache dem', async (t) => {
  const directory = await createCacheDirectory(t);
  const png = PNG.sync.write(new PNG({ width: 512, height: 512 }));
  let calls = 0;
  const client = createRainviewerTileClient({
    directory,
    now: () => now,
    fetchImpl: async () => {
      calls++;
      const body = calls === 1 ? Buffer.from('not a PNG') : png;
      return new Response(body, { headers: { 'Content-Type': 'image/png' } });
    }
  });
  await assert.rejects(client('coverage/0/5/16/9'), /ugyldig PNG/);
  assert.deepEqual((await client('coverage/0/5/16/9')).image, png);
  assert.equal(calls, 2);
});

test('beholder RainViewer-fliser i 24 timer og rydder op uden nye forespørgsler', async (t) => {
  const directory = await createCacheDirectory(t);
  const png = PNG.sync.write(new PNG({ width: 512, height: 512 }));
  let time = now;
  const client = createRainviewerTileClient({
    directory,
    now: () => time,
    fetchImpl: async () => new Response(png, { headers: { 'Content-Type': 'image/png' } })
  });
  await client('coverage/0/5/16/9');
  const db = new DatabaseSync(path.join(directory, 'tiles.sqlite'));
  try {
    db.exec('BEGIN');
    const insert = db.prepare('INSERT INTO rainviewer_tiles VALUES (?, ?, ?, ?)');
    for (let i = 0; i < 400; i++) insert.run(`old-${i}`, now, now + 60_000, png);
    db.exec('COMMIT');
  } finally {
    db.close();
  }
  await client('coverage/0/5/16/10');
  const check = new DatabaseSync(path.join(directory, 'tiles.sqlite'), { readOnly: true });
  try {
    assert.equal(check.prepare('SELECT count(*) AS count FROM rainviewer_tiles').get().count, 402);
  } finally {
    check.close();
  }
  time += 24 * 60 * 60 * 1000 - 1;
  assert.equal(Number(await client.cleanup()), 0);
  time++;
  assert.equal(Number(await client.cleanup()), 402);
});

test('MET radar cleanup preserves the upstream expiry before allowing another request', async (t) => {
  const directory = await createCacheDirectory(t);
  let time = now;
  let calls = 0;
  const image = Buffer.from('GIF89a-test');
  const fetchRadar = createNordicRadarClient(async (_url, options) => {
    calls++;
    assert.equal(options.headers['If-Modified-Since'], undefined);
    return new Response(image, { headers: {
      'Content-Type': 'image/gif',
      'Expires': new Date(now + 2 * 24 * 60 * 60 * 1000).toUTCString()
    } });
  }, () => time, { directory });
  await fetchRadar();
  time += 24 * 60 * 60 * 1000 - 1;
  assert.equal(await fetchRadar.cleanup(), false);
  time++;
  assert.equal(await fetchRadar.cleanup(), true);
  await assert.rejects(fetchRadar(), /cooldown/);
  assert.equal(calls, 1);
  time = now + 2 * 24 * 60 * 60 * 1000;
  assert.deepEqual((await fetchRadar()).image, image);
  assert.equal(calls, 2);
});

test('MET radar cleanup preserves a failed request cooldown while removing its old image', async (t) => {
  const directory = await createCacheDirectory(t);
  let time = now;
  let calls = 0;
  const fetchRadar = createNordicRadarClient(async () => {
    calls++;
    if (calls === 1) return new Response(Buffer.from('GIF89a-test'), {
      headers: { 'Content-Type': 'image/gif', 'Last-Modified': 'Sat, 19 Dec 2026 14:55:00 GMT' }
    });
    return new Response('', { status: 429, headers: { 'Retry-After': '172800' } });
  }, () => time, { directory });
  await fetchRadar();
  time += 5 * 60 * 1000;
  await assert.rejects(fetchRadar(), /HTTP 429/);
  const retryAt = time + 2 * 24 * 60 * 60 * 1000;
  time = now + 24 * 60 * 60 * 1000;
  assert.equal(await fetchRadar.cleanup(), true);
  const db = new DatabaseSync(path.join(directory, 'met-cache.sqlite'), { readOnly: true });
  try {
    const record = JSON.parse(db.prepare('SELECT record FROM met_cache').get().record);
    assert.equal(record.retryAt, retryAt);
    assert.equal(record.previous, undefined);
  } finally { db.close(); }
  await assert.rejects(fetchRadar(), /cooldown/);
  assert.equal(calls, 2);
});

test('cacher og genvaliderer MET Norways GIF efter udløb', async (t) => {
  let time = now;
  let calls = 0;
  const directory = await createCacheDirectory(t);
  const image = Buffer.from('GIF89a-test');
  const fetchRadar = createNordicRadarClient(async (url, options) => {
    calls++;
    assert.match(url, /area=nordic/);
    if (calls === 1) return new Response(image, {
      headers: { 'Content-Type': 'image/gif', 'Last-Modified': 'Sat, 19 Dec 2026 14:55:00 GMT' }
    });
    assert.equal(options.headers['If-Modified-Since'], 'Sat, 19 Dec 2026 14:55:00 GMT');
    return new Response(null, { status: 304 });
  }, () => time, { directory });
  const [first, second] = await Promise.all([fetchRadar(), fetchRadar()]);
  assert.deepEqual(first.image, image);
  assert.deepEqual(first, second);
  assert.equal(first.retrievedAt, new Date(now).toISOString());
  await fetchRadar();
  assert.equal(calls, 1);
  time += 5 * 60 * 1000;
  const revalidated = await fetchRadar();
  assert.deepEqual(revalidated.image, image);
  assert.equal(revalidated.retrievedAt, first.retrievedAt);
  assert.equal(calls, 2);
});

test('afviser et MET-svar som ikke er et radarbillede', async (t) => {
  const directory = await createCacheDirectory(t);
  const fetchRadar = createNordicRadarClient(async () => new Response('error', {
    headers: { 'Content-Type': 'image/gif' }
  }), undefined, { directory });
  await assert.rejects(fetchRadar(), /ugyldigt/);
});
