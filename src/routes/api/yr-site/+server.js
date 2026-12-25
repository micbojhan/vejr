import { json } from '@sveltejs/kit';
import { getCity } from '../../../lib/cities.js';
import { getYrSite } from '../../../lib/server/yr-site.js';
import { historyWarning, recordHistory } from '../../../lib/server/history-recording.js';

export async function GET({ url }) {
  const city = getCity(url.searchParams);
  if (!city) return json({ error: 'Unknown city' }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
  const resources = url.searchParams.getAll('resource');
  if (resources.length > 1 || (resources.length && !['forecast', 'location', 'warnings', 'celestial'].includes(resources[0]))) {
    return json({ error: 'Ukendt Yr-ressource.' }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
  }
  const result = await getYrSite(city.id, { resource: resources[0] });
  const failures = await recordHistory({
    city: city.id,
    forecasts: result.forecast?.data
      ? [{ source: 'yr', points: result.forecast.data.points, sourceRetrievedAt: result.forecast.retrievedAt }]
      : []
  });
  return json({ ...result, ...historyWarning(failures) }, { headers: { 'Cache-Control': 'no-store' } });
}
