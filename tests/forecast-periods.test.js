import assert from 'node:assert/strict';
import test from 'node:test';
import { buildForecastPeriods, DAY_PARTS, ensembleNoonTemperatureRanges, splitForecastDays } from '../src/lib/forecast-periods.js';
import { cities } from '../src/lib/cities.js';

const hour = 3_600_000;
const iso = (time) => new Date(time).toISOString();
const at = (time, extra = {}) => ({ time, ...extra });
const options = (sources = [], now = '2026-12-19T12:30:00Z', timeZone = 'Europe/Copenhagen') =>
  ({ sources, now, timeZone });

test('centered window is exactly twelve elapsed hours each way and half-open', () => {
  const now = Date.parse('2026-12-19T12:30:00Z');
  const points = [-12 * hour - 1, -12 * hour, 0, 12 * hour - 1, 12 * hour]
    .map((delta) => at(iso(now + delta)));
  const { centered } = buildForecastPeriods(options([{ id: 'met', points }], now));
  assert.equal(centered.start, iso(now - 12 * hour));
  assert.equal(centered.end, iso(now + 12 * hour));
  assert.deepEqual(centered.sources[0].points, points.slice(1, 4));
});

test('new centered windows and local yesterday and today have the requested boundaries', () => {
  const now = Date.parse('2026-10-25T23:30:00Z');
  const periods = buildForecastPeriods(options([], now));
  for (const [period, hours] of [[periods.centered3, 3], [periods.centered18, 18], [periods.centered24, 24]]) {
    assert.equal(period.start, iso(now - hours * hour));
    assert.equal(period.end, iso(now + hours * hour));
  }
  assert.equal(periods.yesterday.date, '2026-10-25');
  assert.equal(periods.yesterday.start, '2026-10-24T22:00:00.000Z');
  assert.equal(periods.yesterday.end, '2026-10-25T23:00:00.000Z');
  assert.equal(Date.parse(periods.yesterday.end) - Date.parse(periods.yesterday.start), 25 * hour);
  assert.equal(periods.today.date, '2026-10-26');
  assert.equal(periods.today.start, periods.yesterday.end);
  assert.equal(periods.today.end, '2026-10-26T23:00:00.000Z');
});

test('the previous thirty local dates include whole days across DST and year boundaries', () => {
  const periods = buildForecastPeriods(options([], '2026-11-04T22:30:00Z'));
  assert.equal(periods.pastDays.length, 30);
  assert.equal(periods.pastDays[0].date, '2026-11-03');
  const oldest = periods.pastDays[9];
  assert.equal(oldest.date, '2026-10-25');
  assert.equal(oldest.start, '2026-10-24T22:00:00.000Z');
  assert.equal(oldest.end, '2026-10-25T23:00:00.000Z');
  assert.equal(Date.parse(oldest.end) - Date.parse(oldest.start), 25 * hour);
  for (let index = 1; index < periods.pastDays.length; index++) {
    assert.equal(periods.pastDays[index].end, periods.pastDays[index - 1].start);
  }
  const january = buildForecastPeriods(options([], '2027-01-03T12:00:00Z'));
  assert.equal(january.pastDays[1].date, '2027-01-01');
  assert.equal(january.pastDays[9].date, '2026-12-24');
  assert.equal(january.pastDays[29].date, '2026-12-04');
});

test('tomorrow and day after are separate whole local dates with original sparse points', () => {
  const points = [
    at('2026-12-21T23:00:00Z', { temperature: 7 }),
    at('2026-12-19T23:00:00Z', { temperature: 1 }),
    at('2026-12-20T05:00:00Z', { temperature: 2 }),
    at('2026-12-20T08:00:00Z', { temperature: 3 }),
    at('2026-12-20T22:59:59Z', { temperature: 4 }),
    at('2026-12-20T23:00:00Z', { temperature: 5 }),
    at('2026-12-19T22:59:59Z', { temperature: 0 }),
    at('invalid')
  ];
  const before = structuredClone(points);
  const result = buildForecastPeriods(options([{ id: 'dmi', points }]));
  assert.equal(result.tomorrow.date, '2026-12-20');
  assert.equal(result.tomorrow.start, '2026-12-19T23:00:00.000Z');
  assert.equal(result.tomorrow.end, '2026-12-20T23:00:00.000Z');
  assert.deepEqual(result.tomorrow.sources[0].points, [points[1], points[2], points[3], points[4]]);
  assert.deepEqual(result.dayAfterTomorrow.sources[0].points, [points[5]]);
  assert.strictEqual(result.tomorrow.sources[0].points[1], points[2]);
  assert.deepEqual(points, before);
});

