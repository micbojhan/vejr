import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';
import { cities } from '../src/lib/cities.js';

async function loadComponent(filename, prepare = (source) => source) {
  const source = prepare(await readFile(new URL(`../src/lib/${filename}`, import.meta.url), 'utf8'));
  let code = compile(source, { generate: 'server', filename }).js.code;
  code = code.replace("import { dev } from '$app/environment';", 'const dev = true;');
  code = code.replace(/import 'leaflet\/dist\/leaflet\.css';/, '');
  code = code.replace(/from '(\.\/[^']+)'/g, (_, specifier) =>
    `from '${new URL(specifier, new URL(`../src/lib/${filename}`, import.meta.url)).href}'`);
  code = code.replace(/from '(svelte(?:\/[^']+)?)'/g, (_, specifier) =>
    `from '${import.meta.resolve(specifier)}'`);
  return import(`data:text/javascript,${encodeURIComponent(code)}`);
}

const { default: BbcMaps } = await loadComponent('BbcMaps.svelte');
const { default: RainAlert } = await loadComponent('RainAlert.svelte');
const {
  default: DmiMapImage,
  preservesFramesAfterFailedRefresh
} = await loadComponent('DmiMapImage.svelte', (source) => source
  .replace(
    'let { type, alt, requestedTime = null, onTimelineChange } = $props();',
    'let { type, alt, requestedTime = null, onTimelineChange, testFrames = [] } = $props();'
  )
  .replace('let frames = $state([]);', 'let frames = $state(testFrames);'));
const { default: SatelliteOverview } = await loadComponent('SatelliteOverview.svelte', (source) => source
  .replace(
    'let { city, requestedTime = null, onTimelineChange } = $props();',
    'let { city, requestedTime = null, onTimelineChange, testFrames = [] } = $props();'
  )
  .replace('let frames = $state([]);', 'let frames = $state(testFrames);'));

test('BBC map refresh controls are independent and map-image retrieval is explicitly unknown', () => {
  const body = render(BbcMaps, { props: { locations: [] } }).body;
  assert.match(body, /Opdater kortindeks/);
  assert.match(body, /Opdater observationer/);
  assert.match(body, /Vejrkortets datahentning: ukendt/);
  assert.match(body, /BBC-observationernes datahentning: ukendt/);
});

test('rain alert exposes manual refresh without claiming a retrieval timestamp', () => {
  const body = render(RainAlert).body;
  assert.match(body, /Opdater radardata/);
  assert.match(body, /Datahentning: ukendt/);
});

test('DMI map image uses its archived capture time as retrieval metadata', () => {
  const capturedAt = Date.parse('2026-12-25T10:30:00Z');
  const frame = { id: 1, time: capturedAt, url: '/api/dmi-map-images/radar/frame-1' };
  const body = render(DmiMapImage, {
    props: { type: 'radar', alt: 'DMI-radar', testFrames: [frame] }
  }).body;
  assert.match(body, /Opdater dette kort/);
  assert.match(body, /Billeddata hentet:/);
  assert.doesNotMatch(body, /Billeddata hentet: ukendt/);
  assert.equal(preservesFramesAfterFailedRefresh([frame], []), true);
  assert.equal(preservesFramesAfterFailedRefresh([], []), false);
  assert.equal(preservesFramesAfterFailedRefresh([frame], [frame]), false);
});

test('DMI satellite retains source_time and exposes capturedAt as retrieval metadata', () => {
  const sourceTime = Date.parse('2026-12-25T10:00:00Z');
  const capturedAt = Date.parse('2026-12-25T10:30:00Z');
  const frame = {
    time: sourceTime, capturedAt,
    url: `/api/dmi-satellite-frames/msg_ir/${sourceTime}`
  };
  const body = render(SatelliteOverview, {
    props: { city: cities.aarhus, testFrames: [frame] }
  }).body;
  assert.match(body, /Billeddata hentet:/);
  assert.doesNotMatch(body, /Billeddata hentet: ukendt/);
});
