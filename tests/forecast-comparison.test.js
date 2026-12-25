import assert from 'node:assert/strict';
import test from 'node:test';
import { combineForecasts, compareHistoricalForecasts, compareModelRanges, compareModelTemperatures, createForecastSources, forecastAverageContribution, largeTemperatureDifferenceThreshold, largeWindDifferenceThreshold, makeAccuracyHighlights, makeForecastGraph, nearestForecastTime } from '../src/lib/forecast-comparison.js';

function accuracyFixture() {
  const start = Date.parse('2026-12-19T10:00:00Z');
  const now = start + 5 * 3_600_000;
  const points = (values) => values.map((value, index) => ({
    time: new Date(start + index * 3_600_000).toISOString(),
    savedAt: new Date(start - 3_600_000).toISOString(),
    temperature: value, precipitation: value
  }));
  const sources = [
    { id: 'yr', label: 'Yr', color: 'pink', points: points([2, 2, 2, 2, 0]) },
    { id: 'met', label: 'MET', color: 'blue', duplicateOf: ['yr'], points: points([2, 2, 2, 2, 0]) },
    { id: 'icon', label: 'ICON', color: 'orange', points: points([3, 3, 3, 3, 0]) },
    { id: 'dmi-observation', label: 'Station', includeInAverage: false, points: points([1, 1, 1, 1, 0]) },
    { id: 'dmi-municipality', label: 'Kommune', includeInAverage: false, points: points([3, 3, 3, 3, 0]) }
  ];
  const rawRows = () => combineForecasts(sources.map((source) => ({ ...source, duplicateOf: [] })), now, Infinity, start);
  return { sources, rawRows, now, start };
}

test('graph lines retain the original fetch and archive times', () => {
  const time = '2026-12-19T10:00:00Z';
  const fetchedAt = '2026-12-19T09:05:00Z';
  const savedAt = '2026-12-19T09:15:00Z';
  const sources = [
    { id: 'met', label: 'MET', points: [{ time, temperature: 2, precipitation: 1, retrievedAt: fetchedAt, savedAt }] },
    { id: 'dmi-observation', label: 'Station', includeInAverage: false, points: [{
      time, temperature: 3, precipitation: 0,
      metadata: { temperature: { fetchedAt }, precipitation: { fetchedAt } }
    }] }
  ];
  const rows = combineForecasts(sources, Date.parse(time), Infinity, Date.parse(time));
  const graph = makeForecastGraph(rows, sources, 'temperature');
  assert.equal(graph.lines.find((line) => line.id === 'met').points[0].retrievedAt, fetchedAt);
  assert.equal(graph.lines.find((line) => line.id === 'met').points[0].savedAt, savedAt);
  assert.equal(graph.lines.find((line) => line.id === 'dmi-observation').points[0].retrievedAt, fetchedAt);
  const precipitation = makeForecastGraph(rows, sources, 'precipitation');
  assert.equal(precipitation.lines.find((line) => line.id === 'dmi-observation').points[0].retrievedAt, fetchedAt);
});

test('fremhæver alle lige gode historiske prognoser, også visuelt skjulte dubletter', () => {
  const { sources, rawRows, now, start } = accuracyFixture();
  const comparison = compareHistoricalForecasts(rawRows(), sources, 'temperature', now - 1);
  assert.equal(comparison.reference.id, 'dmi-observation');
  assert.equal(comparison.count, 4);
  assert.deepEqual(comparison.winners.map(({ source }) => source.id), ['yr', 'met']);
  assert.equal(comparison.winners[0].error, 1);
  const graph = makeForecastGraph(combineForecasts(sources, now, Infinity, start), sources, 'temperature');
  const highlights = makeAccuracyHighlights(graph, comparison, rawRows(), 'temperature');
  assert.deepEqual(highlights.map(({ id }) => id), ['yr']);
  assert.equal(highlights[0].points.length, 4);
  assert.match(highlights[0].path, /^M.+ L/);
});

test('bruger kun fælles afsluttede timer og falder tilbage til kommunen ved utilstrækkelig station', () => {
  const { sources, rawRows, now } = accuracyFixture();
  sources.find((source) => source.id === 'dmi-observation').points.splice(2);
  sources.find((source) => source.id === 'icon').points[0].temperature = null;
  const comparison = compareHistoricalForecasts(rawRows(), sources, 'temperature', now);
  assert.equal(comparison.reference.id, 'dmi-municipality');
  assert.equal(comparison.count, 4);
  assert.equal(comparison.winners[0].source.id, 'icon');
  assert.equal(comparison.winners[0].error, 0);
});

