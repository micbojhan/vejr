import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';

const source = await readFile(new URL('../src/lib/DmiWmsOverview.svelte', import.meta.url), 'utf8');
const instrumented = source
  .replace('let { city } = $props();', 'let { city, testFrames = [], testBackground = "none", testOsmError = false, testStatesError = false } = $props();')
  .replace('let frames = $state([]);', 'let frames = $state(testFrames);')
  .replace("let background = $state('none');", 'let background = $state(testBackground);')
  .replace('let osmError = $state(false);', 'let osmError = $state(testOsmError);')
  .replace('let statesError = $state(false);', 'let statesError = $state(testStatesError);');
let code = compile(instrumented, { generate: 'server', filename: 'DmiWmsOverview.svelte' }).js.code;
code = code.replace("import { dev } from '$app/environment';", 'const dev = true;');
code = code.replace(/from '(\.\/[^']+\.js)'/g, (_, specifier) =>
  `from '${new URL(specifier, new URL('../src/lib/DmiWmsOverview.svelte', import.meta.url)).href}'`);
code = code.replace(/from '(svelte(?:\/[^']+)?)'/g, (_, specifier) =>
  `from '${import.meta.resolve(specifier)}'`);
const { default: DmiWmsOverview } = await import(`data:text/javascript,${encodeURIComponent(code)}`);

const city = { id: 'aarhus', name: 'Aarhus', lat: 56.15, lon: 10.2 };
const testFrames = [{ time: 1798192800000, referenceTime: 0, url: '/api/dmi-wms-frames/radar/0-1798192800000' }];

test('a failed boundary layer does not hide a working background or its attribution', () => {
  const body = render(DmiWmsOverview, {
    props: { city, testFrames, testBackground: 'osm', testStatesError: true }
  }).body;
  assert.match(body, /class="with-background/);
  assert.match(body, /DMI's grænselag er endnu ikke tilgængeligt/);
  assert.match(body, /OpenStreetMap-bidragsydere/);
  assert.doesNotMatch(body, /DMI's baggrundskort er endnu ikke tilgængeligt/);
});

test('a failed background leaves the weather image opaque and reports only visible layer errors', () => {
  const body = render(DmiWmsOverview, {
    props: { city, testFrames, testBackground: 'osm', testOsmError: true }
  }).body;
  assert.doesNotMatch(body, /class="with-background/);
  assert.match(body, /DMI's baggrundskort er endnu ikke tilgængeligt/);
  assert.doesNotMatch(body, /DMI's grænselag er endnu ikke tilgængeligt/);

  const withoutBackground = render(DmiWmsOverview, {
    props: { city, testFrames, testBackground: 'none', testOsmError: true, testStatesError: true }
  }).body;
  assert.doesNotMatch(withoutBackground, /er endnu ikke tilgængeligt i det lokale arkiv/);
});
