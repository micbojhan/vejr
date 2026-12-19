import assert from 'node:assert/strict';
import test from 'node:test';
import { climateMapIds, getClimateMaps } from '../src/lib/climate-maps.js';
import { load } from '../src/routes/+page.server.js';

test('bruger den danske dato til alle DMI-dagskort ved årsskiftet', () => {
  const climate = getClimateMaps(new Date('2026-12-31T23:30:00Z'));
  assert.equal(climate.date, '2027-01-01');
  assert.deepEqual(climate.maps.map((map) => map.id), climateMapIds);
  assert.equal(climate.maps[0].url, 'https://www.dmi.dk/fileadmin/tkdata/KlGridDK/grid_maps/day/601/interpolated_1/2027/01/20270101.png');
  assert.equal(climate.maps.find((map) => map.id === '906').url, 'https://www.dmi.dk/fileadmin/tkdata/KlGridDK/grid_maps/day/906/interpolated_1/2027/01/20270101.png');
  assert.ok(climate.maps.every((map) => map.url.endsWith('/2027/01/20270101.png')));
});

test('homepage routes daily climate maps through the local image archive', () => {
  const { climate } = load({ url: new URL('http://localhost/?city=aarhus') });
  const date = climate.date.replaceAll('-', '');
  assert.deepEqual(climate.maps.map(({ id, url }) => [id, url]), climateMapIds.map((id) =>
    [id, `/api/dmi-map-images/climate/${id}-${date}`]));
});
