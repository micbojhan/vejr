import { json } from '@sveltejs/kit';
import { getCity } from '../../../lib/cities.js';
import { fetchDmiForecast } from '../../../lib/server/dmi-forecast.js';
import { historyWarning, recordHistory } from '../../../lib/server/history-recording.js';

export async function GET({ url } = { url: new URL('http://localhost/') }) {
  const city = getCity(url.searchParams);
  if (!city) return json({ error: 'Ukendt by.' }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
  if (city.coverage?.dmi === false) {
    return json({ error: 'DMI HARMONIE dækker ikke denne by.' }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
  }
  try {
    const forecast = await fetchDmiForecast(city);
    const failures = await recordHistory({ city: city.id, forecasts: [
      { source: 'dmi-model', points: forecast.points, sourceRetrievedAt: forecast.retrievedAt }
    ] });
    return json({ ...forecast, ...historyWarning(failures) }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('Kunne ikke hente DMI HARMONIE-prognosen:', error);
    return json({ error: 'DMI HARMONIE-prognosen fra Open-Meteo er ikke tilgængelig.' }, {
      status: 502,
      headers: { 'Cache-Control': 'no-store' }
    });
  }
}
