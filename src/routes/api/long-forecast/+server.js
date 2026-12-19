import { json } from '@sveltejs/kit';
import { fetchLongForecast } from '../../../lib/server/long-forecast.js';
import { getCity } from '../../../lib/cities.js';

export async function GET({ url } = { url: new URL('http://localhost/') }) {
  const city = getCity(url.searchParams);
  if (!city) return json({ error: 'Ukendt by.' }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
  try {
    const forecast = await fetchLongForecast(undefined, city);
    return json(forecast, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('Kunne ikke hente langtidsprognosen:', error);
    return json({ error: 'Kunne ikke hente langtidsprognosen fra MET Norway.' }, {
      status: 502,
      headers: { 'Cache-Control': 'no-store' }
    });
  }
}
