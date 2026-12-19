import { json } from '@sveltejs/kit';
import { fetchRainAlert } from '../../../lib/server/rain-alert.js';

export async function GET() {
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
