import { json } from '@sveltejs/kit';
import { getCity } from '../../../lib/cities.js';
import { fetchEnsembleForecast } from '../../../lib/server/ensemble-forecast.js';
import { historyWarning, recordHistory } from '../../../lib/server/history-recording.js';

export async function GET({ url }) {
  const city = getCity(url.searchParams);
  if (!city) return json({ error: 'Ukendt by.' }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
  try {
    const forecast = await fetchEnsembleForecast(city);
    const failures = await recordHistory({ city: city.id, forecasts: [{
      source: 'gefs-ensemble', points: forecast.points, sourceRetrievedAt: forecast.retrievedAt
    }] });
    return json({ ...forecast, ...historyWarning(failures) }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('Kunne ikke hente NOAA GEFS ensemble:', error);
    return json({ error: 'NOAA GEFS ensemble fra Open-Meteo er ikke tilgængelig.' }, {
      status: 502, headers: { 'Cache-Control': 'no-store' }
    });
  }
}
