import assert from 'node:assert/strict';
import test from 'node:test';
import { makeTodayTomorrowChart, selectTodayTomorrow } from '../src/lib/today-tomorrow.js';

function hours(start, count) {
  const first = Date.parse(start);
  return Array.from({ length: count }, (_, index) => ({
    time: new Date(first + index * 3_600_000).toISOString(),
    temperature: index, precipitation: 0, windSpeed: 3
  }));
}

test('viser resten af i dag og hele i morgen på dansk tid ved skift til vintertid', () => {
  const points = hours('2026-10-24T21:00:00Z', 52);
  const selected = selectTodayTomorrow(points, Date.parse('2026-10-24T22:30:00Z'));
  assert.equal(selected.length, 49);
  assert.equal(selected[0].time, '2026-10-24T22:00:00.000Z');
  assert.equal(selected.at(-1).time, '2026-10-26T22:00:00.000Z');
  assert.ok(selected.some((point) => point.time === '2026-10-25T00:00:00.000Z'));
  assert.ok(selected.some((point) => point.time === '2026-10-25T01:00:00.000Z'));
});

test('afgrænser kalenderdage ved skift til sommertid og årsskifte', () => {
  const summer = selectTodayTomorrow(hours('2026-03-28T22:00:00Z', 50), Date.parse('2026-03-28T23:15:00Z'));
  assert.equal(summer.length, 47);
  assert.equal(summer.at(-1).time, '2026-03-30T21:00:00.000Z');
  const newYear = selectTodayTomorrow(hours('2026-12-31T21:00:00Z', 29), Date.parse('2026-12-31T22:30:00Z'));
  assert.equal(newYear[0].time, '2026-12-31T22:00:00.000Z');
  assert.equal(newYear.at(-1).time, '2027-01-01T22:00:00.000Z');
});

test('afgrænser dage efter den valgte bys tidszone', () => {
  const points = hours('2026-12-19T20:00:00Z', 28);
  const selected = selectTodayTomorrow(points, Date.parse('2026-12-19T20:30:00Z'), 'Africa/Cairo');
  assert.equal(selected.length, 26);
  assert.equal(selected[0].time, '2026-12-19T20:00:00.000Z');
  assert.equal(selected.at(-1).time, '2026-12-20T21:00:00.000Z');
});

test('tegner ikke over manglende timer og forveksler ikke manglende værdier med nul', () => {
  const points = [
    { time: '2026-12-19T16:00:00Z', temperature: 4, precipitation: 0, windSpeed: 2, windGust: null },
    { time: '2026-12-19T17:00:00Z', temperature: null, precipitation: null, windSpeed: 0, windGust: null },
    { time: '2026-12-19T18:00:00Z', temperature: 6, precipitation: 2, windSpeed: null, windGust: null },
    { time: '2026-12-19T20:00:00Z', temperature: 5, precipitation: null, windSpeed: 4, windGust: null }
  ];
  const chart = makeTodayTomorrowChart(points);
  assert.match(chart.temperature.path, /^M[^M]+ M[^M]+ M/);
  assert.equal(chart.rain.length, 2);
  assert.equal(chart.rain[0].height, 0);
  assert.equal(chart.rain[1].height, 140);
  assert.equal(chart.wind.markers[1].value, 0);
  assert.equal(chart.gust.markers.length, 0);
  assert.equal(chart.hasRain, true);
  assert.equal(makeTodayTomorrowChart([]), null);
});

test('viser skydække, nedbørsrisiko og føles som kun for prognoser med værdier', () => {
  const chart = makeTodayTomorrowChart([
    { time: '2026-12-19T13:00:00Z', kind: 'actual', temperature: 4, cloudCover: 50 },
    { time: '2026-12-19T14:00:00Z', kind: 'forecast', temperature: 5, apparentTemperature: -2, cloudCover: 120, precipitationProbability: 40 },
    { time: '2026-12-19T15:00:00Z', kind: 'forecast', temperature: 6, cloudCover: null, precipitationProbability: 0 }
  ]);
  assert.deepEqual(chart.cloudCover.map(({ value }) => value), [100]);
  assert.deepEqual(chart.precipitationProbability.map(({ value }) => value), [40, 0]);
  assert.equal(chart.apparentTemperature.markers.length, 1);
  assert.ok(chart.temperatureTicks.at(-1) <= -2);
  assert.equal(chart.now, chart.forecastTemperature.markers[0].x);
});

