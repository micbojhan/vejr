import { json } from '@sveltejs/kit';
import { getCity } from '../cities.js';
import { fetchRadarNowcast } from './radar-nowcast.js';

export function createRadarNowcastHandler(fetchNowcast = fetchRadarNowcast) {
  return async function GET({ url } = { url: new URL('http://localhost/') }) {
    const city = getCity(url.searchParams);
    if (!city || city.id !== 'aarhus') {
      return json({ error: 'Radarfremskrivningen er kun tilgængelig for Aarhus.' }, {
        status: 400,
        headers: { 'Cache-Control': 'no-store' }
      });
    }
    try {
      return json(await fetchNowcast(city.id), {
        headers: { 'Cache-Control': 'no-store' }
      });
    } catch (error) {
      console.error('Kunne ikke hente DMI’s radarfremskrivning:', error);
      return json({ error: 'DMI’s radarfremskrivning er ikke tilgængelig.' }, {
        status: 502,
        headers: { 'Cache-Control': 'no-store' }
      });
    }
  };
}
