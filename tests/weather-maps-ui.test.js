import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';
import { cities } from '../src/lib/cities.js';

const source = await readFile(new URL('../src/lib/WeatherMaps.svelte', import.meta.url), 'utf8');
let code = compile(source, { generate: 'server', filename: 'WeatherMaps.svelte' }).js.code;
code = code.replace(/import (\w+) from '[^']+\.svelte';/g, 'const $1 = () => {};');
code = code.replace(/from '(svelte(?:\/[^']+)?)'/g, (_, specifier) =>
  `from '${import.meta.resolve(specifier)}'`);
const { default: WeatherMaps } = await import(`data:text/javascript,${encodeURIComponent(code)}`);

test('one map selector and common timeline expose available Danish layers', () => {
  const body = render(WeatherMaps, { props: { city: cities.aarhus } }).body;
  assert.match(body, /Kort og kilde/);
  assert.match(body, /Fælles tidslinje for vejrkort/);
  assert.match(body, /Opdater dette kort/);
  assert.match(body, /Data hentet: ukendt/);
  assert.match(body, /Radar · RainViewer/);
  assert.match(body, /Satellit · DMI/);
  assert.match(body, /Radar, nedbør, vind og temperatur · DMI/);
  assert.match(body, /Vejrkort · BBC/);
});

test('locations outside DMI and radar coverage only offer BBC maps', () => {
  const body = render(WeatherMaps, { props: { city: cities.hurghada } }).body;
  assert.match(body, /Vejrkort · BBC/);
  assert.doesNotMatch(body, /Radar · RainViewer|Satellit · DMI|Lufttrykskort · DMI/);
});
