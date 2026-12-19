import { dmiRadarFrameStore } from '../../../../lib/server/dmi-radar-frames.js';

export async function GET({ params }) {
  const observation = /^\d{1,15}$/.test(params.time) ? Number(params.time) : null;
  const forecast = /^forecast-(\d{1,15})-(\d{1,15})$/.exec(params.time);
  const referenceTime = forecast ? Number(forecast[1]) : null;
  const forecastTime = forecast ? Number(forecast[2]) : null;
  if ((observation === null && !forecast) ||
      (observation !== null && !Number.isSafeInteger(observation)) ||
      (forecast && (!Number.isSafeInteger(referenceTime) || !Number.isSafeInteger(forecastTime)))) {
    return new Response('Ugyldigt tidspunkt.', { status: 400 });
  }
  try {
    const image = forecast
      ? await dmiRadarFrameStore.getForecast(forecastTime, referenceTime)
      : await dmiRadarFrameStore.get(observation);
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
