import { getClimateMaps } from '../lib/climate-maps.js';
import { cities, getCity } from '../lib/cities.js';
import { getStation, stationForCity } from '../lib/stations.js';
import { error } from '@sveltejs/kit';

export function load({ url }) {
  const selectedStation = url.searchParams.has('station');
  const station = selectedStation ? getStation(url.searchParams) : undefined;
  if (selectedStation && !station) error(404, 'Stationen findes ikke');
  const city = selectedStation && !url.searchParams.has('city')
    ? cities[station.cityId]
    : getCity(url.searchParams);
  if (!city) error(404, 'Byen findes ikke');
  return { climate: getClimateMaps(), city, station: station ?? stationForCity(city.id), selectedStation };
}
