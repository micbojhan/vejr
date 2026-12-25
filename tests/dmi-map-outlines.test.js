import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { satellitePosition } from '../src/lib/satellite-player.js';

const outlines = JSON.parse(await readFile(new URL('../src/lib/dmi-map-outlines.json', import.meta.url), 'utf8'));

function nearestVertex(path, city) {
  const { x, y } = satellitePosition(city);
  let distance = Infinity;
  for (const match of path.matchAll(/[ML](-?\d+\.\d+),(-?\d+\.\d+)/g)) {
    distance = Math.min(distance, Math.hypot(Number(match[1]) - x * 5.12, Number(match[2]) - y * 5.12));
  }
  return distance;
}

test('projected Natural Earth coastlines and land border align with the DMI map projection', () => {
  assert.ok(nearestVertex(outlines.coastline, { lon: 10.63, lat: 57.74 }) < 2, 'Skagen');
  assert.ok(nearestVertex(outlines.coastline, { lon: 8.08, lat: 55.55 }) < 2, 'Blåvand');
  assert.ok(nearestVertex(outlines.borders, { lon: 9.4, lat: 54.85 }) < 3, 'Danish-German border');
});
