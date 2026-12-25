import assert from 'node:assert/strict';
import test from 'node:test';
import { createRadarNowcastClient } from '../src/lib/server/radar-nowcast.js';
import { createRadarNowcastHandler } from '../src/lib/server/radar-nowcast-handler.js';
import * as route from '../src/routes/api/radar-nowcast/+server.js';

const now = Date.parse('2026-12-19T13:00:00Z');
const capturedAt = new Date(now).toISOString();
const observation = (time) => ({
  time, capturedAt, kind: 'observation', url: `/api/dmi-radar-frames/${time}`
});
const forecast = (time, referenceTime = now - 5 * 60_000) => ({
  time, referenceTime, capturedAt, kind: 'forecast',
  url: `/api/dmi-radar-frames/forecast-${referenceTime}-${time}`
});

test('route exports only GET and rejects unsupported cities', async () => {
  assert.deepEqual(Object.keys(route), ['GET']);
  const response = await route.GET({ url: new URL('http://localhost/api/radar-nowcast?city=hurghada') });
  assert.equal(response.status, 400);
});

test('returns only archived Aarhus frames in the recent and 90-minute forecast window', async () => {
  const frames = [
    observation(now - 90 * 60_000),
    observation(now - 90 * 60_000 - 1),
    observation(now + 1),
    forecast(now + 5 * 60_000),
    forecast(now + 90 * 60_000),
    forecast(now + 90 * 60_000 + 1),
    forecast(now + 10 * 60_000, now - 30 * 60_000 - 1),
    { ...forecast(now + 15 * 60_000), url: 'https://example.com/radar.png' }
  ];
  const client = createRadarNowcastClient({
    now: () => now,
    store: { listRecent: async () => frames }
  });
  const result = await client('aarhus');
  assert.equal(result.cityId, 'aarhus');
  assert.equal(result.generatedAt, new Date(now).toISOString());
  assert.equal(result.windowStart, now);
  assert.equal(result.windowEnd, now + 90 * 60_000);
  assert.equal(result.coverage, 'unknown');
  assert.deepEqual(result.frames, [
    frames[0], frames[3], frames[4]
  ]);
  await assert.rejects(client('silkeborg'), /kun tilgængelig for Aarhus/);
});

test('API limits the timeline to Aarhus and makes the support restriction explicit', async () => {
  let requestedCity;
  const handler = createRadarNowcastHandler(async (cityId) => {
    requestedCity = cityId;
    return { cityId, coverage: 'unknown', frames: [] };
  });
  const unsupported = await handler({ url: new URL('http://localhost/api/radar-nowcast?city=hurghada') });
  assert.equal(unsupported.status, 400);
  assert.match((await unsupported.json()).error, /kun tilgængelig for Aarhus/);
  assert.equal(unsupported.headers.get('cache-control'), 'no-store');
  assert.equal(requestedCity, undefined);

  const response = await handler({ url: new URL('http://localhost/api/radar-nowcast?city=aarhus') });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(requestedCity, 'aarhus');
  assert.deepEqual(await response.json(), { cityId: 'aarhus', coverage: 'unknown', frames: [] });
});