test('uses Hurghada reanalysis when no DMI station or municipality reference is available', () => {
  const { sources, rawRows, now, start } = accuracyFixture();
  sources.splice(sources.findIndex((source) => source.id === 'dmi-observation'), 1);
  sources.splice(sources.findIndex((source) => source.id === 'dmi-municipality'), 1);
  sources.push({
    id: 'open-meteo-reanalysis', label: 'Open-Meteo IFS reanalysis', includeInAverage: false,
    points: Array.from({ length: 5 }, (_, index) => ({
      time: new Date(start + index * 3_600_000).toISOString(), temperature: 1
    }))
  });
  const comparison = compareHistoricalForecasts(rawRows(), sources, 'temperature', now - 1);
  assert.equal(comparison.reference.id, 'open-meteo-reanalysis');
  assert.equal(comparison.count, 4);
  assert.deepEqual(comparison.winners.map(({ source }) => source.id), ['yr', 'met']);
});

test('prefers airport observations on matching hours and falls back to reanalysis for sparse stations', () => {
  const { sources, rawRows, now, start } = accuracyFixture();
  sources.splice(sources.findIndex((source) => source.id === 'dmi-observation'), 1);
  sources.splice(sources.findIndex((source) => source.id === 'dmi-municipality'), 1);
  const points = Array.from({ length: 4 }, (_, index) => ({
    time: new Date(start + index * 3_600_000).toISOString(), temperature: 1
  }));
  sources.push({ id: 'noaa-ghcnh-hegn', includeInAverage: false, points: [...points,
    { time: new Date(start + 35 * 60_000).toISOString(), temperature: 7 }] });
  sources.push({ id: 'open-meteo-reanalysis', includeInAverage: false, points });
  const rows = rawRows();
  assert.ok(rows.some((row) => row.time === new Date(start + 35 * 60_000).toISOString() &&
    row.values['noaa-ghcnh-hegn'].temperature === 7));
  assert.equal(compareHistoricalForecasts(rows, sources, 'temperature', now).reference.id, 'noaa-ghcnh-hegn');
  sources.find((source) => source.id === 'noaa-ghcnh-hegn').points.splice(2, 2);
  assert.equal(compareHistoricalForecasts(rawRows(), sources, 'temperature', now).reference.id, 'open-meteo-reanalysis');
});

test('kræver mindst to prognoser og tre fælles timer og afviser for sene snapshots', () => {
  const { sources, rawRows, now } = accuracyFixture();
  sources.find((source) => source.id === 'icon').points.forEach((point) => { point.savedAt = point.time; });
  sources.find((source) => source.id === 'met').points.splice(2);
  assert.equal(compareHistoricalForecasts(rawRows(), sources, 'temperature', now), null);
});

test('fremhæver ikke kilder med forskellige tidspunkter uden tre fælles timer', () => {
  const { sources, rawRows, now } = accuracyFixture();
  sources.find((source) => source.id === 'yr').points.splice(0, 2);
  sources.find((source) => source.id === 'met').points.splice(3);
  sources.find((source) => source.id === 'icon').points.splice(3);
  assert.equal(compareHistoricalForecasts(rawRows(), sources, 'temperature', now), null);
});

test('udelader Yr og DMI fra sammenligning af nedbør med usikre intervaller', () => {
  const { sources, rawRows, now } = accuracyFixture();
  const comparison = compareHistoricalForecasts(rawRows(), sources, 'precipitation', now);
  assert.deepEqual(comparison.winners.map(({ source }) => source.id), ['met']);
  const graph = makeForecastGraph(combineForecasts(sources, now, Infinity, now - 5 * 3_600_000), sources, 'precipitation');
  assert.deepEqual(makeAccuracyHighlights(graph, comparison, rawRows(), 'precipitation').map(({ id }) => id), ['yr']);
});

