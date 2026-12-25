import { json } from '@sveltejs/kit';
import { getCity } from '../../../lib/cities.js';
import { fetchBbcForecast } from '../../../lib/server/bbc-forecast.js';
import { historyWarning, recordHistory } from '../../../lib/server/history-recording.js';

export async function GET({ url }) {
  const city = getCity(url.searchParams);
  if (!city) return json({ error: 'Ukendt by.' }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
  if (!city.bbcId) return json({ error: 'BBC-prognosen er ikke verificeret for denne by.' }, {
    status: 400, headers: { 'Cache-Control': 'no-store' }
  });
  try {
    const forecast = await fetchBbcForecast(city);
    const failures = await recordHistory({ city: city.id, forecasts: [{
      source: 'bbc', points: forecast.points, sourceRetrievedAt: forecast.retrievedAt, sourceIssuedAt: forecast.issuedAt
    }] });
    return json({ ...forecast, ...historyWarning(failures) }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('Kunne ikke hente BBC-prognosen:', error);
    const detail = error instanceof Error ? error.message : 'Ukendt fejl';
    return json({ error: `BBC-prognosen er ikke tilgængelig: ${detail}` }, {
      status: 502, headers: { 'Cache-Control': 'no-store' }
    });
  }
}
