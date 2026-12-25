import { json } from '@sveltejs/kit';
import { getBbcMapsIndex } from '../../../lib/server/bbc-maps.js';

export async function GET() {
  try {
    return json(await getBbcMapsIndex(), { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('Could not load BBC map index:', error);
    return json({ error: 'BBC map data is not available.' }, {
      status: 503,
      headers: { 'Cache-Control': 'no-store' }
    });
  }
}
