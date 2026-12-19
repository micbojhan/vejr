export function getClimateMaps(date = new Date()) {
  const [year, month, day] = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Europe/Copenhagen',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(date).split('-');

  const maps = [
    ['601', 'Nedbør'],
    ['212', 'Tørkeindeks'],
    ['101', 'Middeltemperatur'],
    ['112', 'Maksimumtemperatur'],
    ['122', 'Minimumtemperatur'],
    ['201', 'Luftfugtighed'],
    ['401', 'Lufttryk'],
    ['301', 'Middelvind'],
    ['302', 'Højeste middelvind'],
    ['305', 'Højeste vindstød'],
    ['371', 'Vindretning'],
    ['504', 'Solskin'],
    ['680', 'Lyn']
  ];

  return {
    date: `${year}-${month}-${day}`,
    maps: maps.map(([id, name]) => ({
      id,
      name,
      url: `https://www.dmi.dk/fileadmin/tkdata/KlGridDK/grid_maps/day/${id}/interpolated_1/${year}/${month}/${year}${month}${day}.png`
    }))
  };
}
