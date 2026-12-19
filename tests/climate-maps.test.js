import assert from 'node:assert/strict';
import test from 'node:test';
import { getClimateMaps } from '../src/lib/climate-maps.js';

test('bruger den danske dato til alle DMI-dagskort ved årsskiftet', () => {
  const climate = getClimateMaps(new Date('2026-12-31T23:30:00Z'));
  assert.equal(climate.date, '2027-01-01');
  assert.equal(climate.maps.length, 13);
  assert.equal(climate.maps[0].url, 'https://www.dmi.dk/fileadmin/tkdata/KlGridDK/grid_maps/day/601/interpolated_1/2027/01/20270101.png');
  assert.ok(climate.maps.every((map) => map.url.endsWith('/2027/01/20270101.png')));
});
