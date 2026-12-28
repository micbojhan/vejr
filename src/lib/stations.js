export const stations = {
  '06072': { id: '06072', name: 'Ødum', cityId: 'aarhus' },
  '06039': { id: '06039', name: 'Galten', cityId: 'aarhus' },
  '06068': { id: '06068', name: 'Isenvad', cityId: 'silkeborg' },
  '05135': { id: '05135', name: 'Grønbæk', cityId: 'silkeborg' }
};

const cityStations = {
  aarhus: '06072',
  silkeborg: '06068'
};

export function getStation(searchParams) {
  const values = searchParams.getAll('station');
  if (values.length > 1) return undefined;
  const id = values.length ? values[0] : cityStations.aarhus;
  return Object.hasOwn(stations, id) ? stations[id] : undefined;
}

export function stationForCity(cityId) {
  return stations[cityStations[cityId]];
}
