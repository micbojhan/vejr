import assert from 'node:assert/strict';
import test from 'node:test';
import { PNG } from 'pngjs';
import { containsRain, createRainAlertClient } from '../src/lib/server/rain-alert.js';

const start = Date.parse('2026-12-19T14:45:00Z');
const reference = '2026-12-19T14:40:00Z';
const times = Array.from({ length: 7 }, (_, index) => new Date(start + index * 300_000).toISOString());
const capabilities = (values = times, ref = reference) => `
  <WMT_MS_Capabilities><Capability><Layer><Layer>
    <Name>nowcast_radar</Name>
    <Extent name="time">${values.join(',')}</Extent>
    <Extent name="reference_time" default="${ref}">${ref}</Extent>
  </Layer></Layer></Capability></WMT_MS_Capabilities>`;

function image(color) {
  const png = new PNG({ width: 512, height: 512 });
  png.data.fill(255);
  if (color) png.data.set(color, 0);
  return PNG.sync.write(png);
}

const dry = image([225, 237, 240, 255]);
const wet = image([22, 225, 206, 255]);

test('genkender DMI-nedbørsfarve uden at forveksle havfarven med nedbør', () => {
  assert.equal(containsRain(dry), false);
  assert.equal(containsRain(wet), true);
  assert.equal(containsRain(image([22, 225, 206, 0])), false);
  assert.throws(() => containsRain(Buffer.from('not a PNG')));
  const transparent = new PNG({ width: 512, height: 512 });
  assert.throws(() => containsRain(PNG.sync.write(transparent)), /manglende billeddækning/);
});

test('advarer ved det første fremtidige kort med regn og deler cache', async () => {
  let calls = 0;
  const client = createRainAlertClient(async (url) => {
    calls++;
    if (url.searchParams.get('REQUEST') === 'GetCapabilities') return new Response(capabilities());
    assert.equal(url.searchParams.get('LAYERS'), 'nowcast_radar');
    assert.equal(url.searchParams.get('REFERENCE_TIME'), reference);
    const data = Date.parse(url.searchParams.get('TIME')) === start + 600_000 ? wet : dry;
    return new Response(data, { headers: { 'content-type': 'image/png' } });
  }, () => start);

  const [result, concurrent] = await Promise.all([client(), client()]);
  assert.equal(result.firstRain, times[2]);
  assert.equal(result.checkedUntil, times[2]);
  assert.equal(result.incomplete, false);
  assert.deepEqual(result, concurrent);
  assert.equal(calls, 4);
  await client();
  assert.equal(calls, 4);
});

test('undersøger alle tilgængelige tidspunkter når der ikke registreres nedbør', async () => {
  const inspected = [];
  const client = createRainAlertClient(async (url) => {
    if (url.searchParams.get('REQUEST') === 'GetCapabilities') return new Response(capabilities());
    inspected.push(Date.parse(url.searchParams.get('TIME')));
    return new Response(dry, { headers: { 'content-type': 'image/png' } });
  }, () => start);
  const result = await client();
  assert.equal(result.firstRain, null);
  assert.equal(result.checkedUntil, times.at(-1));
  assert.equal(result.incomplete, false);
  assert.equal(inspected.length, times.length);
});

test('giver eksplicit besked når kun en del af fremskrivningen kan undersøges', async () => {
  const client = createRainAlertClient(async (url) => {
    if (url.searchParams.get('REQUEST') === 'GetCapabilities') return new Response(capabilities());
    if (Date.parse(url.searchParams.get('TIME')) === start + 600_000) {
      return new Response('unavailable', { status: 503 });
    }
    return new Response(dry, { headers: { 'content-type': 'image/png' } });
  }, () => start);
  const result = await client();
  assert.equal(result.firstRain, null);
  assert.equal(result.checkedUntil, times[1]);
  assert.equal(result.incomplete, true);
});

test('afviser gamle eller ufuldstændige prognoser', async () => {
  const stale = createRainAlertClient(async () => new Response(capabilities(times, '2026-12-19T14:00:00Z')), () => start);
  await assert.rejects(stale(), /for gammel/);
  const missing = createRainAlertClient(async () => new Response(capabilities(times.filter((_, i) => i !== 2))), () => start);
  await assert.rejects(missing(), /ufuldstændig/);
});
