import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';
import { createForecastSources } from '../src/lib/forecast-comparison.js';
import {
  cloudSymbol, createMeteogramPointer, dayDomain, localDate, meteogramIssuedAt, meteogramPoints,
  meteogramPrecipitationIntervals, meteogramSources,
  nearestMeteogramTime, normalizeMeteogramPoint, seriesPath, sunEvents
} from '../src/lib/single-model-meteogram.js';

const zone = 'Europe/Copenhagen';
const point = (time, extra = {}) => ({ time, ...extra });

test('local days include both DST transitions and reject malformed dates', () => {
  assert.equal((dayDomain('2026-03-29', zone).end - dayDomain('2026-03-29', zone).start) / 3_600_000, 23);
  const autumn = dayDomain('2026-10-25', zone);
  assert.equal((autumn.end - autumn.start) / 3_600_000, 25);
  assert.equal(localDate(autumn.start, zone), '2026-10-25');
  assert.equal(dayDomain('2026-02-30', zone), null);
});

test('source availability and fields follow their actual provenance', () => {
  const time = '2026-10-25T00:00:00Z';
  const data = { temperature: 0, precipitation: 0, windSpeed: 2, windGust: 3, windDirection: 45, cloudCover: 10 };
  const sources = createForecastSources({
    yrForecast: [point(time, data)], metForecast: [point(time, data)],
    iconForecast: [point(time, data)], dmiForecast: [point(time, data)], bbcForecast: [point(time, data)]
  });
  assert.deepEqual(meteogramSources(sources).map((source) => source.id), ['yr', 'met', 'icon', 'dmi', 'bbc']);
  const met = normalizeMeteogramPoint('met', point(time, data));
  assert.equal(met.precipitation, 0);
  assert.equal(met.windDirection, 45);
  assert.equal(met.retrievedAt, null);
  for (const id of ['yr', 'dmi', 'bbc']) assert.equal(normalizeMeteogramPoint(id, point(time, data)).precipitation, null);
  assert.equal(normalizeMeteogramPoint('dmi', point(time, data)).windGust, null);
  assert.equal(normalizeMeteogramPoint('bbc', point(time, data)).windGust, 3);
  assert.equal(normalizeMeteogramPoint('icon', point(time, data)).windDirection, null);
  assert.equal(normalizeMeteogramPoint('icon', point(time, data)).windGust, null);
  assert.equal(normalizeMeteogramPoint('met', point(time, { precipitation: -1, cloudCover: 101 })), null);
  assert.equal(normalizeMeteogramPoint('met', point('2026-10-25T02:00:00', data)), null);
  assert.equal(normalizeMeteogramPoint('icon', point(time, { temperature: 1, retrievedAt: '2026-10-24T11:00:00Z' })).retrievedAt, '2026-10-24T11:00:00Z');
  assert.equal(normalizeMeteogramPoint('met', point(time, { temperature: 1, retrievedAt: 'bad' })).retrievedAt, null);
});

test('points preserve gaps, repeated DST hours, and discard ambiguous duplicates', () => {
  const domain = dayDomain('2026-10-25', zone);
  const source = { id: 'met', points: [
    point('2026-10-25T00:00:00Z', { temperature: 1 }),
    point('2026-10-25T01:00:00Z', { temperature: 2 }),
    point('2026-10-25T03:00:00Z', { temperature: 3 }),
    point('2026-10-25T04:00:00Z', { temperature: 4 }),
    point('2026-10-25T04:00:00Z', { temperature: 5 })
  ] };
  const points = meteogramPoints(source, domain);
  assert.equal(points.length, 3);
  assert.equal(seriesPath(points, 'temperature', (x) => x, (y) => y).split('M').length, 3);
  assert.notEqual(points[0].time, points[1].time);
});

