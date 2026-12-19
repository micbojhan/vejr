import assert from 'node:assert/strict';
import test from 'node:test';
import { PNG } from 'pngjs';
import { createDmiCapabilitiesClient } from '../src/lib/server/dmi-capabilities.js';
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

function createClient(fetchImpl, now) {
  const getCapabilities = createDmiCapabilitiesClient({
    fetchImpl, now, archive: { save: async () => {} },
    cache: async (_key, load) => {
      try { return { data: await load({ setMinimumDelay() {} }) }; }
      catch (error) { return { error: error.message }; }
    }
  });
  return createRainAlertClient(fetchImpl, now, { getCapabilities });
}

test('udvikling læser capabilities fra arkivet uden netværkskald og rapporterer manglende arkiv', async () => {
  let requests = 0;
  const snapshot = { payloadJson: JSON.stringify({ xml: capabilities() }), fetchedAt: reference };
  const options = {
    archiveOnly: () => true,
    fetchImpl: async () => { requests++; throw new Error('unexpected network call'); },
    archive: { latest: async () => snapshot }
  };
  const client = createDmiCapabilitiesClient(options);
  assert.deepEqual(await client(), { xml: capabilities(), fetchedAt: reference });
  assert.equal(requests, 0);
  const missing = createDmiCapabilitiesClient({ ...options, archive: { latest: async () => null } });
  await assert.rejects(missing(), /archive is unavailable/);
  assert.equal(requests, 0);
});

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
  const client = createClient(async (url) => {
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
  const client = createClient(async (url) => {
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
  const client = createClient(async (url) => {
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
  const stale = createClient(async () => new Response(capabilities(times, '2026-12-19T14:00:00Z')), () => start);
  await assert.rejects(stale(), /for gammel/);
  const missing = createClient(async () => new Response(capabilities(times.filter((_, i) => i !== 2))), () => start);
  await assert.rejects(missing(), /ufuldstændig/);
});

test('afviser forældede radartider fra capabilities-cache uden at hente dem igen', async () => {
  let time = start;
  let requests = 0;
  const ref = new Date(start - 20 * 60_000).toISOString();
  const extended = Array.from({ length: 19 }, (_, i) => new Date(start + i * 300_000).toISOString());
  const fetchImpl = async (url) => {
    if (url.searchParams.get('REQUEST') === 'GetCapabilities') {
      requests++;
      return new Response(capabilities(extended, ref));
    }
    return new Response(wet, { headers: { 'content-type': 'image/png' } });
  };
  let cached;
  const getCapabilities = createDmiCapabilitiesClient({
    fetchImpl, now: () => time, archive: { save: async () => {} },
    cache: async (_key, load) => {
      if (!cached) cached = { data: await load({ setMinimumDelay() {} }) };
      return cached;
    }
  });
  const client = createRainAlertClient(fetchImpl, () => time, { getCapabilities });
  await client();
  time += 11 * 60_000;
  await assert.rejects(client(), /for gammel/);
  assert.equal(requests, 1);
});
