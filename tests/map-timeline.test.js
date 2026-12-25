import assert from 'node:assert/strict';
import test from 'node:test';
import { nearestMapFrameIndex } from '../src/lib/map-timeline.js';

test('switching maps selects the nearest available actual frame, not an invented time', () => {
  assert.equal(nearestMapFrameIndex([100, 250, 400], 300), 1);
  assert.equal(nearestMapFrameIndex([100, 250, 400], 1000), 2);
  assert.equal(nearestMapFrameIndex([100, 250, 400], null), 2);
  assert.equal(nearestMapFrameIndex([], 300), -1);
  assert.equal(nearestMapFrameIndex([NaN, 250, 400], 300), 1);
  assert.equal(nearestMapFrameIndex([NaN], 300), -1);
});
