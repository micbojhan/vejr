import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';

async function loadComponent(filename, name) {
  const source = await readFile(new URL(`../src/lib/${filename}`, import.meta.url), 'utf8');
  let code = compile(source, { generate: 'server', filename }).js.code;
  code = code.replace("import { dev } from '$app/environment';", 'const dev = true;');
  code = code.replace(/import 'leaflet\/dist\/leaflet\.css';/, '');
  code = code.replace(/from '(\.\/[^']+)'/g, (_, specifier) =>
    `from '${new URL(specifier, new URL(`../src/lib/${filename}`, import.meta.url)).href}'`);
  code = code.replace(/from '(svelte(?:\/[^']+)?)'/g, (_, specifier) =>
    `from '${import.meta.resolve(specifier)}'`);
  return (await import(`data:text/javascript,${encodeURIComponent(code)}`))[`default`];
}

const BbcMaps = await loadComponent('BbcMaps.svelte', 'BbcMaps');
const RainAlert = await loadComponent('RainAlert.svelte', 'RainAlert');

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