test('sun events use verified Yr data and must belong to selected local day', () => {
  const domain = dayDomain('2026-10-25', zone);
  const celestial = { days: [{ date: '2026-10-25', sun: {
    sunrise: '2026-10-25T06:00:00Z',
    sunset: { time: '2026-10-25T16:00:00Z', retrievedAt: '2026-10-24T12:00:00Z' }
  } }] };
  assert.deepEqual(sunEvents(celestial, '2026-10-25', zone, domain).map((event) => event.key), ['sunrise', 'sunset']);
  celestial.days[0].sun.sunrise = '2026-10-24T06:00:00Z';
  assert.equal(sunEvents(celestial, '2026-10-25', zone, domain).length, 1);
  assert.deepEqual(sunEvents({ days: 'invalid' }, '2026-10-25', zone, domain), []);
});

test('pointer picks nearest actual instant on the scaled, scrolled chart, including DST repetition', () => {
  const domain = dayDomain('2026-10-25', zone);
  const points = [0, 1, 3].map((hour) => ({ time: domain.start + hour * 3_600_000 }));
  const rect = { left: -100, width: 580 };
  const coordinate = (hour) => rect.left + (70 + hour / 25 * 1060) * rect.width / 1160;
  assert.equal(nearestMeteogramTime(points, domain, rect, coordinate(0.7)), points[1].time);
  assert.equal(nearestMeteogramTime(points, domain, rect, coordinate(2)), points[1].time);
  assert.equal(nearestMeteogramTime(points, domain, rect, coordinate(24)), points[2].time);
  assert.equal(nearestMeteogramTime([], domain, rect, coordinate(0)), null);
  assert.equal(nearestMeteogramTime(points, domain, { left: 0, width: 0 }, 1), null);
});

test('mouse hover and taps select; drag, scroll cancellation and secondary pointers do not', () => {
  const pointer = createMeteogramPointer();
  const domain = { start: 0, end: 100 };
  const points = [{ time: 10 }, { time: 80 }];
  const rect = { left: 0, width: 1160 };
  const event = (overrides = {}) => ({
    pointerId: 1, pointerType: 'mouse', isPrimary: true, button: 0, buttons: 0,
    clientX: 918, clientY: 10, ...overrides
  });
  assert.equal(pointer.move(event(), points, domain, rect), 80);
  pointer.down(event({ pointerType: 'touch' }));
  assert.equal(pointer.up(event({ pointerType: 'touch' }), points, domain, rect), 80);
  pointer.down(event());
  assert.equal(pointer.move(event({ clientX: 940, buttons: 1 }), points, domain, rect), null);
  assert.equal(pointer.up(event(), points, domain, rect), null);
  pointer.down(event({ pointerType: 'touch' }));
  pointer.cancel(event({ pointerType: 'touch' }));
  assert.equal(pointer.up(event({ pointerType: 'touch' }), points, domain, rect), null);
  pointer.down(event());
  pointer.down(event({ pointerId: 2, isPrimary: false }));
  assert.equal(pointer.up(event(), points, domain, rect), null);
  pointer.down(event({ button: 2 }));
  assert.equal(pointer.up(event(), points, domain, rect), null);
});

test('cloud symbols distinguish clear, partial and overcast without inventing missing cloud cover', () => {
  assert.deepEqual([0, 10, 40, 70, 100].map(cloudSymbol), ['○', '◔', '◑', '◕', '●']);
  for (const invalid of [null, undefined, -1, 101, NaN]) assert.equal(cloudSymbol(invalid), null);
});

test('only valid MET issue timestamps are accepted as forecast updates', () => {
  const timestamp = '2026-10-24T11:00:00Z';
  assert.equal(meteogramIssuedAt({ id: 'met', issuedAt: timestamp }), timestamp);
  assert.equal(meteogramIssuedAt({ id: 'met', issuedAt: '2026-10-24T13:00:00+02:00' }), '2026-10-24T13:00:00+02:00');
  for (const invalid of [null, 'bad', '2026-02-30T11:00:00Z', '2026-10-24T11:00:00', '2026-10-24T11:00:00-00:00']) {
    assert.equal(meteogramIssuedAt({ id: 'met', issuedAt: invalid }), null);
  }
  assert.equal(meteogramIssuedAt({ id: 'bbc', issuedAt: timestamp }), null);
});

