import { bbcMaps } from '../../../../../../../lib/server/bbc-maps.js';

function imageResponse(tile) {
  return new Response(tile.image, {
    headers: {
      'Content-Type': tile.contentType,
      'Cache-Control': 'public, max-age=3600',
      'X-Content-Type-Options': 'nosniff'
    }
  });
}

export async function GET({ params }) {
  const values = [params.z, params.x, params.y];
  if (values.some((value) => !/^\d{1,2}$/.test(value))) return new Response('Invalid BBC basemap tile.', { status: 400 });
  try {
    return imageResponse(await bbcMaps.getBaseTile(...values.map(Number)));
  } catch (error) {
    if (error instanceof TypeError) return new Response('Invalid BBC basemap tile.', { status: 400 });
    console.error('Could not load BBC basemap tile:', error);
    return new Response('BBC basemap tile is not available.', {
      status: 503,
      headers: { 'Cache-Control': 'no-store' }
    });
  }
}
