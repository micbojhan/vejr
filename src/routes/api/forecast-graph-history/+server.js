import { json } from '@sveltejs/kit';
import { getCity } from '../../../lib/cities.js';
import { getForecastGraphHistory } from '../../../lib/server/forecast-graph-history.js';
import { parseGraphHistoryHours } from '../../../lib/graph-history-range.js';

const headers = { 'Cache-Control': 'no-store' };

// GET ?city=<id> (default aarhus): { city, timeZone, start, end, metrics,
// sources, points }. start/end are inclusive/exclusive UTC boundaries. points
// contains 12 completed hours (or 50, 266 or 746 when requested) and the current hour; values[source] is null or
// { savedAt, sourceRetrievedAt, sourceIssuedAt, metrics: { [key]: number|null } }.
// Only snapshots saved strictly before the point's hour are used. These are
// forecasts, not observations; missing sources and metrics remain null.
export async function GET({ url }) {
  const hours = parseGraphHistoryHours(url.searchParams);
  if (hours === null) return json({ error: 'Ugyldigt tidsinterval.' }, { status: 400, headers });
  const city = getCity(url.searchParams);
  if (!city) return json({ error: 'Ukendt by.' }, { status: 400, headers });
  try {
    return json(await getForecastGraphHistory(city.id, { hours }), { headers });
  } catch (error) {
    console.error('Kunne ikke hente grafhistorik:', error);
    return json({ error: 'Kunne ikke hente grafhistorik.' }, { status: 500, headers });
  }
}
