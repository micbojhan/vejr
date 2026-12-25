import { json } from '@sveltejs/kit';
import { getCity, hasDmiSiteCoverage } from '../../../lib/cities.js';
import { getDmiSite } from '../../../lib/server/dmi-site.js';
import { historyWarning, recordHistory } from '../../../lib/server/history-recording.js';

export async function GET({ url }) {
  const city = getCity(url.searchParams);
  if (!city) return json({ error: 'Unknown city' }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
  if (!hasDmiSiteCoverage(city)) {
    return json({ error: 'DMI-data er ikke tilgængelige for denne by.' }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
  }
  const resources = url.searchParams.getAll('resource');
  if (resources.length > 1 || (resources.length && (!['forecast', 'location', 'warnings', 'sea-observations', 'sea-forecast'].includes(resources[0]) ||
      (resources[0].startsWith('sea-') && city.id !== 'aarhus')))) {
    return json({ error: 'Ukendt eller utilgængelig DMI-ressource.' }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
  }
  const result = await getDmiSite(city.id, { resource: resources[0] });
  const failures = await recordHistory({
    city: city.id,
    forecasts: result.forecast?.data
      ? [{ source: 'dmi', points: result.forecast.data.points, sourceRetrievedAt: result.forecast.retrievedAt }]
      : []
  });
  return json({ ...result, ...historyWarning(failures) }, { headers: { 'Cache-Control': 'no-store' } });
}
