import { json } from '@sveltejs/kit';
import { getCity } from '../../../lib/cities.js';
import { getHistoricalForecast } from '../../../lib/server/historical-forecast.js';

const headers = { 'Cache-Control': 'no-store' };

export async function GET({ url }) {
  const city = getCity(url.searchParams);
  if (!city) return json({ error: 'Ukendt by.' }, { status: 400, headers });
  try {
    return json(await getHistoricalForecast(city.id), { headers });
  } catch (error) {
    console.error('Kunne ikke hente prognosehistorik:', error);
    return json({ error: 'Kunne ikke hente prognosehistorik.' }, { status: 500, headers });
  }
}