test('tegner kommuneværdier og prognoser som separate temperatur- og vindkurver', () => {
  const chart = makeTodayTomorrowChart([
    { time: '2026-12-19T13:00:00Z', kind: 'actual', temperature: 4, windSpeed: 3 },
    { time: '2026-12-19T14:00:00Z', kind: 'actual', temperature: 5, windSpeed: 4 },
    { time: '2026-12-19T15:00:00Z', kind: 'forecast', temperature: 6, windSpeed: 5 },
    { time: '2026-12-19T16:00:00Z', kind: 'forecast', temperature: 7, windSpeed: 6 }
  ]);
  assert.equal(chart.actualTemperature.markers.length, 2);
  assert.equal(chart.forecastTemperature.markers.length, 2);
  assert.equal(chart.actualWind.markers.length, 2);
  assert.equal(chart.forecastWind.markers.length, 2);
  assert.equal(chart.actualTemperature.path.match(/L/g).length, 1);
  assert.equal(chart.forecastWind.path.match(/L/g).length, 1);
});

test('tegner gemte prognoser oven på kommuneværdier uden at skjule afvigelser', () => {
  const chart = makeTodayTomorrowChart([
    { time: '2026-12-19T13:00:00Z', kind: 'actual', temperature: 4, precipitation: 0, windSpeed: 3,
      historical: { temperature: 20, precipitation: 2, windSpeed: 10,
        sourceTimes: [{ source: 'yr', temperature: 25, windSpeed: 12 }, { source: 'met', temperature: null, windSpeed: null }] } },
    { time: '2026-12-19T14:00:00Z', kind: 'actual', temperature: 5, precipitation: null, windSpeed: 4,
      historical: { temperature: null, precipitation: null, windSpeed: 0 } },
    { time: '2026-12-19T15:00:00Z', kind: 'forecast', temperature: 6, precipitation: 1, windSpeed: 5 }
  ]);
  assert.equal(chart.historicalTemperature.markers.length, 1);
  assert.equal(chart.historicalWind.markers.length, 2);
  assert.equal(chart.historicalWind.markers[1].value, 0);
  assert.ok(chart.temperatureTicks[0] > 25);
  assert.ok(chart.windTicks[0] >= 12);
  assert.ok(chart.rainTicks[0] >= 2);
  const actualRain = chart.rain.find((bar) => bar.kind === 'actual');
  const historicalRain = chart.rain.find((bar) => bar.kind === 'historical');
  assert.equal(actualRain.value, 0);
  assert.equal(historicalRain.value, 2);
  assert.ok(actualRain.x < historicalRain.x);
  assert.equal(chart.forecastTemperature.markers.length, 1);
  assert.deepEqual(chart.historicalSources.map(({ id }) => id), ['yr']);
  assert.equal(chart.historicalSources[0].temperature.markers[0].value, 25);
});

test('afbryder historiske kurver ved manglende eller adskilte timer', () => {
  const chart = makeTodayTomorrowChart([
    { time: '2026-12-19T12:00:00Z', kind: 'actual', historical: { temperature: 1 } },
    { time: '2026-12-19T13:00:00Z', kind: 'actual' },
    { time: '2026-12-19T14:00:00Z', kind: 'actual', historical: { temperature: 2 } },
    { time: '2026-12-19T16:00:00Z', kind: 'actual', historical: { temperature: 3 } }
  ]);
  assert.equal(chart.historicalTemperature.path.match(/M/g).length, 3);
  assert.equal(chart.historicalTemperature.path.includes('L'), false);
});
