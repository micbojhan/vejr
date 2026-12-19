import { json } from '@sveltejs/kit';
import { fetchRadarTimeline } from '../../../lib/server/rainviewer.js';

export async function GET() {
  try {
    const timeline = await fetchRadarTimeline();
    return json(timeline, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('Kunne ikke hente RainViewers radartidslinje:', error);
    return json({ error: 'Det europæiske radarkort er ikke tilgængeligt fra RainViewer.' }, {
      status: 502,
      headers: { 'Cache-Control': 'no-store' }
    });
  }
}
