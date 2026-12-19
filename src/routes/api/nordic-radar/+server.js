import { fetchNordicRadar } from '../../../lib/server/nordic-radar.js';

export async function GET() {
  try {
    const radar = await fetchNordicRadar();
    return new Response(radar.image, {
      headers: { 'Content-Type': 'image/gif', 'Cache-Control': 'no-store' }
    });
  } catch (error) {
    console.error('Kunne ikke hente MET Norways radaranimation:', error);
    return new Response('MET Norways radar er ikke tilgængelig.', {
      status: 502,
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }
    });
  }
}
