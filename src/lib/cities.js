export const cities = {
  aarhus: { id: 'aarhus', name: 'Aarhus', lat: 56.1572, lon: 10.2108, yrId: '2624652' },
  silkeborg: { id: 'silkeborg', name: 'Silkeborg', lat: 56.1697, lon: 9.5451, yrId: '2614030' },
  langaa: { id: 'langaa', name: 'Langå', lat: 56.3903, lon: 9.8949, yrId: '2617981' },
  laurbjerg: { id: 'laurbjerg', name: 'Laurbjerg', lat: 56.3573, lon: 9.9164, yrId: '2617873' },
  hadsten: { id: 'hadsten', name: 'Hadsten', lat: 56.3282, lon: 10.0493, yrId: '2620956' },
  sparkaer: { id: 'sparkaer', name: 'Sparkær', lat: 56.4765, lon: 9.2286, yrId: '2612829' }
};

export function getCity(searchParams) {
  const values = searchParams.getAll('city');
  if (values.length > 1) return undefined;
  const id = values.length ? values[0] : 'aarhus';
  return Object.hasOwn(cities, id) ? cities[id] : undefined;
}