test('precipitation distinguishes zero, null, absent and unsupported intervals on DST days', () => {
  const hour = 3_600_000;
  for (const [date, count] of [['2026-03-29', 23], ['2026-10-25', 25]]) {
    const domain = dayDomain(date, zone);
    const at = (hours, data) => point(new Date(domain.start + hours * hour).toISOString(), data);
    const source = { id: 'met', points: [
      at(1, { precipitation: null }), at(2, { precipitation: 0 }), at(4, { precipitation: 1.5 })
    ] };
    const coverage = meteogramPrecipitationIntervals(source, domain);
    assert.deepEqual(coverage.known.map(({ start, end, value }) =>
      [(start - domain.start) / hour, (end - domain.start) / hour, value]), [[2, 3, 0], [4, 5, 1.5]]);
    assert.deepEqual(coverage.missing.map(({ start, end }) =>
      [(start - domain.start) / hour, (end - domain.start) / hour]), [[0, 2], [3, 4], [5, count]]);
    const unsupported = meteogramPrecipitationIntervals({ ...source, id: 'yr' }, domain);
    assert.deepEqual(unsupported.known, []);
    assert.deepEqual(unsupported.missing, [domain]);
    const full = { id: 'met', points: Array.from({ length: count }, (_, index) => at(index, { precipitation: 0 })) };
    assert.deepEqual(meteogramPrecipitationIntervals(full, domain).missing, []);
  }
});

test('precipitation clips actual hourly intervals at half-hour local day boundaries', () => {
  const hour = 3_600_000;
  const domain = dayDomain('2026-05-01', 'Asia/Kolkata');
  const first = Math.floor(domain.start / hour) * hour;
  const points = Array.from({ length: 25 }, (_, index) =>
    point(new Date(first + index * hour).toISOString(), { precipitation: index === 0 ? 2 : 0 }));
  const coverage = meteogramPrecipitationIntervals({ id: 'met', points }, domain);
  assert.equal(coverage.known.length, 25);
  assert.deepEqual(coverage.missing, []);
  assert.deepEqual(coverage.known[0], {
    start: domain.start, end: first + hour, from: first, to: first + hour, value: 2
  });
  assert.equal(coverage.known.at(-1).end, domain.end);
  assert.equal(coverage.known.at(-1).to - domain.end, hour / 2);
  points.splice(3, 1);
  assert.deepEqual(meteogramPrecipitationIntervals({ id: 'met', points }, domain).missing,
    [{ start: first + 3 * hour, end: first + 4 * hour }]);
});