test('kilderne matcher sammenligningsdiagrammet og udelader tomme kilder', () => {
  const points = [{ time: '2026-12-19T14:00:00Z' }];
  assert.deepEqual(createForecastSources(), []);
  assert.deepEqual(createForecastSources({
    yrForecast: points, metForecast: points, metModelForecast: points, iconForecast: points,
    dmiForecast: points, dmiModelForecast: points, knmiForecast: points, ukmoForecast: points, ecmwfForecast: points,
    ecmwfOpenDataForecast: points, dwdGlobalForecast: points, dwdAiconForecast: points, dwdEuForecast: points,
    dwdD2Forecast: points, dwdD2RucForecast: points, meteoFranceForecast: points,
    meteoFranceEuropeForecast: points, meteoFranceWorldForecast: points,
    chmiForecast: points, gfsForecast: points, gemForecast: points, jmaForecast: points, cmaForecast: points
  }), [
    { id: 'yr', label: 'Yr', color: '#f285a7', averageGroup: 'met-norway', points },
    { id: 'met', label: 'MET Norway', color: '#68c6ff', averageGroup: 'met-norway', points, duplicateOf: ['yr'] },
    { id: 'met-model', label: 'MET Nordic', color: '#6edcb5', averageGroup: 'met-norway', points, duplicateOf: ['yr', 'met'] },
    { id: 'icon', label: 'DWD ICON Seamless', color: '#ffb861', averageGroup: 'dwd', points },
    { id: 'dwd-global', label: 'DWD ICON Global', color: '#ff9861', averageGroup: 'dwd', points },
    { id: 'dwd-aicon', label: 'DWD AICON Global', color: '#ffd166', averageGroup: 'dwd', points },
    { id: 'dwd-eu', label: 'DWD ICON Europe', color: '#e58dff', averageGroup: 'dwd', points },
    { id: 'dwd-d2', label: 'DWD ICON-D2', color: '#f08080', averageGroup: 'dwd', points },
    { id: 'dwd-d2-ruc', label: 'DWD ICON-D2 RUC', color: '#c081d8', averageGroup: 'dwd', points, duplicateOf: ['dwd-d2'] },
    { id: 'dmi', label: 'DMI', color: '#b294ff', averageGroup: 'uwc-west', points },
    { id: 'dmi-model', label: 'DMI HARMONIE', color: '#e68cff', averageGroup: 'uwc-west', points, duplicateOf: ['dmi'] },
    { id: 'knmi', label: 'KNMI HARMONIE', color: '#f0d264', averageGroup: 'uwc-west', points },
    { id: 'ukmo', label: 'Met Office', color: '#ff806e', averageGroup: 'met-office', points },
    { id: 'ecmwf', label: 'ECMWF IFS HRES', color: '#c4f268', averageGroup: 'ecmwf', points },
    { id: 'ecmwf-open-data', label: 'ECMWF IFS Open Data', color: '#9bc34d', averageGroup: 'ecmwf', points },
    { id: 'meteofrance', label: 'Météo-France Seamless', color: '#51d1cf', averageGroup: 'meteofrance', points },
    { id: 'meteofrance-europe', label: 'Météo-France ARPEGE Europe', color: '#42a9b5', averageGroup: 'meteofrance', points },
    { id: 'meteofrance-world', label: 'Météo-France ARPEGE World', color: '#83d7c7', averageGroup: 'meteofrance', points },
    { id: 'chmi', label: 'CHMI ALADIN', color: '#f5a4ec', averageGroup: 'chmi', points },
    { id: 'gfs', label: 'NOAA GFS', color: '#8bb9ff', averageGroup: 'noaa', points },
    { id: 'gem', label: 'Canada GEM', color: '#ffa98f', averageGroup: 'canada', points },
    { id: 'jma', label: 'JMA GSM', color: '#d3b9f5', averageGroup: 'jma', points },
    { id: 'cma', label: 'CMA GRAPES Global', color: '#efb0da', averageGroup: 'cma', points }
  ]);
  assert.deepEqual(createForecastSources({ metForecast: [], iconForecast: points }).map(({ id }) => id), ['icon']);
  assert.deepEqual(createForecastSources({ bbcForecast: points }), [
    {
      id: 'bbc', label: 'BBC Weather', color: '#ffe2a0', points, includeInAverage: false,
      includeInHistoricalComparison: true,
      averageExclusionReason: 'BBCs prognosemetadata angiver ikke den underliggende model eller leverandør, så uafhængighed fra andre kilder kan ikke bekræftes.'
    }
  ]);
});

