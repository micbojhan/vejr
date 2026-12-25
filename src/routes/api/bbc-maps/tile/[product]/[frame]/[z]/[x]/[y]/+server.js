import { bbcMaps } from '../../../../../../../../../lib/server/bbc-maps.js';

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
  const { product, frame, z, x, y } = params;
  if (!/^(?:uk|world)-[a-z0-9-]{1,48}$/.test(product) ||
      !/^\d{4}-\d{2}-\d{2}-\d{4}-[a-f0-9]{12}$/.test(frame) ||
      [z, x, y].some((value) => !/^\d{1,4}$/.test(value))) {
    return new Response('Ugyldig BBC-kortflise.', { status: 400 });
  }
  try {
    return imageResponse(await bbcMaps.getMapTile(product, frame, Number(z), Number(x), Number(y)));
  } catch (error) {
    if (error instanceof TypeError) {
      return new Response('BBC-kortflisen findes ikke for dette produkt eller tidspunkt.', {
        status: 404,
        headers: { 'Cache-Control': 'no-store' }
      });
    }
    console.error('Could not load BBC map tile:', error);
    return new Response('BBC-kortflisen er ikke tilgængelig.', {
      status: error.status === 429 ? 429 : 503,
      headers: {
        'Cache-Control': 'no-store',
        ...(error.retryDelay ? { 'Retry-After': String(Math.ceil(error.retryDelay / 1000)) } : {})
      }
    });
  }
}