test('local day-part boundaries are half-open and retain coarse 3/6-hour samples as-is', () => {
  const points = [
    at('2026-12-19T04:59:59Z', { temperature: 1 }),
    at('2026-12-19T05:00:00Z', { temperature: 2 }),
    at('2026-12-19T08:00:00Z', { temperature: 3 }),
    at('2026-12-19T09:00:00Z', { temperature: 4 }),
    at('2026-12-19T12:00:00Z', { temperature: 5 }),
    at('2026-12-19T17:00:00Z', { temperature: 6 }),
    at('2026-12-19T23:00:00Z', { temperature: 7 })
  ];
  const { threeDays } = buildForecastPeriods(options([{ id: 'met', points }]));
  assert.equal(threeDays.length, 15);
  assert.deepEqual(threeDays.slice(0, 5).map((bucket) => bucket.part), DAY_PARTS.map((part) => part.id));
  assert.deepEqual(threeDays.slice(0, 5).map((bucket) => bucket.sources[0].points), [
    [points[0]], [points[1], points[2]], [points[3]], [points[4]], [points[5]]
  ]);
  assert.deepEqual(threeDays[5].sources[0].points, [points[6]]);
  assert.deepEqual(threeDays[1].sources[0].points.map((point) => point.time), [
    '2026-12-19T05:00:00Z', '2026-12-19T08:00:00Z'
  ]);
});

test('daily views cover 7, 14 and 21 local dates starting today, including empty buckets', () => {
  const result = buildForecastPeriods(options());
  assert.deepEqual([7, 14, 21].map((n) => result.daily[n].length), [7, 14, 21]);
  assert.equal(result.daily[7][0].date, '2026-12-19');
  assert.equal(result.daily[21].at(-1).date, '2027-01-08');
  assert.deepEqual(result.daily[21][20].sources, []);
  for (const [index, day] of result.daily[21].entries()) {
    if (index) assert.equal(result.daily[21][index - 1].end, day.start);
  }
});

test('two-hour local periods retain samples, gaps and precipitation coverage across DST', () => {
  const points = Array.from({ length: 5 }, (_, i) =>
    at(iso(Date.parse('2026-03-28T23:00:00Z') + i * hour), { temperature: i, precipitation: 1 }));
  points.push(at('2026-03-29T04:00:00Z', { temperature: 9 }));
  const sources = [{ id: 'met', precipitationInterval: 'following-hour', points }];
  const periods = buildForecastPeriods(options(sources, '2026-03-28T12:00:00Z'));
  const day = periods.daily[7][1];
  const parts = splitForecastDays([day], sources, 'Europe/Copenhagen');
  assert.equal(parts.length, 12);
  assert.deepEqual(parts.slice(0, 4).map(({ start }) => start), [
    '2026-03-28T23:00:00.000Z', '2026-03-29T01:00:00.000Z',
    '2026-03-29T02:00:00.000Z', '2026-03-29T04:00:00.000Z'
  ]);
  assert.equal(parts.at(-1).end, day.end);
  assert.equal(parts[0].sources[0].means.temperature, 0.5);
  assert.equal(parts[0].sources[0].precipitation.total, 2);
  assert.equal(parts[1].sources[0].means.temperature, 2);
  assert.equal(parts[1].sources[0].precipitation.total, 1);
  assert.equal(parts[3].sources[0].means.temperature, 9);
  assert.equal(parts[3].sources[0].precipitation.total, null);
  assert.equal(parts[4].sources[0].means.temperature, null);

  const autumn = buildForecastPeriods(options([], '2026-10-24T12:00:00Z')).daily[7][1];
  const fallParts = splitForecastDays([autumn], [], 'Europe/Copenhagen');
  assert.equal(fallParts.length, 12);
  assert.equal(Date.parse(fallParts[1].end) - Date.parse(fallParts[1].start), 3 * hour);
  assert.equal(fallParts.at(-1).end, autumn.end);
});

