import { json } from '@sveltejs/kit';
import { getCity } from '../../../lib/cities.js';
import { fetchCmaForecast, fetchGemForecast, fetchGfsForecast, fetchJmaForecast } from '../../../lib/server/european-forecasts.js';
import { historyWarning, recordHistory } from '../../../lib/server/history-recording.js';

const sources = [
  { id: 'gfs', label: 'GFS', fetch: fetchGfsForecast },
  { id: 'gem', label: 'GEM', fetch: fetchGemForecast },
  { id: 'jma', label: 'JMA', fetch: fetchJmaForecast },
  { id: 'cma', label: 'CMA', fetch: fetchCmaForecast }
];

export async function GET({ url }) {
  const city = getCity(url.searchParams);
  if (!city) return json({ error: 'Ukendt by.' }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
  const requested = url.searchParams.getAll('source');
  if (requested.length > 1 || (requested.length && !sources.some((source) => source.id === requested[0]))) {
    return json({ error: 'Ukendt model.' }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
  }
  const selected = requested.length ? sources.filter((source) => source.id === requested[0]) : sources;
  const results = await Promise.allSettled(selected.map((source) => source.fetch(city)));
  const forecasts = [];
  const response = {};
  for (const [index, source] of selected.entries()) {
    const result = results[index];
    if (result.status === 'fulfilled') {
      forecasts.push({ source: source.id, points: result.value.points, sourceRetrievedAt: result.value.retrievedAt });
      response[source.id] = { data: result.value };
    } else {
      console.error(`Kunne ikke hente ${source.label}-prognosen:`, result.reason);
      response[source.id] = { error: `${source.label}-prognosen fra Open-Meteo er ikke tilgængelig.` };
    }
  }

  const failures = await recordHistory({ city: city.id, forecasts });
  return json({ ...response, ...historyWarning(failures) }, { headers: { 'Cache-Control': 'no-store' } });
}
