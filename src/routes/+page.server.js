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
  if (selectedStation && city.coverage?.dmi === false) error(404, 'DMI-stationer dækker ikke denne by');
  const climate = city.coverage?.dmi === false ? null : getClimateMaps();
  return {
    climate: climate && {
      date: climate.date,
      maps: climate.maps.map(({ id, name }) => ({
        id,
        name,
        url: `/api/dmi-map-images/climate/${id}-${climate.date.replaceAll('-', '')}`
      }))
    },
    city,
    station: station ?? (city.coverage?.dmi === false ? undefined : stationForCity(city.id)),
    selectedStation
  };
}
