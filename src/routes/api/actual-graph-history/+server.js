import { json } from '@sveltejs/kit';
import { cities, getCity } from '../../../lib/cities.js';
import { getStation } from '../../../lib/stations.js';
import { getActualGraphHistory } from '../../../lib/server/actual-graph-history.js';

const headers = { 'Cache-Control': 'no-store' };

// Defaults and station-only city selection match +page.server.js. Explicit
// stations override the city default; municipality always follows selected city.
export async function GET({ url }) {
  const explicit = url.searchParams.has('station');
  const station = explicit ? getStation(url.searchParams) : undefined;
  if (explicit && !station) return json({ error: 'Ukendt station.' }, { status: 400, headers });
  const city = explicit && !url.searchParams.has('city') ? cities[station.cityId] : getCity(url.searchParams);
  if (!city) return json({ error: 'Ukendt by.' }, { status: 400, headers });
  if (explicit && city.coverage?.dmi === false) {
    return json({ error: 'DMI-stationer dækker ikke denne by.' }, { status: 400, headers });
  }
  try {
    return json(await getActualGraphHistory(city.id, station?.id), { headers });
  } catch (error) {
    console.error('Kunne ikke hente faktiske målinger:', error);
    return json({ sources: [], errors: ['Kunne ikke hente faktiske målinger.'] }, { status: 500, headers });
  }
}