test('future individual days and successive weeks use local calendar offsets and half-open boundaries', () => {
  const points = [
    at('2026-03-28T22:59:59Z', { temperature: 1 }),
    at('2026-03-28T23:00:00Z', { temperature: 2 }),
    at('2026-03-29T22:00:00Z', { temperature: 3 }),
    at('2026-04-14T21:59:59Z', { temperature: 4 }),
    at('2026-04-14T22:00:00Z', { temperature: 5 }),
    at('2026-04-15T21:59:59Z', { temperature: 6 }),
    at('2026-04-15T22:00:00Z', { temperature: 7 })
  ];
  const result = buildForecastPeriods(options([{ id: 'met', points }], '2026-03-26T12:00:00Z'));
  assert.deepEqual(Object.keys(result.futureDays), Array.from({ length: 18 }, (_, index) => String(index + 3)));
  assert.equal(result.futureDays[3].date, '2026-03-29');
  assert.equal(result.futureDays[3].start, '2026-03-28T23:00:00.000Z');
  assert.equal(result.futureDays[3].end, '2026-03-29T22:00:00.000Z');
  assert.deepEqual(result.futureDays[3].sources[0].points, [points[1]]);
  assert.deepEqual(result.futureDays[4].sources[0].points, [points[2]]);
  assert.equal(result.futureDays[10].date, '2026-04-05');
  assert.equal(result.futureDays[11].date, '2026-04-06');
  assert.equal(result.futureDays[20].date, '2026-04-15');
  assert.equal(result.futureDays[20].start, '2026-04-14T22:00:00.000Z');
  assert.equal(result.futureDays[20].end, '2026-04-15T22:00:00.000Z');
  assert.deepEqual(result.futureDays[20].sources[0].points, [points[4], points[5]]);
  assert.deepEqual(result.weeks[2], result.daily[21].slice(7, 14));
  assert.deepEqual(result.weeks[3], result.daily[21].slice(14, 21));
  assert.equal(result.daily[7].at(-1).end, result.weeks[2][0].start);
  assert.equal(result.weeks[2].at(-1).end, result.weeks[3][0].start);
  assert.equal(result.weeks[3].at(-1).end, result.daily[21].at(-1).end);

  const newYear = buildForecastPeriods(options([], '2026-12-26T22:30:00Z', 'Africa/Cairo'));
  assert.equal(newYear.futureDays[3].date, '2026-12-30');
  assert.equal(newYear.futureDays[10].date, '2027-01-06');
  assert.equal(newYear.futureDays[20].date, '2027-01-16');
  assert.equal(newYear.weeks[2][0].date, '2027-01-03');
  assert.equal(newYear.weeks[3][0].date, '2027-01-10');
  for (const [now, hours] of [['2026-03-22T12:00:00Z', 23], ['2026-10-18T12:00:00Z', 25]]) {
    const { weeks, futureDays } = buildForecastPeriods(options([], now));
    const transition = weeks[2][0];
    assert.equal(Date.parse(transition.end) - Date.parse(transition.start), hours * hour);
    assert.equal(transition.start, futureDays[7].start);
    assert.equal(transition.end, futureDays[7].end);
  }
});

