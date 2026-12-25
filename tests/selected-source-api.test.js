import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';

test('filtered Yr and DMI routes fetch only the selected resource; celestial rereads the archive', async (t) => {
  const cwd = process.cwd();
  const directory = await mkdtemp(path.resolve('.env.selected-source-test-'));
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  t.after(async () => {
    process.chdir(cwd);
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
    await rm(directory, { recursive: true, force: true });
  });
  process.chdir(directory);
  Date.now = () => Date.parse('2026-12-20T12:00:00Z');
  const { rawWeatherHistory } = await import('../src/lib/server/raw-weather-history.js');
  const { runWithLiveWeather } = await import('../src/lib/server/raw-weather-fetch.js');
  t.mock.method(rawWeatherHistory, 'save', async () => {});
  const archiveCalls = [];
  t.mock.method(rawWeatherHistory, 'latest', async ({ resource }) => {
    archiveCalls.push(resource);
    return resource === 'celestial' ? {
      fetchedAt: '2026-12-19T12:00:00Z',
      payloadJson: JSON.stringify({ days: [{ date: '2026-12-20T00:00:00+01:00',
        sun: { events: [{ type: 'sunrise', time: '2026-12-20T08:00:00+01:00' }] }, moon: { events: [] } }] })
    } : null;
  });
  const requests = [];
  globalThis.fetch = async (target) => {
    const url = new URL(target);
    requests.push(url);
    if (url.searchParams.has('datatype')) {
      const type = url.searchParams.get('datatype');
      return Response.json([{ stationId: '22331', dataType: type === 'obs' ? 'observationdata' : 'model data for arima and dkss',
        generatedTime: '2026-12-20T10:00:00Z', values: [{ time: '2026-12-20T10:00:00Z', value: 10 }] }]);
    }
    return Response.json(url.hostname === 'www.yr.no'
      ? { status: { code: 'Ok' }, warnings: [] }
      : { warnings: [] });
  };
  const { GET: dmi } = await import('../src/routes/api/dmi-site/+server.js');
  const { GET: yr } = await import('../src/routes/api/yr-site/+server.js');
  const event = (resource) => ({ url: new URL(`http://localhost/?city=aarhus&resource=${resource}`) });
  const dmiResult = await runWithLiveWeather(() => dmi(event('warnings')));
  const yrResult = await runWithLiveWeather(() => yr(event('warnings')));
  assert.deepEqual(Object.keys(await dmiResult.json()), ['warnings']);
  assert.deepEqual(Object.keys(await yrResult.json()), ['warnings']);
  assert.equal(requests.length, 2);
  assert.ok(requests[0].pathname.includes('varsler'));
  assert.ok(requests[1].pathname.endsWith('/warnings'));
  for (const [resource, datatype, key] of [['sea-observations', 'obs', 'observations'], ['sea-forecast', 'fcst', 'forecast']]) {
    const before = requests.length;
    const result = await (await runWithLiveWeather(() => dmi(event(resource)))).json();
    assert.equal(requests.length, before + 1);
    assert.equal(requests.at(-1).searchParams.get('datatype'), datatype);
    assert.ok(result.seaLevel.data[key].data);
    assert.equal(result.seaLevel.data[key === 'forecast' ? 'observations' : 'forecast'], undefined);
  }
  const before = requests.length;
  const celestial = await (await yr(event('celestial'))).json();
  assert.equal(requests.length, before);
  assert.deepEqual(archiveCalls, ['celestial', 'celestial-single-day']);
  assert.equal(celestial.celestial.retrievedAt, undefined);
  assert.equal(celestial.celestial.data.days[0].sun.sunrise.retrievedAt, '2026-12-19T12:00:00Z');
});
