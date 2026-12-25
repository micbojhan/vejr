import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { rawWeatherHistory } from '../src/lib/server/raw-weather-history.js';

test('klimaruten gemmer kommuneværdier og genbruger cache uden at bruge projektets historik', async (t) => {
  const saveRaw = t.mock.method(rawWeatherHistory, 'save', async () => {});
  const dir = await mkdtemp(path.resolve('.env.climate-api-test-'));
  const cwd = process.cwd();
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  t.after(async () => {
    process.chdir(cwd);
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
    await rm(dir, { recursive: true, force: true });
  });
  process.chdir(dir);
  Date.now = () => Date.parse('2026-12-20T12:00:00Z');
  let requests = 0;
  globalThis.fetch = async (input) => {
    requests++;
    const url = new URL(input);
    return Response.json({
      type: 'FeatureCollection', numberReturned: 1,
      features: [{ type: 'Feature', properties: {
        municipalityId: '0751', parameterId: url.searchParams.get('parameterId'),
        timeResolution: 'hour', from: '2026-12-20T09:00:00Z', to: '2026-12-20T10:00:00Z',
        value: 0, qcStatus: 'none', created: '2026-12-20T10:30:00Z', calculatedAt: '2026-12-20T10:29:30.311000'
      } }]
    });
  };
  const { GET } = await import('../src/routes/api/dmi-climate/+server.js');
  const event = (query) => ({ url: new URL(`http://localhost/${query}`) });
  assert.equal((await GET(event('?city=unknown'))).status, 400);
  for (const query of ['?city=aarhus&resource=unknown', '?city=aarhus&resource=mean_temp&resource=acc_precip']) {
    assert.equal((await GET(event(query))).status, 400);
  }
  assert.equal(requests, 0);

  for (const [index, resource] of ['mean_temp', 'acc_precip', 'mean_wind_speed'].entries()) {
    const selected = await (await GET(event(`?city=aarhus&resource=${resource}`))).json();
    assert.deepEqual(Object.keys(selected).sort(), [resource, 'municipality'].sort());
    assert.equal(selected[resource].data.parameterId, resource);
    assert.equal(requests, index + 1);
  }
  const responses = await Promise.all([GET(event('?city=aarhus')), GET(event('?city=aarhus'))]);
  const result = await responses[0].json();
  assert.deepEqual(result.municipality, { id: '0751', name: 'Aarhus' });
  assert.equal(result.mean_temp.data.points[0].value, 0);
  assert.equal(result.acc_precip.data.points[0].calculatedAt, '2026-12-20T10:29:30.311000');
  assert.equal(requests, 3);
  assert.equal(saveRaw.mock.callCount(), 3);
  const db = new DatabaseSync(path.join(dir, '.env.forecast-history', 'history.sqlite'));
  const records = db.prepare('SELECT record FROM snapshots').all().map(({ record }) => JSON.parse(record));
  db.close();
  assert.equal(records.length, 3);
  assert.deepEqual(records.map((record) => record.source).sort(),
    ['dmi-climate-0751-acc-precip', 'dmi-climate-0751-mean-temp', 'dmi-climate-0751-mean-wind-speed']);
  assert.ok(records.every((record) => record.city === 'aarhus'));
  assert.ok(records.every((record) => record.observations.municipalityId === '0751'));
  assert.ok(records.every((record) => record.sourceRetrievedAt === '2026-12-20T12:00:00.000Z'));
});

test('afviser Hurghada uden at hente DMI-klimadata', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('Uventet netværkskald');
  });
  const latest = t.mock.method(rawWeatherHistory, 'latest', async () => {
    throw new Error('Uventet arkivopslag');
  });
  const { GET } = await import('../src/routes/api/dmi-climate/+server.js');
  const response = await GET({ url: new URL('http://localhost/api/dmi-climate?city=hurghada') });
  assert.equal(response.status, 400);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), { error: 'DMI-data er ikke tilgængelige for denne by.' });
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(latest.mock.callCount(), 0);
});