test('calendar weeks run Monday to Sunday in the city timezone across year and DST boundaries', () => {
  const { calendarWeeks } = buildForecastPeriods(options([], '2026-12-27T23:30:00Z', 'Europe/Copenhagen'));
  assert.deepEqual(calendarWeeks.map((week) => [week[0].date, week[6].date]), [
    ['2026-12-28', '2027-01-03'], ['2027-01-04', '2027-01-10'],
    ['2027-01-11', '2027-01-17'], ['2027-01-18', '2027-01-24']
  ]);
  const days = calendarWeeks.flat();
  assert.equal(new Set(days.map((day) => day.date)).size, 28);
  for (let index = 1; index < days.length; index++) assert.equal(days[index - 1].end, days[index].start);

  const utc = buildForecastPeriods(options([], '2026-12-27T23:30:00Z', 'UTC'));
  assert.equal(utc.calendarWeeks[0][0].date, '2026-12-21');
  const spring = buildForecastPeriods(options([], '2026-03-25T12:00:00Z'));
  const sunday = spring.calendarWeeks[0][6];
  assert.equal(sunday.date, '2026-03-29');
  assert.equal(Date.parse(sunday.end) - Date.parse(sunday.start), 23 * hour);
});

test('DST days have actual 23 or 25 hours; repeated instants are not merged', () => {
  for (const [now, date, start, end, count] of [
    ['2026-03-28T12:00:00Z', '2026-03-29', '2026-03-28T23:00:00Z', '2026-03-29T22:00:00Z', 23],
    ['2026-10-24T12:00:00Z', '2026-10-25', '2026-10-24T22:00:00Z', '2026-10-25T23:00:00Z', 25]
  ]) {
    const first = Date.parse(start);
    const points = Array.from({ length: count }, (_, i) => at(iso(first + i * hour), { temperature: i }));
    const result = buildForecastPeriods(options([{ id: 'met', points }], now));
    assert.equal(result.tomorrow.date, date);
    assert.equal(result.tomorrow.start, iso(first));
    assert.equal(result.tomorrow.end, iso(end));
    assert.equal(result.tomorrow.sources[0].points.length, count);
    const day = result.daily[7][1];
    assert.equal(day.sources[0].counts.temperature, count);
    assert.equal(day.sources[0].means.temperature, (count - 1) / 2);
    const parts = result.threeDays.slice(5, 10);
    assert.equal(parts[0].start, day.start);
    assert.equal(parts.at(-1).end, day.end);
    assert.equal(parts.flatMap((part) => part.sources[0].points).length, count);
  }
});

test('handles half-hour DST and local dates whose midnight or entire day is skipped', () => {
  const lordHowe = buildForecastPeriods(options([], '2026-10-03T01:00:00Z', 'Australia/Lord_Howe'));
  assert.equal(lordHowe.tomorrow.start, '2026-10-03T13:30:00.000Z');
  assert.equal(lordHowe.tomorrow.end, '2026-10-04T13:00:00.000Z');
  const saoPaulo = buildForecastPeriods(options([], '2018-11-03T12:00:00Z', 'America/Sao_Paulo'));
  assert.equal(saoPaulo.tomorrow.start, '2018-11-04T03:00:00.000Z');
  assert.equal(saoPaulo.tomorrow.end, '2018-11-05T02:00:00.000Z');
  const apia = buildForecastPeriods(options([], '2011-12-29T12:00:00Z', 'Pacific/Apia'));
  assert.equal(apia.tomorrow.date, '2011-12-30');
  assert.equal(apia.tomorrow.start, apia.tomorrow.end);
  assert.equal(apia.dayAfterTomorrow.start, apia.tomorrow.end);
});

test('city timezone governs dates and boundaries, not host or Danish timezone', () => {
  const now = '2026-12-19T22:30:00Z';
  const cairo = buildForecastPeriods(options([], now, cities.hurghada.timeZone));
  const copenhagen = buildForecastPeriods(options([], now, cities.aarhus.timeZone));
  assert.equal(cairo.daily[7][0].date, '2026-12-20');
  assert.equal(cairo.daily[7][0].start, '2026-12-19T22:00:00.000Z');
  assert.equal(copenhagen.daily[7][0].date, '2026-12-19');
  assert.equal(copenhagen.daily[7][0].start, '2026-12-18T23:00:00.000Z');
});

