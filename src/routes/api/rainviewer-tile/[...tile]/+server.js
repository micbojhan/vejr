import { fetchRainviewerTile, RainviewerTileInputError } from '../../../../lib/server/rainviewer-tiles.js';

export async function GET({ params }) {
  try {
    const tile = await fetchRainviewerTile(params.tile);
    const seconds = Math.max(0, Math.floor((tile.expiresAt - Date.now()) / 1000));
    return new Response(new Uint8Array(tile.image), {
      headers: {
        'Content-Type': 'image/png',
        'Cache-Control': seconds ? `public, max-age=${seconds}` : 'no-store'
      }
    });
  } catch (error) {
    if (error instanceof RainviewerTileInputError) {
      return new Response(error.message, { status: 400, headers: { 'Cache-Control': 'no-store' } });
    }
    console.error('Kunne ikke hente RainViewer-flise:', error);
    return new Response('RainViewer-flisen kunne ikke hentes', {
      status: 502,
      headers: { 'Cache-Control': 'no-store' }
    });
  }
}