test('viser BBC-prognosen, men tæller den ikke som en uafhængig gennemsnitsstemme', () => {
  const time = '2026-12-19T14:00:00Z';
  const sources = createForecastSources({
    yrForecast: [{ time, temperature: 2 }],
    iconForecast: [{ time, temperature: 4 }],
    bbcForecast: [{ time, temperature: 100 }]
  });
  const [row] = combineForecasts(sources, Date.parse(time));
  const contribution = forecastAverageContribution(sources, row, 'temperature');
  const graph = makeForecastGraph([row], sources, 'temperature');

  assert.equal(row.values.bbc.temperature, 100);
  assert.equal(row.average.temperature, 3);
  assert.equal(contribution.count, 2);
  assert.equal(contribution.value, 3);
  assert.equal(graph.lines.find((line) => line.id === 'bbc').points[0].value, 100);
  assert.equal(sources.find((source) => source.id === 'bbc').includeInAverage, false);
  assert.match(sources.find((source) => source.id === 'bbc').averageExclusionReason, /uafhængighed/);
});

test('BBC kan fortsat indgå som selvstændig kilde i historisk præcision', () => {
  const start = Date.parse('2026-12-19T10:00:00Z');
  const times = Array.from({ length: 4 }, (_, index) => new Date(start + index * 3_600_000).toISOString());
  const forecastPoints = (temperature) => times.map((time) => ({
    time, temperature, savedAt: new Date(Date.parse(time) - 3_600_000).toISOString()
  }));
  const sources = [
    ...createForecastSources({
      yrForecast: forecastPoints(3),
      iconForecast: forecastPoints(4),
      bbcForecast: forecastPoints(2)
    }),
    { id: 'dmi-observation', includeInAverage: false, points: times.map((time) => ({ time, temperature: 2 })) }
  ];
  const rows = combineForecasts(sources, start + 5 * 3_600_000, Infinity, start);
  const comparison = compareHistoricalForecasts(rows, sources, 'temperature', start + 5 * 3_600_000);

  assert.deepEqual(comparison.winners.map(({ source }) => source.id), ['bbc']);
});

test('grupperer samme leverandørs modelvarianter til ét gennemsnitsbidrag', () => {
  const time = '2026-12-19T14:00:00Z';
  const sources = createForecastSources({
    dwdGlobalForecast: [{ time, temperature: 2 }],
    dwdEuForecast: [{ time, temperature: 10 }],
    ukmoForecast: [{ time, temperature: 14 }]
  });

  const [row] = combineForecasts(sources, Date.parse(time));
  assert.equal(row.average.temperature, 10);
});

test('GEFS ensemble and deterministic GFS count as one NOAA provider group', () => {
  const time = '2026-12-19T14:00:00Z';
  const sources = createForecastSources({
    gfsForecast: [{ time, temperature: 10 }],
    gefsEnsembleForecast: [{ time, temperature: 14 }],
    iconForecast: [{ time, temperature: 20 }]
  });
  const [row] = combineForecasts(sources, Date.parse(time), Date.parse(time) + 3_600_000, Date.parse(time));
  assert.equal(row.average.temperature, 16);
  assert.equal(sources.find((source) => source.id === 'gefs-ensemble').averageGroup, 'noaa');
});

