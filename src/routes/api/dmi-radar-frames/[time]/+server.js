import { dmiRadarFrameStore } from '../../../../lib/server/dmi-radar-frames.js';

export async function GET({ params }) {
  if (!/^\d{1,15}$/.test(params.time)) {
    return new Response('Ugyldigt tidspunkt.', { status: 400 });
  }
  const time = Number(params.time);
  if (!Number.isSafeInteger(time)) return new Response('Ugyldigt tidspunkt.', { status: 400 });
  try {
    const image = await dmiRadarFrameStore.get(time);
    if (!image) return new Response('Radarbilledet findes ikke længere.', { status: 404 });
    return new Response(image, {
      headers: {
        'Content-Type': 'image/png',
        'Cache-Control': 'public, max-age=300',
        'X-Content-Type-Options': 'nosniff'
      }
    });
  } catch (error) {
    console.error('Kunne ikke hente DMI’s radarbillede:', error);
    return new Response('DMI’s radarbillede er ikke tilgængeligt.', { status: 500 });
  }
}
