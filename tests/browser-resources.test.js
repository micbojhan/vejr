import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';
import { load } from '../src/routes/+page.server.js';
import { cities } from '../src/lib/cities.js';
import { stations } from '../src/lib/stations.js';

async function renderComponent(path, dev, props, selectedPeriod) {
  let source = await readFile(new URL(path, import.meta.url), 'utf8');
  if (selectedPeriod) source = source.replace("let selectedPeriod = $state('centered');",
    `let selectedPeriod = $state(${JSON.stringify(selectedPeriod)});`);
  compile(source, { generate: 'client', filename: path });
  let code = compile(source, { generate: 'server', filename: path }).js.code;
  code = code.replace("import { dev } from '$app/environment';", `const dev = ${dev};`);
  code = code.replace(/import 'leaflet\/dist\/leaflet\.css';/, '');
  code = code.replace(/import (\w+) from '[^']+\.svelte';/g, (_, name) =>
    name === 'ForecastCharts'
      ? 'const ForecastCharts = (renderer, props) => props.children(renderer, () => {}, () => {}, () => {});'
      : `const ${name} = () => {};`);
  code = code.replace(/from '(\.\.?\/[^']+\.js)'/g, (_, specifier) =>
    `from '${new URL(specifier, new URL(path, import.meta.url)).href}'`);
  code = code.replace(/from '(svelte(?:\/[^']+)?)'/g, (_, specifier) =>
    `from '${import.meta.resolve(specifier)}'`);
  const { default: Component } = await import(`data:text/javascript,${encodeURIComponent(code)}`);
  return render(Component, { props }).body;
}

const city = { id: 'aarhus', name: 'Aarhus', yrId: '2624652', lat: 56, lon: 10 };
const station = stations['06039'];
const climate = { date: '2026-12-19', maps: [{ id: '601', name: 'Nedbør', url: '/api/dmi-map-images/climate/601-20261219' }] };

