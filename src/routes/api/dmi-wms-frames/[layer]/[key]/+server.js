import { dmiWmsFrameStore, isDmiWmsLayer } from '../../../../../lib/server/dmi-wms-frames.js';

export async function GET({ params }) {
  const match = /^(\d{1,15})-(\d{1,15})$/.exec(params.key);
  const referenceTime = match ? Number(match[1]) : NaN;
  const time = match ? Number(match[2]) : NaN;
  if (!isDmiWmsLayer(params.layer) || !Number.isSafeInteger(referenceTime) ||
      !Number.isSafeInteger(time)) return new Response('Ugyldigt DMI WMS-lag eller tidspunkt.', { status: 400 });
  try {
    const image = await dmiWmsFrameStore.get(params.layer, time, referenceTime);
    if (!image) return new Response('DMI WMS-billedet findes ikke længere.', { status: 404 });
    return new Response(image, { headers: {
      'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=300', 'X-Content-Type-Options': 'nosniff'
    } });
  } catch (error) {
    console.error('Kunne ikke hente DMI’s WMS-billede:', error);
    return new Response('DMI WMS-billedet er ikke tilgængeligt.', { status: 500 });
  }
}