test('component renders source selector, accessible controls and unknown fetch time', async () => {
  const source = await readFile(new URL('../src/lib/SingleModelMeteogram.svelte', import.meta.url), 'utf8');
  let code = compile(source, { generate: 'server', filename: 'SingleModelMeteogram.svelte' }).js.code;
  code = code.replace(/from '(\.\/[^']+\.js)'/g, (_, specifier) =>
    `from '${new URL(specifier, new URL('../src/lib/SingleModelMeteogram.svelte', import.meta.url)).href}'`);
  code = code.replace(/from '(svelte(?:\/[^']+)?)'/g, (_, specifier) => `from '${import.meta.resolve(specifier)}'`);
  const { default: Component } = await import(`data:text/javascript,${encodeURIComponent(code)}`);
  const body = render(Component, { props: {
    city: { name: 'Aarhus', timeZone: zone }, selectedDate: '2026-10-25',
    sources: createForecastSources({ bbcForecast: [point('2026-10-25T00:00:00Z', { temperature: 0 })] })
  } }).body;
  assert.match(body, /id="single-model-meteogram"/);
  assert.match(body, /BBC Weather/);
  assert.match(body, /Hentet:[\s\S]*ukendt/);
  assert.match(body, /type="range"/);
  assert.match(body, /Nedbør næste time <strong>—/);
  assert.match(body, /Vindpile peger med vinden/);
  assert.equal((body.match(/class="rain-missing(?:\s|")/g) ?? []).length, 1);
  const empty = render(Component, { props: {
    city: { name: 'Aarhus', timeZone: zone }, selectedDate: '2026-10-26',
    sources: createForecastSources({ bbcForecast: [point('2026-10-25T00:00:00Z', { temperature: 0 })] })
  } }).body;
  assert.match(empty, /Ingen anvendelige værdier/);
  assert.doesNotMatch(empty, /type="range"/);
  const missingProps = { city: { timeZone: zone }, selectedDate: '2026-10-25', sources: [] };
  const loadingBody = render(Component, { props: { ...missingProps, loading: true } }).body;
  assert.match(loadingBody, /Henter prognoser …/);
  assert.doesNotMatch(loadingBody, /Ingen anvendelige prognosekilder/);
  const unavailableBody = render(Component, { props: missingProps }).body;
  assert.match(unavailableBody, /Ingen anvendelige prognosekilder/);

  const metBody = render(Component, { props: {
    city: { name: 'Aarhus', timeZone: zone }, selectedDate: '2026-10-25', loading: true,
    sources: createForecastSources({
      yrForecast: [point('2026-10-25T00:00:00Z', { temperature: 7 })],
      metForecast: [
        point('2026-10-25T00:00:00Z', { temperature: 1, cloudCover: 0, precipitation: 0 }),
        point('2026-10-25T01:00:00Z', { temperature: 2, cloudCover: null, precipitation: null }),
        point('2026-10-25T02:00:00Z', { temperature: 3, cloudCover: 100, precipitation: 1 })
      ]
    })
  } }).body;
  assert.match(metBody, /Kilde: <strong>MET Norway<\/strong>/);
  assert.doesNotMatch(metBody, /Henter prognoser …/);
  assert.match(metBody, /○<title>Skydække 0 %<\/title>/);
  assert.match(metBody, /●<title>Skydække 100 %<\/title>/);
  assert.equal((metBody.match(/class="cloud(?:\s|")/g) ?? []).length, 2);
  assert.equal((metBody.match(/class="rain(?:\s|")/g) ?? []).length, 1);
  assert.equal((metBody.match(/class="rain-missing(?:\s|")/g) ?? []).length, 3);
  assert.match(metBody, /Skravering i nedbørsruden/);
  assert.match(metBody, /Nedbør næste time <strong>0 mm<\/strong>/);

  const issuedAt = '2026-10-24T11:00:00Z';
  const metSource = { id: 'met', label: 'MET Norway', issuedAt, points: [
    point('2026-10-25T00:00:00Z', { temperature: 1 })
  ] };
  const withIssued = render(Component, { props: {
    city: { timeZone: zone }, selectedDate: '2026-10-25', sources: [metSource]
  } }).body;
  assert.match(withIssued, /Hentet:\s*ukendt/);
  assert.match(withIssued, /Prognosen opdateret:/);
  assert.ok(withIssued.includes(new Intl.DateTimeFormat('da-DK', {
    timeZone: zone, dateStyle: 'short', timeStyle: 'short'
  }).format(new Date(issuedAt))));
  for (const source of [{ ...metSource, issuedAt: '2026-02-30T00:00:00Z' }, { ...metSource, id: 'bbc' }]) {
    const invalid = render(Component, { props: {
      city: { timeZone: zone }, selectedDate: '2026-10-25', sources: [source]
    } }).body;
    assert.doesNotMatch(invalid, /Prognosen opdateret:/);
  }
});
