import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';

const source = await readFile(new URL('../src/lib/DmiWmsOverview.svelte', import.meta.url), 'utf8');
const outlines = await readFile(new URL('../src/lib/dmi-map-outlines.json', import.meta.url), 'utf8');
const instrumented = source
  .replace("import outlines from './dmi-map-outlines.json';", `const outlines = ${outlines};`)
  .replace('let { city, requestedTime = null, onTimelineChange } = $props();', 'let { city, requestedTime = null, onTimelineChange, testFrames = [], testBackground = "none", testOsmError = false } = $props();')
  .replace('let frames = $state([]);', 'let frames = $state(testFrames);')
  .replace("let background = $state('none');", 'let background = $state(testBackground);')
  .replace('let osmError = $state(false);', 'let osmError = $state(testOsmError);');
let code = compile(instrumented, { generate: 'server', filename: 'DmiWmsOverview.svelte' }).js.code;
code = code.replace("import { dev } from '$app/environment';", 'const dev = true;');
code = code.replace(/from '(\.\/[^']+\.js)'/g, (_, specifier) =>
  `from '${new URL(specifier, new URL('../src/lib/DmiWmsOverview.svelte', import.meta.url)).href}'`);
code = code.replace(/from '(svelte(?:\/[^']+)?)'/g, (_, specifier) =>
  `from '${import.meta.resolve(specifier)}'`);
const { default: DmiWmsOverview } = await import(`data:text/javascript,${encodeURIComponent(code)}`);

const city = { id: 'aarhus', name: 'Aarhus', lat: 56.15, lon: 10.2 };
const testFrames = [{
  time: 1798192800000, referenceTime: 0, capturedAt: Date.parse('2026-12-25T10:30:00Z'),
  url: '/api/dmi-wms-frames/radar/0-1798192800000'
}];

test('the background includes independent projected coastlines and attribution', () => {
  const body = render(DmiWmsOverview, {
    props: { city, testFrames, testBackground: 'osm' }
  }).body;
  assert.match(body, /class="with-background/);
  assert.match(body, /class="boundaries\b/);
  assert.match(body, /Natural Earth/);
  assert.match(body, /OpenStreetMap-bidragsydere/);
  assert.match(body, /Opdater dette kort/);
  assert.match(body, /Billeddata hentet:/);
  assert.doesNotMatch(body, /Billeddata hentet: ukendt/);
  assert.doesNotMatch(body, /DMI's baggrundskort er endnu ikke tilgængeligt/);
});

test('a failed background leaves the weather image opaque and reports only visible layer errors', () => {
  const body = render(DmiWmsOverview, {
    props: { city, testFrames, testBackground: 'osm', testOsmError: true }
  }).body;
  assert.doesNotMatch(body, /class="with-background/);
  assert.match(body, /DMI's baggrundskort er endnu ikke tilgængeligt/);
  assert.match(body, /class="boundaries\b/);

  const withoutBackground = render(DmiWmsOverview, {
    props: { city, testFrames, testBackground: 'none', testOsmError: true }
  }).body;
  assert.doesNotMatch(withoutBackground, /class="boundaries\b/);
  assert.doesNotMatch(withoutBackground, /er endnu ikke tilgængeligt i det lokale arkiv/);
});

test('boundaries-only mode needs no archived basemap', () => {
  const body = render(DmiWmsOverview, { props: { city, testFrames, testBackground: 'states' } }).body;
  assert.match(body, /class="boundaries\b/);
  assert.match(body, /Natural Earth/);
  assert.doesNotMatch(body, /base-(?:osm|states)\/latest/);
});

test('shared timeline keeps the DMI layer controls and map visible', () => {
  const body = render(DmiWmsOverview, {
    props: { city, testFrames, onTimelineChange: () => {} }
  }).body;
  assert.match(body, /id="dmi-wms-layer"/);
  assert.match(body, /id="dmi-wms-background"/);
  assert.match(body, /DMI-kort med Aarhus markeret/);
  assert.doesNotMatch(body, /Opdater dette kort/);
  assert.doesNotMatch(body, /Billeddata hentet:/);
  assert.doesNotMatch(body, /id="dmi-wms-time"/);
});
