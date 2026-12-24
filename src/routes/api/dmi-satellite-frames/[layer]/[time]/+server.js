import { dmiSatelliteFrameStore, isSatelliteLayer } from '../../../../../lib/server/dmi-satellite-frames.js';

export async function GET({ params }) {
  const time = /^\d{1,15}$/.test(params.time) ? Number(params.time) : NaN;
  if (!isSatelliteLayer(params.layer) || !Number.isSafeInteger(time)) {
    return new Response('Ugyldigt satellitlag eller tidspunkt.', { status: 400 });
  }
  try {
    const image = await dmiSatelliteFrameStore.get(params.layer, time);
    if (!image) return new Response('Satellitbilledet findes ikke længere.', { status: 404 });
    return new Response(image, { headers: {
      'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=300', 'X-Content-Type-Options': 'nosniff'
    } });
  } catch (error) {
    console.error('Kunne ikke hente DMI’s satellitbillede:', error);
    return new Response('DMI’s satellitbillede er ikke tilgængeligt.', { status: 500 });
  }
}
