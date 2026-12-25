import { json } from '@sveltejs/kit';
import { dmiMapImageStore, getDmiMapImageContentType } from '../../../../../lib/server/dmi-map-images.js';

const kinds = new Set(['satellite', 'pressure', 'climate', 'radar', 'base-osm', 'base-states']);
const frameKinds = new Set(['satellite', 'pressure', 'radar']);

function missing() {
  return new Response('DMI-kortbilledet er ikke arkiveret.', {
    status: 404,
    headers: { 'Cache-Control': 'no-store' }
  });
}

function imageResponse(image) {
  return new Response(image, {
    headers: {
      'Content-Type': getDmiMapImageContentType(image),
      'Cache-Control': 'public, max-age=300',
      'X-Content-Type-Options': 'nosniff'
    }
  });
}

export async function GET({ params }) {
  const { type, key } = params;
  if (!kinds.has(type)) return new Response('Ukendt DMI-korttype.', { status: 404 });
  try {
    if (key === 'frames') {
      if (!frameKinds.has(type)) return new Response('Denne korttype har ikke en billedtidslinje.', { status: 404 });
      return json({ frames: await dmiMapImageStore.listRecent(type) }, {
        headers: { 'Cache-Control': 'no-store' }
      });
    }
    if (key === 'latest' && type !== 'climate') {
      const latest = await dmiMapImageStore.latest(type, 'current');
      return latest ? imageResponse(latest.image) : missing();
    }
    const frame = /^frame-(\d{1,15})$/.exec(key);
    if (frame && frameKinds.has(type)) {
      const id = Number(frame[1]);
      if (!Number.isSafeInteger(id)) return new Response('Ugyldigt billed-id.', { status: 400 });
      const image = await dmiMapImageStore.get(id, type);
      return image ? imageResponse(image) : missing();
    }
    if (type === 'climate' && /^\d{3}-\d{8}$/.test(key)) {
      const latest = await dmiMapImageStore.latest(type, key);
      return latest ? imageResponse(latest.image) : missing();
    }
    return new Response('Ugyldig DMI-kortadresse.', { status: 400 });
  } catch (error) {
    console.error('Kunne ikke hente DMI-kortbilledet:', error);
    return new Response('DMI-kortbilledet er ikke tilgængeligt.', {
      status: 500,
      headers: { 'Cache-Control': 'no-store' }
    });
  }
}
