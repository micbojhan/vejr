import { fetchNordicRadar } from '../../../lib/server/nordic-radar.js';

export async function GET() {
  try {
    const radar = await fetchNordicRadar();
    const headers = { 'Content-Type': 'image/gif', 'Cache-Control': 'no-store' };
    if (radar.retrievedAt) headers['X-Weather-Source-Fetched-At'] = radar.retrievedAt;
    return new Response(radar.image, { headers });
  } catch (error) {
    console.error('Kunne ikke hente MET Norways radaranimation:', error);
    return new Response('MET Norways radar er ikke tilgængelig.', {
      status: 502,
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }
    });
  }

  export async function HEAD() {
    const response = await GET();
    return new Response(null, { status: response.status, headers: response.headers });
  }
}
