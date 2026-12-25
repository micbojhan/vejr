export const cities = {
  aarhus: { id: 'aarhus', name: 'Aarhus', lat: 56.1572, lon: 10.2108, yrId: '2624652', bbcId: '2624652', timeZone: 'Europe/Copenhagen', coverage: { dmi: true, metNordic: true, knmi: true, ukmo: true, radar: true } },
  silkeborg: { id: 'silkeborg', name: 'Silkeborg', lat: 56.1697, lon: 9.5451, yrId: '2614030', timeZone: 'Europe/Copenhagen', coverage: { dmi: true, metNordic: true, knmi: true, ukmo: true, radar: true } },
  langaa: { id: 'langaa', name: 'Langå', lat: 56.3903, lon: 9.8949, yrId: '2617981', timeZone: 'Europe/Copenhagen', coverage: { dmi: true, metNordic: true, knmi: true, ukmo: true, radar: true } },
  laurbjerg: { id: 'laurbjerg', name: 'Laurbjerg', lat: 56.3573, lon: 9.9164, yrId: '2617873', timeZone: 'Europe/Copenhagen', coverage: { dmi: true, metNordic: true, knmi: true, ukmo: true, radar: true } },
  hadsten: { id: 'hadsten', name: 'Hadsten', lat: 56.3282, lon: 10.0493, yrId: '2620956', timeZone: 'Europe/Copenhagen', coverage: { dmi: true, metNordic: true, knmi: true, ukmo: true, radar: true } },
  sparkaer: { id: 'sparkaer', name: 'Sparkær', lat: 56.4765, lon: 9.2286, yrId: '2612829', timeZone: 'Europe/Copenhagen', coverage: { dmi: true, metNordic: true, knmi: true, ukmo: true, radar: true } },
  hurghada: { id: 'hurghada', name: 'Hurghada, Egypten', lat: 27.2579, lon: 33.8116, yrId: '361291', bbcId: '361291', timeZone: 'Africa/Cairo', coverage: { dmi: false, dmiSite: true, metNordic: false, knmi: false, ukmo: true, chmi: false, dwdRegional: false, meteoFranceEurope: false, radar: false } }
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
