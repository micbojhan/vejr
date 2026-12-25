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
      !/^\d{4}-\d{2}-\d{2}-\d{4}$/.test(frame) ||
      [z, x, y].some((value) => !/^\d{1,2}$/.test(value))) {
    return new Response('Invalid BBC map tile.', { status: 400 });
  }
  try {
    return imageResponse(await bbcMaps.getMapTile(product, frame, Number(z), Number(x), Number(y)));
  } catch (error) {
    if (error instanceof TypeError) {
      return new Response('BBC map tile is not available for this product or frame.', {
        status: 404,
        headers: { 'Cache-Control': 'no-store' }
      });
    }
    console.error('Could not load BBC map tile:', error);
    return new Response('BBC map tile is not available.', {
      status: 503,
      headers: { 'Cache-Control': 'no-store' }
    });
  }
}
