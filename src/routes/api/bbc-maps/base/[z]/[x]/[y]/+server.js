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
  if (values.some((value) => !/^\d{1,3}$/.test(value))) return new Response('Ugyldig BBC-baggrundsflise.', { status: 400 });
  try {
    return imageResponse(await bbcMaps.getBaseTile(...values.map(Number)));
  } catch (error) {
    if (error instanceof TypeError) return new Response('Ugyldig BBC-baggrundsflise.', { status: 400 });
    console.error('Could not load BBC basemap tile:', error);
    return new Response('BBC-baggrundsflisen er ikke tilgængelig.', {
      status: error.status === 429 ? 429 : 503,
      headers: {
        'Cache-Control': 'no-store',
        ...(error.retryDelay ? { 'Retry-After': String(Math.ceil(error.retryDelay / 1000)) } : {})
      }
    });
  }
}
