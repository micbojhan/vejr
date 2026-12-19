import assert from 'node:assert/strict';
import test from 'node:test';
import { historyWarning, recordHistory } from '../src/lib/server/history-recording.js';

test('gemmer tilgængelige prognoser og observationer uden yderligere kald', async () => {
  const saved = [];
  const history = {
    saveForecast: async (value) => saved.push(value),
    saveObservations: async (value) => saved.push(value)
  };
  const points = [{ time: '2026-12-19T13:00:00Z', temperature: 0 }];
  const observations = { temp_dry: { value: 0, observed: '2026-12-19T13:00:00Z' } };
  const failures = await recordHistory({
    city: 'aarhus',
    forecasts: [
      { source: 'yr', points, sourceRetrievedAt: '2026-12-19T12:00:00Z' },
      { source: 'empty', points: [] }
    ],
    observations: [{ source: 'dmi-odum', observations }]
  }, history);
  assert.deepEqual(failures, []);
  assert.deepEqual(saved, [
    { city: 'aarhus', source: 'yr', points, sourceRetrievedAt: '2026-12-19T12:00:00Z' },
    { city: 'aarhus', source: 'dmi-odum', observations }
  ]);
  assert.deepEqual(historyWarning(failures), {});
});

test('registrerer lagerfejl uden at skjule de øvrige data', async (t) => {
  const originalError = console.error;
  const logs = [];
  console.error = (...args) => logs.push(args);
  t.after(() => { console.error = originalError; });
  const history = {
    saveForecast: async () => { throw new Error('disk full'); },
    saveObservations: async () => {}
  };
  const failures = await recordHistory({
    city: 'aarhus',
    forecasts: [{ source: 'met', points: [{ time: '2026-12-19T13:00:00Z' }] }],
    observations: [{ source: 'dmi-odum', observations: {} }]
  }, history);
  assert.deepEqual(failures, ['met']);
  assert.match(historyWarning(failures).historyError, /met/);
  assert.match(logs[0][1].message, /disk full/);
});
