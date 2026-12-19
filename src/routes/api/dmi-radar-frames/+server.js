import { json } from '@sveltejs/kit';
import { dmiRadarFrameStore } from '../../../lib/server/dmi-radar-frames.js';

export async function GET() {
  try {
    return json({ frames: await dmiRadarFrameStore.listRecent() }, {
      headers: { 'Cache-Control': 'no-store' }
    });
  } catch (error) {
    console.error('Kunne ikke hente DMI’s radarkortbilleder:', error);
    return json({ error: 'DMI’s historiske radarkort er ikke tilgængelige.' }, {
      status: 500,
      headers: { 'Cache-Control': 'no-store' }
    });
  }
}