test('modeltemperaturbånd sammenligner kun samtidige individuelle kilder og markerer mindst 3 °C', () => {
  const start = Date.parse('2026-12-19T14:00:00Z');
  const rows = [
    { time: new Date(start).toISOString(), values: { yr: { temperature: 2 }, icon: { temperature: 5 }, bbc: { temperature: 40 }, 'gefs-ensemble': { temperature: 20 }, 'dmi-observation': { temperature: 0 } } },
    { time: new Date(start + 3_600_000).toISOString(), values: { yr: { temperature: 4 }, icon: { temperature: 6 }, bbc: { temperature: 40 }, 'gefs-ensemble': { temperature: 20 } } },
    { time: new Date(start + 2 * 3_600_000).toISOString(), values: { yr: { temperature: 4 } } },
    { time: new Date(start + 3 * 3_600_000).toISOString(), values: { yr: { temperature: 3 }, icon: { temperature: 3 } } }
  ];
  const sources = [
    { id: 'yr', label: 'Yr' }, { id: 'icon', label: 'ICON' },
    { id: 'bbc', label: 'BBC', includeInAverage: false },
    { id: 'gefs-ensemble', label: 'GEFS' },
    { id: 'dmi-observation', label: 'Observation', includeInAverage: false }
  ];
  const comparison = compareModelTemperatures(rows, sources, { start, end: start + 4 * 3_600_000 });

  assert.equal(largeTemperatureDifferenceThreshold, 3);
  assert.deepEqual(comparison.points.map(({ count, low, high, largeDifference }) =>
    ({ count, low, high, largeDifference })), [
    { count: 2, low: 2, high: 5, largeDifference: true },
    { count: 2, low: 4, high: 6, largeDifference: false },
    { count: 2, low: 3, high: 3, largeDifference: false }
  ]);
  assert.deepEqual(comparison.segments.map((segment) => segment.length), [2]);
  assert.equal(comparison.largeDifferenceSegments.length, 0);
  const graph = makeForecastGraph(rows.map((row) => ({ ...row, average: { temperature: null } })),
    sources, 'temperature', { start, end: start + 4 * 3_600_000 }, { modelRanges: comparison });
  assert.equal(graph.rangePaths.length, 1);
  assert.equal(graph.largeRangePaths.length, 0);
});

test('vindspænd kræver verificerede Open-Meteo m/s-modelkilder og bruger egen 5 m/s tærskel', () => {
  const time = '2026-12-19T14:00:00Z';
  const start = Date.parse(time);
  const sources = [
    { id: 'icon', label: 'ICON' },
    { id: 'ecmwf', label: 'ECMWF' },
    { id: 'dmi-model', label: 'DMI HARMONIE' },
    { id: 'yr', label: 'Yr' },
    { id: 'met', label: 'MET Norway' },
    { id: 'dmi', label: 'DMI' },
    { id: 'bbc', label: 'BBC', includeInAverage: false },
    { id: 'gefs-ensemble', label: 'GEFS' },
    { id: 'dmi-observation', label: 'Måling', includeInAverage: false }
  ];
  const rows = [{
    time,
    values: {
      icon: { windSpeed: 1 }, ecmwf: { windSpeed: 6 }, 'dmi-model': { windSpeed: 3 },
      yr: { windSpeed: 80 }, met: { windSpeed: 90 }, dmi: { windSpeed: 100 },
      bbc: { windSpeed: 200 }, 'gefs-ensemble': { windSpeed: 300 }, 'dmi-observation': { windSpeed: 400 }
    },
    average: { windSpeed: null }
  }];
  const comparison = compareModelRanges(rows, sources, 'windSpeed',
    { start, end: start + 3_600_000 });

  assert.equal(largeWindDifferenceThreshold, 5);
  assert.deepEqual(comparison.points[0].values.map(({ id }) => id), ['icon', 'ecmwf', 'dmi-model']);
  assert.equal(comparison.points[0].count, 3);
  assert.equal(comparison.points[0].difference, 5);
  assert.equal(comparison.points[0].largeDifference, true);
  assert.equal(compareModelRanges(rows, sources, 'precipitation',
    { start, end: start + 3_600_000 }).points.length, 0);
  const graph = makeForecastGraph(rows, sources, 'windSpeed',
    { start, end: start + 3_600_000 }, { modelRanges: comparison });
  assert.equal(graph.rangeMarkers[0].difference, 5);
});

test('tæller nul som en værdi, mangler som intet datapunkt og fjerner identiske kildedubletter', () => {
  const time = '2026-12-19T14:00:00Z';
  const sources = [
    { id: 'yr', label: 'Yr' },
    { id: 'met', label: 'MET', duplicateOf: ['yr'] },
    { id: 'icon', label: 'ICON' }
  ];
  const [point] = compareModelTemperatures([{
    time,
    values: { yr: { temperature: 0 }, met: { temperature: 0 }, icon: { temperature: 4 } }
  }], sources, { start: Date.parse(time), end: Date.parse(time) + 3_600_000 }).points;

  assert.equal(point.low, 0);
  assert.equal(point.high, 4);
  assert.equal(point.count, 2);
  assert.deepEqual(point.values.map(({ id }) => id), ['yr', 'icon']);
  assert.equal(compareModelTemperatures([{
    time,
    values: { yr: { temperature: 0 }, met: { temperature: null } }
  }], sources, { start: Date.parse(time), end: Date.parse(time) + 3_600_000 }).points.length, 0);
});

