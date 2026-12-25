import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';

const source = await readFile(new URL('../src/lib/RadarOverview.svelte', import.meta.url), 'utf8');
const instrumented = source
  .replace('let { city, requestedTime = null, onTimelineChange } = $props();', 'let { city, requestedTime = null, onTimelineChange, testFrames = [], testIndex = 0, testRetrievedAt = null, testMetRetrievedAt = null } = $props();')
  .replace('let timelineRetrievedAt = $state(null);', 'let timelineRetrievedAt = $state(testRetrievedAt);')
  .replace('let metRadarRetrievedAt = $state(null);', 'let metRadarRetrievedAt = $state(testMetRetrievedAt);')
  .replace('let dmiFrames = $state([]);', 'let dmiFrames = $state(testFrames);')
  .replace('let dmiFrameIndex = $state(0);', 'let dmiFrameIndex = $state(testIndex);');
let code = compile(instrumented, { generate: 'server', filename: 'RadarOverview.svelte' }).js.code;
code = code.replace("import { dev } from '$app/environment';", 'const dev = true;');
code = code.replace(/import 'leaflet\/dist\/leaflet\.css';/, '');
code = code.replace(/from '(\.\/[^']+\.js)'/g, (_, specifier) =>
  `from '${new URL(specifier, new URL('../src/lib/RadarOverview.svelte', import.meta.url)).href}'`);
code = code.replace(/from '(svelte(?:\/[^']+)?)'/g, (_, specifier) =>
  `from '${import.meta.resolve(specifier)}'`);
const { default: RadarOverview, validDmiFrames } = await import(`data:text/javascript,${encodeURIComponent(code)}`);

const referenceTime = Date.parse('2026-12-19T13:00:00Z');
const observationTime = Date.parse('2026-12-19T13:05:00Z');
const forecastTime = Date.parse('2026-12-19T13:15:00Z');
const capturedAt = '2026-12-19T13:10:00.000Z';
const observation = {
  time: observationTime, capturedAt, kind: 'observation', url: `/api/dmi-radar-frames/${observationTime}`
};
const forecast = {
  time: forecastTime, capturedAt, kind: 'forecast', referenceTime,
  url: `/api/dmi-radar-frames/forecast-${referenceTime}-${forecastTime}`
};
const city = { name: 'Aarhus', yrId: '2624652', lat: 56, lon: 10 };

test('DMI-tidslinjen accepterer kun korrekt mærkede billeder med matchende lokale URLer', () => {
  assert.equal(validDmiFrames([]), true);
  assert.equal(validDmiFrames([observation, forecast]), true);
  for (const frames of [
    null,
    [null],
    [{ ...observation, kind: undefined }],
    [{ ...observation, url: forecast.url }],
    [{ ...forecast, kind: 'observation' }],
    [{ ...forecast, referenceTime: undefined }],
    [{ ...forecast, url: `/api/dmi-radar-frames/forecast-${referenceTime}-${observationTime}` }],
    [{ ...observation, url: `https://example.com/${observationTime}` }],
    [{ ...observation, capturedAt: 'invalid' }],
    [{ ...observation, time: 8640000000000001 }],
    [forecast, observation]
  ]) assert.equal(validDmiFrames(frames), false, JSON.stringify(frames));
});

test('valgt DMI-billede, skyder og tidsangivelse skelner observation fra prognose', () => {
  const bodyFor = (testIndex) => render(RadarOverview, {
    props: { city, testFrames: [observation, forecast], testIndex }
  }).body;
  const observed = bodyFor(0);
  assert.match(observed, /Opdater RainViewer-radar/);
  assert.match(observed, /Opdater DMI-radardata/);
  assert.match(observed, /Opdater MET-radar/);
  assert.match(observed, /RainViewer-tidslinje hentet: ukendt/);
  assert.match(observed, /MET-GIF hentet: ukendt/);
  assert.doesNotMatch(observed, /Billeddata hentet: ukendt/);
  assert.match(observed, /alt="DMI-radar: Observation –/);
  assert.match(observed, /aria-valuetext="Observation –/);
  assert.match(observed, /<output[^>]*>Observation –/);
  assert.doesNotMatch(observed, /Prognosens referencetid/);

  const predicted = bodyFor(1);
  assert.match(predicted, /alt="DMI-radar: Fremskrivning \(prognose\) –/);
  assert.match(predicted, /aria-valuetext="Fremskrivning \(prognose\) –/);
  assert.match(predicted, /<output[^>]*>Fremskrivning \(prognose\) –/);
  assert.match(predicted, /Prognosens referencetid/);
  assert.match(predicted, /Fremskrivning er en prognose, ikke en måling/);
});

test('RainViewer timeline retrieval metadata is distinct from image-tile retrieval time', () => {
  const fetchedAt = Date.parse('2026-12-25T13:10:00Z');
  const metFetchedAt = Date.parse('2026-12-25T14:10:00Z');
  const body = render(RadarOverview, {
    props: { city, testRetrievedAt: fetchedAt, testMetRetrievedAt: metFetchedAt }
  }).body;
  assert.match(body, /RainViewer-tidslinje hentet: fre\. 25\. dec\., 14\.10/);
  assert.match(body, /Flisernes hentetid: ukendt/);
  assert.match(body, /MET-GIF hentet: fre\. 25\. dec\., 15\.10/);
});
