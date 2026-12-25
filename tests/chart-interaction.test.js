import assert from 'node:assert/strict';
import test from 'node:test';
import { isChartTap, nearestVisibleChartPoint } from '../src/lib/chart-interaction.js';

test('dragging, cancellation, and a different pointer do not select a chart point', () => {
  const start = { pointerId: 1, clientX: 100, clientY: 100 };
  assert.equal(isChartTap(start, { pointerId: 1, clientX: 103, clientY: 104, button: 0 }), true);
  assert.equal(isChartTap(start, { pointerId: 1, clientX: 120, clientY: 100, button: 0 }), false);
  assert.equal(isChartTap(start, { pointerId: 2, clientX: 100, clientY: 100, button: 0 }), false);
  assert.equal(isChartTap(null, { pointerId: 1, clientX: 100, clientY: 100, button: 0 }), false);
});

test('touch selects a nearby visible point and never an unseen or distant model', () => {
  const lines = [
    { id: 'a', points: [{ x: 100, y: 80, value: 5 }] },
    { id: 'b', points: [{ x: 110, y: 85, value: 6 }] }
  ];
  assert.equal(nearestVisibleChartPoint(lines, { x: 109, y: 85 }, { width: 980, height: 195 }).line.id, 'b');
  assert.equal(nearestVisibleChartPoint(lines, { x: 109, y: 85 }, { width: 980, height: 195 }, ['b']).line.id, 'a');
  assert.equal(nearestVisibleChartPoint(lines, { x: 200, y: 150 }, { width: 980, height: 195 }), null);
  assert.equal(nearestVisibleChartPoint(lines, { x: 109, y: 85 }, { width: 0, height: 195 }), null);
});
