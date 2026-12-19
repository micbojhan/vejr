import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';

async function renderComponent(path, dev, props) {
  const source = await readFile(new URL(path, import.meta.url), 'utf8');
  compile(source, { generate: 'client', filename: path });
  let code = compile(source, { generate: 'server', filename: path }).js.code;
  code = code.replace("import { dev } from '$app/environment';", `const dev = ${dev};`);
  code = code.replace(/import 'leaflet\/dist\/leaflet\.css';/, '');
  code = code.replace(/import (\w+) from '[^']+\.svelte';/g, 'const $1 = () => {};');
  code = code.replace(/from '(\.\.\/[^']+\.js)'/g, (_, specifier) =>
    `from '${new URL(specifier, new URL(path, import.meta.url)).href}'`);
  code = code.replace(/from '(svelte(?:\/[^']+)?)'/g, (_, specifier) =>
    `from '${import.meta.resolve(specifier)}'`);
  const { default: Component } = await import(`data:text/javascript,${encodeURIComponent(code)}`);
  return render(Component, { props }).body;
}

const city = { id: 'aarhus', name: 'Aarhus', yrId: '2624652', lat: 56, lon: 10 };
const climate = { date: '2026-12-19', maps: [{ id: '601', name: 'Nedbør', url: 'https://www.dmi.dk/map.png' }] };
const destination = { name: 'Japan', places: [{ id: '1850147', name: 'Tokyo' }] };

test('forsiden udelader direkte billeder i udvikling, men ikke i produktion', async () => {
  for (const dev of [true, false]) {
    const body = await renderComponent('../src/routes/+page.svelte', dev, { data: { city, climate } });
    for (const resource of ['/image/png/polarsat', '/image/png/Lufttryk', 'meteogram.svg', 'https://www.dmi.dk/map.png']) {
      assert.equal(body.includes(resource), !dev, resource);
    }
    assert.equal(body.includes('klimakort er ikke tilgængelige i udviklingstilstand'), dev);
    assert.equal(body.includes('Prognoserne kommer fra gemte databasedata og kan være forældede. Automatisk indsamling sker separat.'), dev);
    for (const message of ['satellitbillede er ikke tilgængeligt', 'lufttrykskort er ikke tilgængeligt', 'meteogram er ikke tilgængeligt']) {
      assert.equal(body.includes(message), dev, message);
    }
    assert.match(body, /href="https:\/\/www\.yr\.no/);
  }
});

test('rejsesiderne viser besked i udvikling og meteogram i produktion', async () => {
  for (const dev of [true, false]) {
    const body = await renderComponent('../src/routes/rejser/[destination]/+page.svelte', dev, { data: { destination } });
    assert.equal(body.includes('meteogram.svg'), !dev);
    assert.equal(body.includes('meteogram er ikke tilgængeligt i udviklingstilstand'), dev);
    assert.match(body, /href="https:\/\/www\.yr\.no/);
  }
});

test('radaren bevarer den lokale MET-visning og skjuler eksterne kort i udvikling', async () => {
  for (const dev of [true, false]) {
    const body = await renderComponent('../src/lib/RadarOverview.svelte', dev, { city });
    assert.equal(body.includes('image/gif/Radar/'), !dev);
    assert.equal(body.includes('class="radar-map'), !dev);
    assert.equal(body.includes('radarkort og baggrundskortet er ikke tilgængelige i udviklingstilstand'), dev);
    assert.equal(body.includes('DMI’s radarbillede er ikke tilgængeligt i udviklingstilstand'), dev);
    assert.match(body, /src="\/api\/nordic-radar"/);
  }
});
