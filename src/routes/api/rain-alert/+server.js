import { json } from '@sveltejs/kit';
import { getCity } from '../../../lib/cities.js';
import { fetchRainAlert } from '../../../lib/server/rain-alert.js';

export async function GET({ url } = { url: new URL('http://localhost/') }) {
  const city = getCity(url.searchParams);
  if (!city || city.id !== 'aarhus') {
    return json({ error: 'Regnadvarslen er kun tilgængelig for Aarhus.' }, {
      status: 400, headers: { 'Cache-Control': 'no-store' }
    });
  }
  try {
    const alert = await fetchRainAlert();
    return json(alert, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('Kunne ikke undersøge DMI’s radarfremskrivning:', error);
    return json({ error: 'Regnadvarslen er ikke tilgængelig. Kontrollér DMI’s radarkort.' }, {
      status: 502,
      headers: { 'Cache-Control': 'no-store' }
    });
  }
}
