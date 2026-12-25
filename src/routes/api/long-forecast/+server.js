import { json } from '@sveltejs/kit';
import { fetchLongForecast } from '../../../lib/server/long-forecast.js';
import { fetchMetJsonWithMetadata } from '../../../lib/server/met.js';
import { getCity } from '../../../lib/cities.js';

export async function GET({ url } = { url: new URL('http://localhost/') }) {
  const city = getCity(url.searchParams);
  if (!city) return json({ error: 'Ukendt by.' }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
  try {
    let retrievedAt = null;
    const getMetJson = async (target) => {
      const result = await fetchMetJsonWithMetadata(target);
      retrievedAt = result.retrievedAt;
      return result.data;
    };
    const forecast = await fetchLongForecast(getMetJson, city);
    return json({ ...forecast, retrievedAt }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('Kunne ikke hente langtidsprognosen:', error);
    return json({ error: 'Kunne ikke hente langtidsprognosen fra MET Norway.' }, {
      status: 502,
      headers: { 'Cache-Control': 'no-store' }
    });
  }
}
