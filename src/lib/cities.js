export const cities = {
  aarhus: { id: 'aarhus', name: 'Aarhus', lat: 56.1572, lon: 10.2108, yrId: '2624652', bbcId: '2624652', timeZone: 'Europe/Copenhagen', coverage: { dmi: true, metNordic: true, knmi: true, ukmo: true, radar: true } },
  silkeborg: { id: 'silkeborg', name: 'Silkeborg', lat: 56.1697, lon: 9.5451, yrId: '2614030', timeZone: 'Europe/Copenhagen', coverage: { dmi: true, metNordic: true, knmi: true, ukmo: true, radar: true } },
  hurghada: { id: 'hurghada', name: 'Hurghada, Egypten', lat: 27.2579, lon: 33.8116, yrId: '361291', bbcId: '361291', timeZone: 'Africa/Cairo', coverage: { dmi: false, dmiSite: true, metNordic: false, knmi: false, ukmo: true, chmi: false, dwdRegional: false, meteoFranceEurope: false, radar: false } },
  'playa-del-ingles': { id: 'playa-del-ingles', name: 'Playa del Inglés, Gran Canaria', lat: 27.7567, lon: -15.5787, yrId: '6354969', bbcId: '6354969', timeZone: 'Atlantic/Canary', coverage: { dmi: false, dmiSite: false, metNordic: false, knmi: false, ukmo: true, chmi: false, dwdRegional: false, meteoFranceEurope: false, radar: false } }
};

export function getCity(searchParams) {
  const values = searchParams.getAll('city');
  if (values.length > 1) return undefined;
  const id = values.length ? values[0] : 'aarhus';
  return Object.hasOwn(cities, id) ? cities[id] : undefined;
}

export function hasDmiSiteCoverage(city) {
  return city.coverage?.dmiSite ?? (city.coverage?.dmi !== false);
}
