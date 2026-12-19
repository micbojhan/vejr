import { getClimateMaps } from '../lib/climate-maps.js';
import { getCity } from '../lib/cities.js';
import { error } from '@sveltejs/kit';

export function load({ url }) {
  const city = getCity(url.searchParams);
  if (!city) error(404, 'Byen findes ikke');
  return { climate: getClimateMaps(), city };
}
