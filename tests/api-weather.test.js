import assert from 'node:assert/strict';
import test from 'node:test';
import { GET } from '../src/routes/api/weather/+server.js';
import { rawWeatherHistory } from '../src/lib/server/raw-weather-history.js';

test('cacher i fem minutter, deler samtidige kald og forsøger igen efter fejl', async (t) => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const originalError = console.error;
  const originalArchiveSave = rawWeatherHistory.save;
  t.after(() => {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
    console.error = originalError;
    rawWeatherHistory.save = originalArchiveSave;
  });

  let now = 1_000_000;
  let calls = 0;
  let failing = false;
  let errorsLogged = 0;
  Date.now = () => now;
  console.error = () => { errorsLogged++; };
  rawWeatherHistory.save = async () => {};
  globalThis.fetch = async (url) => {
    calls++;
    if (failing) return new Response('', { status: 503 });
    const data = url.host === 'api.met.no'
      ? { properties: { timeseries: [] } }
      : { features: [{ properties: { value: 5 } }] };
    return new Response(JSON.stringify(data));
  };

  const [first, concurrent] = await Promise.all([GET(), GET()]);
  assert.equal(first.status, 200);
  assert.equal(concurrent.status, 200);
  assert.equal(first.headers.get('Cache-Control'), 'no-store');
  assert.equal(calls, 9);

  now += 299_999;
  assert.equal((await GET()).status, 200);
  assert.equal(calls, 9);

  now++;
  failing = true;
  assert.equal((await GET()).status, 502);
  assert.equal(calls, 17);
  assert.equal(errorsLogged, 1);

  failing = false;
  assert.equal((await GET()).status, 200);
  assert.equal(calls, 25);
});
