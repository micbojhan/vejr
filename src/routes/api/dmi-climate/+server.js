import { json } from '@sveltejs/kit';
import { getCity } from '../../../lib/cities.js';
import { getDmiClimate } from '../../../lib/server/dmi-climate.js';
import { historyWarning, recordHistory } from '../../../lib/server/history-recording.js';

export async function GET({ url }) {
  const city = getCity(url.searchParams);
  if (!city) return json({ error: 'Ukendt by.' }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
  if (city.coverage?.dmi === false) {
    return json({ error: 'DMI-data er ikke tilgængelige for denne by.' }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
  }

  const climate = await getDmiClimate(city.id);
  const observations = ['mean_temp', 'acc_precip', 'mean_wind_speed'].flatMap((parameter) => {
    const result = climate[parameter];
    if (!result?.data?.points.length) return [];
    return [{
      source: `dmi-climate-${result.data.municipalityId}-${parameter.replaceAll('_', '-')}`,
      observations: result.data,
      sourceRetrievedAt: result.retrievedAt
    }];
  });
  const failures = await recordHistory({ city: city.id, observations });
  return json({ ...climate, ...historyWarning(failures) }, { headers: { 'Cache-Control': 'no-store' } });
}