test('ensemble temperature ranges use the actual local noon, not daily averages or missing values', () => {
  const points = [
    at('2026-03-28T11:00:00Z', { temperature: 10, temperatureSpread: 2 }),
    at('2026-03-28T12:00:00Z', { temperature: 30, temperatureSpread: 1 }),
    at('2026-03-29T10:00:00Z', { temperature: 12, temperatureSpread: 3 }),
    at('2026-03-30T10:00:00Z', { temperature: 9, temperatureSpread: null })
  ];
  const periods = buildForecastPeriods(options([{ id: 'gefs-ensemble', points }], '2026-03-28T00:00:00Z'));
  const ranges = ensembleNoonTemperatureRanges(periods.daily[21], 'Europe/Copenhagen');
  assert.deepEqual([ranges[0].mean, ranges[0].low, ranges[0].high], [10, 8, 12]);
  assert.deepEqual([ranges[1].mean, ranges[1].low, ranges[1].high], [12, 9, 15]);
  assert.equal(ranges[2].mean, null);
  assert.equal(ranges[3].mean, null);
});

test('means are per source and metric; gaps and ambiguous duplicates do not create data', () => {
  const sources = [
    { id: 'met', points: [
      at('2026-12-19T00:00:00Z', { temperature: 0, windSpeed: 2, precipitation: 0, precipitationHours: 1 }),
      at('2026-12-19T00:00:00Z', { temperature: 0, windSpeed: 3 }),
      at('2026-12-19T06:00:00Z', { temperature: 6, precipitation: 8, precipitationHours: 6 }),
      at('2026-12-19T07:00:00Z', { temperature: null, humidity: NaN })
    ] },
    { id: 'dmi', points: [at('2026-12-19T00:00:00Z', { temperature: 100 })] },
    { id: 'empty', points: [] }
  ];
  const [met, dmi, empty] = buildForecastPeriods(options(sources)).daily[7][0].sources;
  assert.equal(met.means.temperature, 3);
  assert.equal(met.counts.temperature, 2);
  assert.equal(met.means.windSpeed, null);
  assert.equal(met.counts.windSpeed, 0);
  assert.equal(met.means.humidity, null);
  assert.equal(dmi.means.temperature, 100);
  assert.equal(empty.means.temperature, null);
  assert.equal(empty.counts.temperature, 0);
  assert.equal(Object.hasOwn(met.means, 'precipitation'), false);
  assert.deepEqual(met.points.slice(0, 3).map((point) => point.precipitation), [0, undefined, 8]);
});

const hourlyRain = (start, count, value = 1) => Array.from({ length: count }, (_, index) =>
  at(iso(Date.parse(start) + index * hour), { precipitation: value }));
const rainSource = (points) => ({ id: 'met', precipitationInterval: 'following-hour', points });

test('sums only complete following-hour precipitation per source and whole bucket', () => {
  const points = hourlyRain('2026-12-18T23:00:00Z', 24);
  points[0].precipitation = 0;
  const sources = [rainSource(points), { id: 'unverified', points }, rainSource([])];
  sources[2].id = 'empty';
  const result = buildForecastPeriods(options(sources));
  const [met, unverified, empty] = result.daily[7][0].sources;
  assert.deepEqual(met.precipitation, { total: 23, count: 24, expectedCount: 24 });
  assert.deepEqual(unverified.precipitation, { total: null, count: 0, expectedCount: 24 });
  assert.deepEqual(empty.precipitation, { total: null, count: 0, expectedCount: 24 });
  assert.deepEqual(result.threeDays[0].sources[0].precipitation, { total: 5, count: 6, expectedCount: 6 });
  assert.equal(Object.hasOwn(result.tomorrow.sources[0], 'precipitation'), false);
  assert.strictEqual(met.points[0], points[0]);
});