test('fælles tidsvalg matcher nærmeste faktiske tidspunkt uden interpolation', () => {
  const start = Date.parse('2026-12-19T14:00:00Z');
  const rows = [
    { time: new Date(start).toISOString() },
    { time: new Date(start + 2 * 3_600_000).toISOString() }
  ];
  const domain = { start, end: start + 3 * 3_600_000 };
  assert.equal(nearestForecastTime(rows, 60 + 900 / 3, domain), rows[0].time);
  assert.equal(nearestForecastTime(rows, 60 + 2 * 900 / 3, domain), rows[1].time);
  assert.equal(nearestForecastTime(rows, Number.NaN, domain), null);
});

test('valgfri slutning er eksklusiv og standardvinduet er stadig 24 timer', () => {
  const now = Date.parse('2026-12-19T14:30:00Z');
  const sources = [{ id: 'met', points: [
    { time: '2026-12-19T14:00:00Z' }, { time: '2026-12-20T13:00:00Z' },
    { time: '2026-12-20T14:00:00Z' }, { time: '2026-12-21T14:00:00Z' }
  ] }];
  assert.equal(combineForecasts(sources, now).length, 2);
  assert.equal(combineForecasts(sources, now, Date.parse('2026-12-20T14:00:00Z')).length, 2);
  assert.equal(combineForecasts(sources, now, Infinity).length, 4);
});

test('sammenligner samme time og beregner kun gennemsnit af mindst to værdier', () => {
  const now = Date.parse('2026-12-19T14:30:00Z');
  const sources = [
    { id: 'met', label: 'MET', color: '#fff', points: [
      { time: '2026-12-19T14:00:00Z', temperature: 4, precipitation: 0, windSpeed: 3 },
      { time: '2026-12-19T15:00:00Z', temperature: 6, precipitation: null }
    ] },
    { id: 'icon', label: 'ICON', color: '#f00', points: [
      { time: '2026-12-19T14:00:00.000Z', temperature: 6, precipitation: 2, windSpeed: null },
      { time: '2026-12-19T15:00:00Z', temperature: null, precipitation: 1 },
      { time: '2026-12-19T15:30:00Z', temperature: 100 },
      { time: '2026-12-20T14:00:00Z', temperature: 100 }
    ] }
  ];
  const rows = combineForecasts(sources, now);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].average.temperature, 5);
  assert.equal(rows[0].average.precipitation, 1);
  assert.equal(rows[0].average.windSpeed, null);
  assert.equal(rows[1].average.temperature, null);
  assert.equal(rows[1].average.precipitation, null);
});

test('inddrager DMI når tre prognoser har værdier for samme time', () => {
  const sources = [
    { id: 'met', points: [{ time: '2026-12-19T14:00:00Z', temperature: 3, precipitation: 0 }] },
    { id: 'icon', points: [{ time: '2026-12-19T14:00:00Z', temperature: 6, precipitation: 1 }] },
    { id: 'dmi', points: [{ time: '2026-12-19T14:00:00Z', temperature: 9, precipitation: null }] }
  ];
  const [row] = combineForecasts(sources, Date.parse('2026-12-19T14:30:00Z'));
  assert.equal(row.average.temperature, 6);
  assert.equal(row.average.precipitation, 0.5);
  assert.equal(row.values.dmi.temperature, 9);
});

test('viser målinger uden at medregne dem i prognosegennemsnittet', () => {
  const time = '2026-12-19T14:00:00Z';
  const sources = [
    { id: 'met', points: [{ time, temperature: 4 }] },
    { id: 'icon', points: [{ time, temperature: 8 }] },
    { id: 'station', includeInAverage: false, points: [{ time, temperature: 15 }] },
    { id: 'municipality', includeInAverage: false, points: [{ time, temperature: 12 }] }
  ];
  const [row] = combineForecasts(sources, Date.parse(time));
  assert.equal(row.average.temperature, 6);
  assert.equal(row.values.station.temperature, 15);
  assert.equal(row.values.municipality.temperature, 12);
  assert.equal(combineForecasts(sources.slice(2), Date.parse(time))[0].average.temperature, null);
});