test('Yr celestial display shows each source retrieval time in the selected city timezone', async () => {
  const event = (time, retrievedAt, source) => ({ time, retrievedAt, source });
  const body = await renderComponent('../src/lib/YrOverview.svelte', false, {
    city: cities.hurghada, loading: false, error: null,
    site: {
      location: { data: { timeZone: 'Europe/Copenhagen' } },
      celestial: { data: { days: [{
        date: '2099-12-20',
        sun: {
          sunrise: event('2099-12-20T04:30:00Z', '2099-12-19T20:00:00Z', 'celestial'),
          sunset: event('2099-12-20T15:00:00Z', '2099-12-19T21:00:00Z', 'celestial-single-day')
        },
        moon: null
      }] } }
    }
  });
  assert.match(body, /tider i Africa\/Cairo/);
  assert.match(body, /class="sun-arc\b/);
  assert.match(body, /aria-label="Sol op 06\.30, sol ned 17\.00/);
  assert.match(body, />op 06\.30</);
  assert.match(body, />ned 17\.00</);
  assert.match(body, /10 t 30 min dagslys/);
  assert.match(body, /<title>Sol op 06\.30 · flerdagssvar, hentet 19\. dec\. 2099, 22\.00<\/title>/);
  assert.match(body, /<title>Sol ned 17\.00 · endagssvar, hentet 19\. dec\. 2099, 23\.00<\/title>/);
  assert.doesNotMatch(body.replace(/<title>[\s\S]*?<\/title>/g, ''), /hentet/);
  assert.match(body, /Måne op/);
});

test('Yr shows all solar days in a compact timeline with midnight-crossing moon intervals', async () => {
  const body = await renderComponent('../src/lib/YrOverview.svelte', false, {
    city: cities.hurghada, site: { celestial: { data: { days: [
      { date: '2099-12-20' },
      { date: '2099-12-21', sun: {
        sunrise: { time: '2099-12-21T04:30:00Z' }, sunset: { time: '2099-12-21T15:00:00Z' }
      }, moon: {
        moonrise: { time: '2099-12-21T20:00:00Z' }, moonset: { time: '2099-12-21T08:00:00Z' }
      } }
    ] } } }
  });
  assert.doesNotMatch(body, /<details/);
  assert.equal((body.match(/class="track-row\b/g) ?? []).length, 3);
  assert.match(body, /søn\. 20\./);
  assert.match(body, /man\. 21\./);
  assert.match(body, /aria-label="mandag 21\. december: Sol op 06\.30, sol ned 17\.00, måne op 22\.00, måne ned 10\.00"/);
  assert.equal((body.match(/class="sun-bar\b/g) ?? []).length, 1);
  const moonBars = [...body.matchAll(/<rect class="moon-bar[^"]*" x="([\d.]+)" y="14" width="([\d.]+)"/g)]
    .map(([, x, width]) => [Number(x), Number(width)]);
  assert.deepEqual(moonBars, [[0, 100], [220, 20]]);
});

test('forsiden viser lokalt arkiverede DMI-kort uden direkte billedkald', async () => {
  for (const dev of [true, false]) {
    const body = await renderComponent('../src/routes/+page.svelte', dev, { data: { city, climate, station } });
    for (const resource of ['/image/png/polarsat', '/image/png/Lufttryk', 'https://www.dmi.dk/map.png']) {
      assert.equal(body.includes(resource), false, resource);
    }
    assert.ok(body.includes('/api/dmi-map-images/climate/601-20261219'));
    for (const id of ['hourly-title', 'comparison-title', 'weather-maps']) assert.ok(body.includes(`href="#${id}"`));
    assert.equal((body.match(/id="weather-maps"/g) ?? []).length, 1);
    assert.ok(body.includes('meteogram.svg'));
    assert.equal(body.includes('Vejrdata læses først fra databasen. Mangler data, forsøger serveren et livekald og gemmer et gyldigt svar til næste gang. Automatisk indsamling sker separat.'), dev);
    assert.doesNotMatch(body, /meteogram er ikke tilgængeligt i udviklingstilstand/);
    assert.match(body, /href="https:\/\/www\.yr\.no/);
  }
});

test('information and error boxes are below the page content', async () => {
  const body = await renderComponent('../src/routes/+page.svelte', false, {
    data: { city: cities.aarhus, climate, station }
  });
  assert.ok(body.indexOf('Klimakort fra DMI') < body.indexOf('Information og kilder'));
  assert.ok(body.indexOf('Information og kilder') < body.indexOf('Fejl og datavarsler'));
  assert.doesNotMatch(body, /BBC Weather – Aarhus/);
});

test('BBC wind gust and precipitation probability remain source-specific graphs', async (t) => {
  t.mock.method(Date, 'now', () => Date.parse('2026-12-19T10:30:00Z'));
  const points = [
    { time: '2026-12-19T10:00:00Z', temperature: 7, windGust: 12, precipitationProbability: 0 },
    { time: '2026-12-19T11:00:00Z', temperature: 8, windGust: 15, precipitationProbability: 42 },
    { time: '2026-12-19T12:00:00Z', temperature: 9, windGust: null, precipitationProbability: null }
  ];
  const props = { city: cities.aarhus, sources: [
    { id: 'bbc', label: 'BBC Weather', color: '#fff', includeInAverage: false, points },
    { id: 'met', label: 'MET Norway', color: '#aaa', points: points.map((point) => ({ ...point, windGust: 99, precipitationProbability: 99 })) }
  ] };
  for (const period of ['centered', '7']) {
    const body = await renderComponent('../src/lib/ForecastCharts.svelte', false, props, period);
    for (const [label, values] of [['BBC vindstød', ['12.0', '15.0']], ['BBC nedbørsrisiko', ['0.0', '42.0']]]) {
      const graph = body.match(new RegExp(`<svg[^>]*aria-label="${label},[\\s\\S]*?<\\/svg>`))?.[0];
      assert.ok(graph, `${label} missing for ${period}`);
      for (const value of values) assert.match(graph, new RegExp(`BBC Weather:[^<]*${value}`));
      assert.doesNotMatch(graph, /MET Norway:|99\.0/);
    }
    assert.match(body, /Risiko er ikke en nedbørsmængde/);
  }
  const bbcOnly = await renderComponent('../src/lib/ForecastCharts.svelte', false, {
    city: cities.aarhus, sources: [{
      id: 'bbc', label: 'BBC Weather', color: '#fff', includeInAverage: false,
      points: [{ time: '2026-12-19T10:00:00Z', precipitationProbability: 42 }]
    }]
  });
  assert.match(bbcOnly, /BBC Weather:[^<]*42\.0/);
});

test('DMI map image player renders archive status without contacting DMI in the browser', async () => {
  for (const type of ['satellite', 'pressure']) {
    const body = await renderComponent('../src/lib/DmiMapImage.svelte', false, {
      type, alt: `DMI ${type}`
    });
    assert.match(body, /arkiverede DMI-billeder/);
    assert.doesNotMatch(body, /https:\/\/www\.dmi\.dk/);
  }
});

test('satellite display offers all four layers and identifies the local archive', async () => {
  const body = await renderComponent('../src/lib/SatelliteOverview.svelte', false, { city: cities.aarhus });
  for (const layer of ['sattest', 'msg_hrv', 'msg_ir', 'cloud_top']) {
    assert.ok(body.includes(`value="${layer}"`));
  }
  assert.match(body, /Forindlæser satellitbilleder/);
  assert.match(body, /DMI’s observationstidspunkter/);
});

test('stationsvalg viser alle stationer og den tilknyttede by uden at forveksle prognose og måling', async () => {
  const nav = await renderComponent('../src/lib/Navigation.svelte', false, {
    city, station: stations['05135'], selectedStation: true
  });
  assert.match(nav, /<details class="stations[^"]*" open="">/);
  const cityNav = await renderComponent('../src/lib/Navigation.svelte', false, {
    city, station: stations['06039'], selectedStation: false
  });
  assert.match(cityNav, /<details class="stations[^"]*">/);
  for (const item of Object.values(stations)) {
    assert.ok(nav.includes(`/?station=${item.id}`));
    assert.ok(nav.includes(item.name));
  }
  assert.match(nav, /station=05135" aria-current="page"/);
  assert.match(nav, /href="\/sammenlign"[^>]*>Sammenlign byer/);
  for (const item of Object.values(stations)) {
    const data = load({ url: new URL(`http://localhost/?station=${item.id}`) });
    assert.equal(data.station.id, item.id);
    assert.equal(data.city.id, item.cityId);
    assert.equal(data.selectedStation, true);
  }
  const data = load({ url: new URL('http://localhost/?station=05135') });
  const body = await renderComponent('../src/routes/+page.svelte', false, { data });
  assert.match(body, /Observationer fra Grønbæk/);
  assert.match(body, /Prognoser og kommuneværdier vises for Silkeborg/);
  assert.match(body, /Stationer måler ikke nødvendigvis alle parametre/);
  for (const city of Object.values(cities)) {
    assert.equal(Boolean(load({ url: new URL(`http://localhost/?city=${city.id}`) }).station), city.coverage.dmi);
  }
  assert.throws(() => load({ url: new URL('http://localhost/?city=sparkaer') }), { status: 404 });
  assert.throws(() => load({ url: new URL('http://localhost/?station=invalid') }), { status: 404 });
  assert.throws(() => load({ url: new URL('http://localhost/?station=06072&station=06039') }), { status: 404 });
});

test('bysammenligningen har selvstændig navigation og viser indlæsningstilstanden', async () => {
  const nav = await renderComponent('../src/lib/Navigation.svelte', false, { comparison: true });
  assert.match(nav, /href="\/sammenlign" aria-current="page"/);
  assert.doesNotMatch(nav, /Vejrstationer/);
  const body = await renderComponent('../src/routes/sammenlign/+page.svelte', false, {});
  assert.match(body, /Sammenlign byernes vejr/);
  assert.match(body, /Henter sammenlignelige prognoser/);
  for (const city of Object.values(cities)) assert.ok(body.includes(city.name));
  assert.match(body, /24 timer/);
  assert.match(body, /48 timer/);
});

test('historiske målinger vises særskilt fra prognoser i grafen', async () => {
  const time = new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000 - 3_600_000).toISOString();
  const body = await renderComponent('../src/lib/ForecastCharts.svelte', false, {
    city: cities.aarhus,
    sources: [],
    graphHistory: {
      sources: [{ id: 'met', label: 'MET Norway', color: '#68c6ff' }],
      points: [{ time, values: { met: { metrics: { temperature: 4 } } } }]
    },
    actualHistory: {
      sources: [{ id: 'dmi-observation', label: 'DMI station: Ødum', color: '#fff',
        points: [{ time, temperature: 6 }] },
      { id: 'dmi-municipality', label: 'DMI kommune: Aarhus', color: '#aaa',
        points: [{ time, temperature: 7 }] }],
      errors: []
    }
  });
  assert.match(body, /DMI station: Ødum/);
  assert.match(body, /DMI kommune: Aarhus/);
  assert.match(body, /MET Norway/);
  assert.match(body, /actual-line/);
  assert.doesNotMatch(body, /class="prominent"><i class="average/);
});

test('modelsammenligningen opsummerer fejl og beholder kilder synlige', async () => {
  const body = await renderComponent('../src/lib/ForecastCharts.svelte', false, {
    city: cities.hurghada, sources: [], graphHistoryError: 'Historikfejl', yrError: 'Yr-fejl',
    additionalForecastErrors: ['Ekstra modelfejl']
  });
  assert.match(body, /Fejl og datavarsler: 3/);
  const marker = body.indexOf('id="forecast-fetch-details"');
  const start = body.lastIndexOf('<details', marker);
  assert.ok(marker > start && start >= 0);
  assert.doesNotMatch(body.slice(start, body.indexOf('>', marker)), /\sopen(?:=|\s|>)/);
  assert.match(body, /Historikfejl/);
  assert.match(body, /Yr-fejl/);
  assert.match(body, /Ekstra modelfejl/);
  const credit = body.match(/<p class="attribution-compact\b[\s\S]*?<\/p>/)?.[0];
  assert.ok(credit);
  assert.match(credit, /BBC Weather/);
  assert.match(credit, /NOAA GHCNh/);
  assert.match(credit, /CC BY-SA 4\.0/);
});

test('nedbør vises som kurver med nulværdier, gennemsnit, målinger og fremhævning', async (t) => {
  const now = Date.parse('2026-12-19T14:30:00Z');
  t.mock.method(Date, 'now', () => now);
  const times = ['2026-12-19T11:00:00.000Z', '2026-12-19T12:00:00.000Z', '2026-12-19T13:00:00.000Z'];
  const body = await renderComponent('../src/lib/ForecastCharts.svelte', false, {
    city: cities.aarhus, sources: [],
    graphHistory: {
      sources: [{ id: 'met', label: 'MET Norway', color: '#68c6ff' }, { id: 'icon', label: 'ICON', color: '#fff' }],
      points: times.map((time) => ({ time, values: {
        met: { savedAt: '2026-12-19T10:00:00.000Z', metrics: { precipitation: 0 } },
        icon: { savedAt: '2026-12-19T10:00:00.000Z', metrics: { precipitation: 2 } }
      } }))
    },
    actualHistory: { sources: [{ id: 'dmi-observation', label: 'DMI station: Ødum',
      color: '#ffcf5c', points: times.map((time) => ({ time, precipitation: 0 })) }], errors: [] }
  });
  const graph = body.match(/<svg[^>]*aria-label="Nedbør næste time,[\s\S]*?<\/svg>/)?.[0];
  assert.ok(graph);
  assert.match(graph, /class="average-line\b/);
  assert.match(graph, /class="accuracy-highlight\b/);
  assert.match(graph, /class="actual-line\b/);
  assert.match(graph, /MET Norway:[^<]*0\.0\s*mm/);
  assert.match(graph, /DMI station: Ødum:[^<]*0\.0\s*mm/);
  assert.doesNotMatch(graph, /<rect/);
  assert.match(body, /Tættest på DMI station: Ødum: MET Norway/);
});

test('grafen viser nærmeste historiske prognose og sammenligningsgrundlaget', async () => {
  const hour = Math.floor(Date.now() / 3_600_000) * 3_600_000;
  const points = Array.from({ length: 4 }, (_, index) => {
    const time = new Date(hour - (index + 2) * 3_600_000).toISOString();
    const savedAt = new Date(hour - 8 * 3_600_000).toISOString();
    return { time, savedAt };
  });
  const body = await renderComponent('../src/lib/ForecastCharts.svelte', false, {
    city: cities.aarhus, sources: [],
    graphHistory: {
      sources: [{ id: 'met', label: 'MET Norway', color: '#68c6ff' }, { id: 'icon', label: 'ICON', color: '#fff' }],
      points: points.map(({ time, savedAt }) => ({ time, values: {
        met: { savedAt, metrics: { temperature: 2 } }, icon: { savedAt, metrics: { temperature: 5 } }
      } }))
    },
    actualHistory: { sources: [{ id: 'dmi-observation', label: 'DMI station: Ødum', color: '#fff',
      points: points.map(({ time }) => ({ time, temperature: 2, humidity: 80 })) },
    { id: 'dmi-municipality', label: 'DMI kommune: Aarhus', color: '#aaa',
      points: points.map(({ time }) => ({ time, temperature: 2 })) }], errors: [] }
  });
  assert.match(body, /Tættest på DMI station: Ødum: MET Norway/);
  for (const label of ['I forgårs', ...Array.from({ length: 28 }, (_, index) => `${index + 3} dage siden`),
    'I går', 'I dag', '18 timer før og efter nu', '24 timer før og efter nu']) {
    assert.ok(body.includes(`>${label}${label === 'I går' || label === 'I forgårs' || label.endsWith('dage siden') ? ' (' : '</option>'}`));
  }
  assert.match(body, /afvigelse 0\.00 °C over 4 fælles timer/);
  assert.match(body, /Nærmest reference/);
  assert.match(body, /Afvigelse 0\.00 °C · 4 fælles timer/);
  assert.match(body, /<summary[^>]*>Reference og datagrundlag<\/summary>/);
  assert.match(body, /<button[^>]*aria-pressed="false"[^>]*>[\s\S]*?MET Norway<\/button>/);
  assert.match(body, /<button[^>]*aria-pressed="false"[^>]*>[\s\S]*?ICON<\/button>/);
  assert.match(body, /Peg på en model eller kurve for at fremhæve den/);
  assert.match(body, /class="accuracy-outline\b/);
  assert.match(body, /Ikke nok sammenlignelige historiske data/);
  const temperatureGraph = body.match(/<svg[^>]*aria-label="Temperatur,[\s\S]*?<\/svg>/)?.[0];
  assert.ok(temperatureGraph);
  assert.equal((temperatureGraph.match(/class="line-hit-area\b/g) ?? []).length, 2);
  assert.equal((temperatureGraph.match(/class="gridline vertical\b/g) ?? []).length, 24);
  assert.equal((temperatureGraph.match(/y="178"[^>]*>\d{2}<\/text>/g) ?? []).length, 24);
  const average = temperatureGraph.indexOf('average-line');
  const highlight = temperatureGraph.indexOf('accuracy-highlight');
  const firstActual = temperatureGraph.indexOf('actual-line');
  const lastActual = temperatureGraph.lastIndexOf('actual-line');
  assert.ok(average >= 0 && average < highlight && highlight < firstActual && firstActual < lastActual);
});

test('GEFS spread is shaded only on the temperature graph and explained in hourly and aggregated views', async (t) => {
  t.mock.method(Date, 'now', () => Date.parse('2026-12-25T10:30:00Z'));
  const points = [11, 12, 14, 15].map((hour) => ({
    time: `2026-12-25T${hour}:00:00Z`, temperature: 10, temperatureSpread: 2, windSpeed: 3
  }));
  const props = { city: cities.aarhus, sources: [
    { id: 'gefs-ensemble', label: 'GEFS', color: '#f5cb5c', points }
  ] };
  for (const period of ['centered', '7']) {
    const body = await renderComponent('../src/lib/ForecastCharts.svelte', false, props, period);
    const temperature = body.match(/<svg[^>]*aria-label="Temperatur,[\s\S]*?<\/svg>/)?.[0];
    const wind = body.match(/<svg[^>]*aria-label="Vindhastighed,[\s\S]*?<\/svg>/)?.[0];
    assert.ok(temperature);
    assert.equal((temperature.match(/class="ensemble-spread\b/g) ?? []).length, 2);
    assert.doesNotMatch(wind, /ensemble-spread/);
    assert.match(body, /ikke et sandsynlighedsinterval/);
    if (period === '7') assert.match(body, /Kurverne viser derimod periodegennemsnit/);
  }
  const missing = await renderComponent('../src/lib/ForecastCharts.svelte', false, {
    ...props, sources: [{ ...props.sources[0], points: points.map(({ temperatureSpread, ...point }) => point) }]
  }, 'centered');
  assert.doesNotMatch(missing, /class="ensemble-spread\b/);
  assert.match(missing, /Ingen sammenhængende fremtidige NOAA GEFS-temperaturspredninger/);
});

test('uge- og flerdøgnsgrafer viser flere perioder pr. dag uden at opfinde data', async (t) => {
  t.mock.method(Date, 'now', () => Date.parse('2026-12-25T00:00:00Z'));
  const props = { city: cities.hurghada, sources: [{
    id: 'met', label: 'MET', color: '#fff',
    points: Array.from({ length: 12 }, (_, index) => ({
      time: new Date(Date.parse('2026-12-25T22:00:00Z') + index * 2 * 3_600_000).toISOString(),
      temperature: 10 + index
    }))
  }] };
  for (const selection of ['7', '14', '21', 'weekThis']) {
    const body = await renderComponent('../src/lib/ForecastCharts.svelte', false, props, selection);
    const graph = body.match(/<svg[^>]*aria-label="Temperatur,[\s\S]*?<\/svg>/)?.[0];
    assert.ok(graph, selection);
    assert.equal((graph.match(/<circle\b/g) ?? []).length, 12, selection);
    for (let value = 10; value <= 21; value++) assert.match(graph, new RegExp(`${value}\\.0[^<]*°C`));
    assert.match(body, /tolv to-timers perioder/);
  }
});

test('periodevalg viser lokale datoer og hele ugeakser, også med manglende data', async (t) => {
  t.mock.method(Date, 'now', () => Date.parse('2026-12-26T22:30:00Z'));
  const props = { city: cities.hurghada, sources: [{
    id: 'met', label: 'MET', color: '#fff',
    points: [{ time: '2027-01-04T10:00:00Z', temperature: 10 },
      { time: '2027-01-16T10:00:00Z', temperature: 14 }]
  }] };
  const body = await renderComponent('../src/lib/ForecastCharts.svelte', false, props, 'week2');
  for (let day = 3; day <= 20; day++) assert.match(body, new RegExp(`value="day${day}">Om ${day} dage`));
  for (const value of ['7', '14', '21', 'week2', 'week3']) assert.ok(body.includes(`value="${value}"`));
  const label = (date) => new Date(`${date}T12:00:00Z`).toLocaleDateString('da-DK', {
    timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short'
  });
  assert.ok(body.includes(`>I går (${label('2026-12-26')})</option>`));
  assert.ok(body.includes(`>I forgårs (${label('2026-12-25')})</option>`));
  assert.ok(body.includes(`>I morgen (${label('2026-12-28')})</option>`));
  assert.ok(body.includes(`>I overmorgen (${label('2026-12-29')})</option>`));
  for (const [day, date] of [
    [3, '2026-12-30'], [4, '2026-12-31'], [5, '2027-01-01'], [6, '2027-01-02'],
    [7, '2027-01-03'], [8, '2027-01-04'], [9, '2027-01-05'], [10, '2027-01-06']
  ]) {
    assert.ok(body.includes(`>Om ${day} dage (${label(date)})</option>`));
  }
  for (let day = 11; day <= 20; day++) {
    const date = `2027-01-${String(day - 4).padStart(2, '0')}`;
    assert.ok(body.includes(`>Om ${day} dage (${label(date)})</option>`));
  }
  const danish = await renderComponent('../src/lib/ForecastCharts.svelte', false, { ...props, city: cities.aarhus }, 'day5');
  assert.ok(danish.includes(`>Om 5 dage (${label('2026-12-31')})</option>`));
  const graph = body.match(/<svg[^>]*aria-label="Temperatur,[\s\S]*?<\/svg>/)?.[0];
  assert.ok(graph);
  assert.equal((graph.match(/class="gridline vertical\b/g) ?? []).length, 7);
  for (let day = 3; day <= 9; day++) assert.ok(graph.includes(label(`2027-01-0${day}`)));

  const empty = await renderComponent('../src/lib/ForecastCharts.svelte', false, { ...props, sources: [] }, 'week3');
  assert.match(empty, /Ingen prognosepunkter til grafen endnu/);
  for (let day = 10; day <= 16; day++) assert.ok(empty.includes(label(`2027-01-${day}`)));

  const future = await renderComponent('../src/lib/ForecastCharts.svelte', false, props, 'day8');
  assert.match(future, /Hele dagen i Africa\/Cairo/);
  assert.match(future, /MET:/);
  const day20 = await renderComponent('../src/lib/ForecastCharts.svelte', false, props, 'day20');
  assert.match(day20, /MET:[^<]*14\.0\s*°C/);
});

test('døgnakser viser alle dage og værdier i tidszoner med kvartersforskydning', async (t) => {
  t.mock.method(Date, 'now', () => Date.parse('2026-12-26T12:00:00Z'));
  const props = { city: { ...cities.aarhus, timeZone: 'Asia/Kathmandu' }, sources: [{
    id: 'met', label: 'MET', color: '#fff',
    points: [{ time: '2026-12-27T06:00:00Z', temperature: 10 },
      { time: '2027-01-03T06:00:00Z', temperature: 10 }]
  }] };
  for (const [selection, count] of [['7', 7], ['14', 14], ['21', 21], ['week2', 7]]) {
    const body = await renderComponent('../src/lib/ForecastCharts.svelte', false, props, selection);
    const graph = body.match(/<svg[^>]*aria-label="Temperatur,[\s\S]*?<\/svg>/)?.[0];
    assert.ok(graph, selection);
    assert.equal((graph.match(/class="gridline vertical\b/g) ?? []).length, count);
    assert.match(graph, /MET:[^<]*10\.0\s*°C/);
    if (count === 21) assert.match(graph, /min-width: 1970px/);
  }
});

test('kalenderuger har danske navne, lokale mandag-søndag-akser og tomme manglende dage', async (t) => {
  t.mock.method(Date, 'now', () => Date.parse('2026-12-25T12:00:00Z'));
  const props = { city: cities.aarhus, sources: [{
    id: 'met', label: 'MET', color: '#fff',
    points: [{ time: '2027-01-11T12:00:00Z', temperature: 10 }]
  }] };
  const body = await renderComponent('../src/lib/ForecastCharts.svelte', false, props, 'weekInThree');
  for (const [value, label] of [['weekThis', 'Denne uge'], ['weekNext', 'Næste uge'],
    ['weekInTwo', 'Om to uger'], ['weekInThree', 'Om tre uger']]) {
    assert.match(body, new RegExp(`value="${value}"[^>]*>${label}</option>`));
  }
  assert.match(body, /Kalenderuge fra mandag til søndag i Europe\/Copenhagen/);
  const graph = body.match(/<svg[^>]*aria-label="Temperatur,[\s\S]*?<\/svg>/)?.[0];
  assert.ok(graph);
  assert.equal((graph.match(/class="gridline vertical\b/g) ?? []).length, 7);
  for (let day = 11; day <= 17; day++) {
    const label = new Date(`2027-01-${day}T12:00:00Z`).toLocaleDateString('da-DK', {
      timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short'
    });
    assert.ok(graph.includes(label));
  }
  assert.match(graph, /MET:[^<]*10\.0\s*°C/);
});

test('Hurghada-siden undgår danske DMI-data og stationsnavigation', async () => {
  const data = load({ url: new URL('http://localhost/?city=hurghada') });
  const nav = await renderComponent('../src/lib/Navigation.svelte', false, {
    city: data.city, station: data.station, selectedStation: data.selectedStation
  });
  assert.match(nav, /Hurghada, Egypten/);
  assert.doesNotMatch(nav, /Vejrstationer|station=06072/);

  const body = await renderComponent('../src/routes/+page.svelte', true, { data });
  assert.match(body, /DMI’s observationsnet dækker ikke Hurghada, Egypten/);
  assert.equal((body.match(/id="weather-maps"/g) ?? []).length, 1);
  assert.doesNotMatch(body, /Observationer fra Ødum|DMI-station:|Klimakort fra DMI|Lufttrykskort/);
  assert.equal(data.city.timeZone, 'Africa/Cairo');
});

test('radaren viser de samme kort i udvikling og produktion', async () => {
  for (const dev of [true, false]) {
    const body = await renderComponent('../src/lib/RadarOverview.svelte', dev, { city });
    assert.equal(body.includes('image/gif/Radar/'), false);
    assert.ok(body.includes('class="radar-map'));
    assert.doesNotMatch(body, /radarkort og baggrundskortet er ikke tilgængelige i udviklingstilstand/);
    assert.match(body, /Der er endnu ikke arkiveret DMI-radarbilleder/);
    assert.match(body, /src="\/api\/nordic-radar"/);
    assert.match(body, /https:\/\/www\.yr\.no\/nb\/kart\/radar\/2-2624652/);
    assert.match(body, /“Nå” for observationer og korttidsfremskrivning eller “3 dager”/);
  }
});

test('timegrafen viser gemte prognoser, afvigelser og manglende historik', async (t) => {
  t.mock.method(Date, 'now', () => Date.parse('2026-12-19T14:30:00Z'));
  const time = '2026-12-19T13:00:00.000Z';
  const actual = { from: time, to: '2026-12-19T14:00:00.000Z', value: 3 };
  const props = {
    city, sources: [{ id: 'met', label: 'MET Norway', points: [{ time: '2026-12-19T14:00:00Z', temperature: 4 }] }],
    climate: { mean_temp: { data: { points: [actual] } } },
    historicalForecast: [{
      time, temperature: 5, precipitation: null, windSpeed: null,
      contributors: { temperature: { count: 1, source: 'met' } },
      sourceTimes: [{ source: 'met', savedAt: '2026-12-19T12:15:00Z', temperature: 5, precipitation: null, windSpeed: null }]
    }],
    forecastErrors: []
  };
  const body = await renderComponent('../src/lib/TodayTomorrow.svelte', false, props);
  assert.match(body, /<div class="combined-chart\b/);
  assert.doesNotMatch(body, /id="hourly-cards"|Vis flere detaljer|<details class="combined-chart/);
  assert.match(body, /href="#comparison-title"/);
  assert.match(body, /Temperatur, gemt prognose/);
  assert.match(body, /historical-temperature-line/);
  assert.match(body, /Enkelte kilder, gemt \(1\)/);
  assert.match(body, /afvigelse \+2\.0 °C/);
  assert.match(body, /gemt MET Norway:/);
  assert.match(body, /Kommuneværdi/);
  assert.match(body, /class="now-line\b/);
  const empty = await renderComponent('../src/lib/TodayTomorrow.svelte', false, { ...props, historicalForecast: [] });
  assert.match(empty, /Ingen gemte prognoser fra før dagens afsluttede timer/);
  const unavailable = await renderComponent('../src/lib/TodayTomorrow.svelte', false, {
    ...props, historicalForecast: [], historicalError: 'Historik utilgængelig'
  });
  assert.match(unavailable, /Gemte prognoser kunne ikke hentes: Historik utilgængelig/);
  const partial = await renderComponent('../src/lib/TodayTomorrow.svelte', false, {
    ...props, forecastErrors: ['Kilde utilgængelig']
  });
  assert.match(partial, /Nogle prognoser mangler \(1\)/);
  assert.match(partial, /href="#errors-title"/);
});

test('døgngrafen viser temperaturspænd, nedbør, risiko og frost grafisk uden at opfinde værdier', async () => {
  const days = [
    { key: 'a', title: 'Fra lør.', label: 'lør.', date: '26.12', minimum: 9, maximum: 10, precipitation: 0.4, probability: 70, frost: 0 },
    { key: 'b', title: 'Fra søn.', label: 'søn.', date: '27.12', minimum: -2, maximum: 3, precipitation: null, probability: null, frost: 40 }
  ];
  const body = await renderComponent('../src/lib/DailyRangeChart.svelte', false, { days, label: '21-dages prognose' });
  assert.equal((body.match(/class="range[\s"]/g) ?? []).length, 2);
  assert.equal((body.match(/class="rain[\s"]/g) ?? []).length, 1);
  assert.equal((body.match(/class="probability-point\b/g) ?? []).length, 1);
  assert.match(body, /class="probability[\s"]/);
  assert.match(body, /class="zero\b/);
  assert.match(body, /class="frost\b[^>]*>❄/);
  assert.match(body, /Fra søn\.: -2–3 °C · frostrisiko 40 %/);
  assert.doesNotMatch(body, /Fra søn\.[^<]*nedbør/);
  const temperatureOnly = await renderComponent('../src/lib/DailyRangeChart.svelte', false, {
    days: days.map(({ precipitation, probability, frost, ...day }) => day), label: 'Kommende dage'
  });
  assert.doesNotMatch(temperatureOnly, /class="(?:rain|probability|frost)[\s"]/);
  assert.match(temperatureOnly, /viewBox="0 0 \d+ 206"/);
});
