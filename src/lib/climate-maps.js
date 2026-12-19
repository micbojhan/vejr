export const climateMapIds = Object.freeze([
  '601', '212', '101', '112', '122', '201', '401', '301', '302', '305', '371', '504', '680', '906'
]);

export function getClimateMaps(date = new Date()) {
  const [year, month, day] = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Europe/Copenhagen',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(date).split('-');

  const names = [
    'Nedbør', 'Tørkeindeks', 'Middeltemperatur', 'Maksimumtemperatur', 'Minimumtemperatur',
    'Luftfugtighed', 'Lufttryk', 'Middelvind', 'Højeste middelvind', 'Højeste vindstød',
    'Vindretning', 'Solskin', 'Lyn', 'DMI-kort 906'
  ];

  return {
    date: `${year}-${month}-${day}`,
    maps: climateMapIds.map((id, index) => ({
      id,
      name: names[index],
      url: `https://www.dmi.dk/fileadmin/tkdata/KlGridDK/grid_maps/day/${id}/interpolated_1/${year}/${month}/${year}${month}${day}.png`
    }))
  };
}