test('skjuler kun identiske værdier fra relaterede kilder ved samme tidspunkt og variabel', () => {
  const sources = [
    { id: 'met', points: [{ time: '2026-12-19T14:00:00Z', temperature: 4, precipitation: 0 }] },
    { id: 'icon', points: [{ time: '2026-12-19T14:00:00Z', temperature: 10 }] },
    { id: 'dmi', points: [{ time: '2026-12-19T14:00:00Z', temperature: 4, precipitation: 1 }] },
    { id: 'dmi-open', duplicateOf: ['dmi'], points: [
      { time: '2026-12-19T14:00:00Z', temperature: 4, precipitation: 2 },
      { time: '2026-12-19T15:00:00Z', temperature: 7 }
    ] }
  ];
  const [first, second] = combineForecasts(sources, Date.parse('2026-12-19T14:30:00Z'));
  assert.equal(first.values['dmi-open'].temperature, null);
  assert.equal(first.values['dmi-open'].precipitation, 2);
  assert.equal(first.average.temperature, 6);
  assert.equal(first.average.precipitation, 1);
  assert.equal(second.values['dmi-open'].temperature, 7);
  assert.equal(second.average.temperature, null);
});

test('inddrager fallback når den tilhørende primære kilde mangler', () => {
  const sources = [
    { id: 'met', points: [{ time: '2026-12-19T14:00:00Z', temperature: 3 }] },
    { id: 'dmi-open', duplicateOf: ['dmi'], points: [{ time: '2026-12-19T14:00:00Z', temperature: 9 }] }
  ];
  const [row] = combineForecasts(sources, Date.parse('2026-12-19T14:00:00Z'));
  assert.equal(row.values['dmi-open'].temperature, 9);
  assert.equal(row.average.temperature, 6);
});

test('undgår gentagelser mellem Yr, MET Norway og MET Nordic', () => {
  const time = '2026-12-19T14:00:00Z';
  const sources = [
    { id: 'yr', points: [{ time, temperature: 5, precipitation: 2 }] },
    { id: 'met', duplicateOf: ['yr'], points: [{ time, temperature: 5, precipitation: 3 }] },
    { id: 'met-model', duplicateOf: ['yr', 'met'], points: [{ time, temperature: 5, precipitation: 3 }] },
    { id: 'icon', points: [{ time, temperature: 8, precipitation: 4 }] }
  ];
  const [row] = combineForecasts(sources, Date.parse(time));
  assert.equal(row.values.met.temperature, null);
  assert.equal(row.values['met-model'].temperature, null);
  assert.equal(row.values.met.precipitation, 3);
  assert.equal(row.values['met-model'].precipitation, null);
  assert.equal(row.average.temperature, 6.5);
  assert.equal(row.average.precipitation, 3);
});

test('tegner ikke linjer hen over manglende prognosepunkter', () => {
  const sources = [{ id: 'met', label: 'MET', color: '#fff', points: [
    { time: '2026-12-19T14:00:00Z', temperature: 1 },
    { time: '2026-12-19T15:00:00Z', temperature: null },
    { time: '2026-12-19T16:00:00Z', temperature: 3 }
  ] }];
  const rows = combineForecasts(sources, Date.parse('2026-12-19T14:15:00Z'));
  const graph = makeForecastGraph(rows, sources, 'temperature');
  assert.equal(graph.lines[0].points.length, 2);
  assert.match(graph.lines[0].path, /^M[^M]+ M/);
  assert.equal(graph.lines[1].points.length, 0);
  assert.equal(makeForecastGraph(rows, sources, 'cloudCover'), null);
});