test('partial days, missing and nonfinite hours, and duplicate timestamps never produce totals', () => {
  const all = hourlyRain('2026-12-18T23:00:00Z', 24);
  const partial = all.slice(12);
  const missing = all.filter((_, index) => index !== 10);
  const invalid = all.map((point, index) => index === 10 ? { ...point, precipitation: NaN } : point);
  const duplicate = [...all, { ...all[10] }];
  const result = buildForecastPeriods(options([
    { ...rainSource(partial), id: 'partial' },
    { ...rainSource(missing), id: 'missing' },
    { ...rainSource(invalid), id: 'invalid' },
    { ...rainSource(duplicate), id: 'duplicate' }
  ]));
  const summaries = result.daily[7][0].sources.map((source) => source.precipitation);
  assert.deepEqual(summaries, [
    { total: null, count: 12, expectedCount: 24 },
    { total: null, count: 23, expectedCount: 24 },
    { total: null, count: 23, expectedCount: 24 },
    { total: null, count: 23, expectedCount: 24 }
  ]);
  assert.deepEqual(result.threeDays[0].sources[0].precipitation, { total: null, count: 0, expectedCount: 6 });
});

test('mixed durations, off-grid values and contradictory interval metadata cannot be summed', () => {
  const all = hourlyRain('2026-12-18T23:00:00Z', 24);
  const sources = [
    { ...rainSource(all.map((point, i) => i === 3 ? { ...point, precipitationHours: 6 } : point)), id: 'six-hour' },
    { ...rainSource(all.map((point, i) => i === 3 ? { ...point, precipitationInterval: 'preceding-hour' } : point)), id: 'wrong-interval' },
    { ...rainSource([...all, at('2026-12-19T00:30:00Z', { precipitation: 6 })]), id: 'off-grid' },
    { ...rainSource(all.map((point) => ({ ...point, precipitationHours: 1 }))), id: 'one-hour' }
  ];
  const summaries = buildForecastPeriods(options(sources)).daily[7][0].sources.map((source) => source.precipitation);
  assert.deepEqual(summaries, [
    { total: null, count: 0, expectedCount: 24 },
    { total: null, count: 0, expectedCount: 24 },
    { total: null, count: 24, expectedCount: 24 },
    { total: 24, count: 24, expectedCount: 24 }
  ]);
});

test('precipitation coverage follows elapsed hours through both DST transitions', () => {
  for (const [now, start, count] of [
    ['2026-03-28T12:00:00Z', '2026-03-28T23:00:00Z', 23],
    ['2026-10-24T12:00:00Z', '2026-10-24T22:00:00Z', 25]
  ]) {
    const points = hourlyRain(start, count);
    const result = buildForecastPeriods(options([rainSource(points)], now));
    assert.deepEqual(result.daily[7][1].sources[0].precipitation, { total: count, count, expectedCount: count });
    const nightCount = count === 23 ? 5 : 7;
    assert.deepEqual(result.threeDays[5].sources[0].precipitation, {
      total: nightCount, count: nightCount, expectedCount: nightCount
    });
  }
});

test('non-whole-hour and skipped local days cannot produce precipitation totals', () => {
  const lordHowe = buildForecastPeriods(options([rainSource(hourlyRain('2026-10-03T13:30:00Z', 24))],
    '2026-10-03T01:00:00Z', 'Australia/Lord_Howe'));
  assert.deepEqual(lordHowe.daily[7][1].sources[0].precipitation, { total: null, count: 0, expectedCount: null });
  const apia = buildForecastPeriods(options([rainSource([])], '2011-12-29T12:00:00Z', 'Pacific/Apia'));
  assert.deepEqual(apia.daily[7][1].sources[0].precipitation, { total: null, count: 0, expectedCount: null });
});

test('requires a valid time zone, unique source ids and explicit-offset point times', () => {
  assert.throws(() => buildForecastPeriods({}), /timeZone/);
  assert.throws(() => buildForecastPeriods(options([], 'not a time')), /now/);
  assert.throws(() => buildForecastPeriods(options([], Date.now(), 'No/Such_Zone')), RangeError);
  assert.throws(() => buildForecastPeriods(options([{ id: 'x', points: [] }, { id: 'x', points: [] }])), /unique/);
  const result = buildForecastPeriods(options([{ id: 'x', points: [
    at('2026-12-19T12:00:00'), at('2026-12-19T13:00:00+01:00')
  ] }]));
  assert.equal(result.daily[7][0].sources[0].points.length, 1);
});
