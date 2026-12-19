export const stations = {
  '06072': { id: '06072', name: 'Ødum', cityId: 'hadsten' },
  '06039': { id: '06039', name: 'Galten', cityId: 'aarhus' },
  '06068': { id: '06068', name: 'Isenvad', cityId: 'silkeborg' },
  '05135': { id: '05135', name: 'Grønbæk', cityId: 'silkeborg' },
  '05205': { id: '05205', name: 'Vestbirk', cityId: 'silkeborg' },
  '06049': { id: '06049', name: 'Hald Vest', cityId: 'langaa' },
  '06069': { id: '06069', name: 'Foulum', cityId: 'sparkaer' },
  '06060': { id: '06060', name: 'Flyvestation Karup', cityId: 'sparkaer' }
};

const cityStations = {
  aarhus: '06072',
  silkeborg: '06039',
  langaa: '06072',
  laurbjerg: '06072',
  hadsten: '06072',
  sparkaer: '06069'
};

export function getStation(searchParams) {
  const values = searchParams.getAll('station');
  if (values.length > 1) return undefined;
  const id = values.length ? values[0] : '06072';
  return Object.hasOwn(stations, id) ? stations[id] : undefined;
}

export function stationForCity(cityId) {
  return stations[cityStations[cityId]];
}