test('viser stationsmålinger hvert tiende minut uden at afbryde timeprognoser eller ændre gennemsnittet', () => {
  const time = Date.parse('2026-12-19T14:00:00Z');
  const sources = [
    { id: 'met', points: [{ time: new Date(time).toISOString(), temperature: 1 },
      { time: new Date(time + 3_600_000).toISOString(), temperature: 3 }] },
    { id: 'icon', points: [{ time: new Date(time).toISOString(), temperature: 3 },
      { time: new Date(time + 3_600_000).toISOString(), temperature: 5 }] },
    { id: 'dmi-observation', includeInAverage: false, points: [
      { time: new Date(time).toISOString(), temperature: 2 },
      { time: new Date(time + 600_000).toISOString(), temperature: 2.5 },
      { time: new Date(time + 3_600_000).toISOString(), temperature: 4 }
    ] }
  ];
  const rows = combineForecasts(sources, time, time + 2 * 3_600_000, time);
  assert.equal(rows.length, 3);
  assert.equal(rows[1].values['dmi-observation'].temperature, 2.5);
  assert.equal(rows[1].average.temperature, null);
  assert.equal(rows[0].average.temperature, 2);
  const graph = makeForecastGraph(rows, sources, 'temperature');
  assert.match(graph.lines.find((line) => line.id === 'met').path, /^M[^M]* L/);
  assert.match(graph.lines.find((line) => line.id === 'average').path, /^M[^M]* L/);
  assert.equal(graph.lines.find((line) => line.id === 'dmi-observation').points.length, 3);
});

test('placerer tidspunkter efter den faktiske tidsafstand', () => {
  const sources = [{ id: 'met', label: 'MET', color: '#fff', points: [
    { time: '2026-12-19T14:00:00Z', temperature: 1 },
    { time: '2026-12-19T15:00:00Z', temperature: 2 },
    { time: '2026-12-19T18:00:00Z', temperature: 3 }
  ] }];
  const rows = combineForecasts(sources, Date.parse('2026-12-19T14:00:00Z'));
  const graph = makeForecastGraph(rows, sources, 'temperature');
  assert.equal(graph.lines[0].points[1].x, 285);
  assert.match(graph.lines[0].path, /^M[^M]+ M/);
});

test('et fast tidsvindue holder nu i midten selv ved manglende historik', () => {
  const now = Date.parse('2026-12-19T14:00:00Z');
  const sources = [{ id: 'met', label: 'MET', color: '#fff', points: [
    { time: '2026-12-19T12:00:00Z', temperature: 1 },
    { time: '2026-12-19T14:00:00Z', temperature: 2 },
    { time: '2026-12-19T20:00:00Z', temperature: 3 }
  ] }];
  const start = now - 12 * 3_600_000;
  const end = now + 12 * 3_600_000;
  const rows = combineForecasts(sources, now, end, start);
  const graph = makeForecastGraph(rows, sources, 'temperature', { start, end });
  assert.equal(rows.length, 3);
  assert.equal(graph.lines[0].points[1].x, 510);
  assert.equal(graph.lines[0].points[0].x, 435);
});

test('timegrafen tegner hele timer i hele tidsvinduet, også uden datapunkter', () => {
  const start = Date.parse('2026-12-19T02:30:00Z');
  const end = start + 24 * 3_600_000;
  const sources = [{ id: 'met', label: 'MET', color: '#fff', points: [
    { time: '2026-12-19T12:00:00Z', temperature: 1 },
    { time: '2026-12-19T15:00:00Z', temperature: 2 }
  ] }];
  const rows = combineForecasts(sources, start, end, start);
  const graph = makeForecastGraph(rows, sources, 'temperature', { start, end, hourlyTicks: true });
  assert.equal(graph.timeTicks.length, 24);
  assert.equal(graph.timeTicks[0].time, '2026-12-19T03:00:00.000Z');
  assert.equal(graph.timeTicks.at(-1).time, '2026-12-20T02:00:00.000Z');
  assert.equal(graph.timeTicks[9].x, graph.lines[0].points[0].x);
  assert.equal(graph.lines[0].points.length, 2);
});

test('timemarkeringer bevarer begge timer ved skift fra sommertid', () => {
  const start = Date.parse('2026-10-24T22:00:00Z');
  const end = Date.parse('2026-10-25T23:00:00Z');
  const sources = [{ id: 'met', points: [{ time: '2026-10-25T00:00:00Z', temperature: 1 }] }];
  const rows = combineForecasts(sources, start, end, start);
  const graph = makeForecastGraph(rows, sources, 'temperature', { start, end, hourlyTicks: true });
  const hours = graph.timeTicks.map(({ time }) => new Date(time).toLocaleString('da-DK', {
    timeZone: 'Europe/Copenhagen', hour: '2-digit', hourCycle: 'h23'
  }));
  assert.equal(hours.length, 25);
  assert.deepEqual(hours.slice(1, 4), ['01', '02', '02']);
});
