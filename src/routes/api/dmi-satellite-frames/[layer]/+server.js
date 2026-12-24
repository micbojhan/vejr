import { json } from '@sveltejs/kit';
import { dmiSatelliteFrameStore, isSatelliteLayer } from '../../../../lib/server/dmi-satellite-frames.js';

export async function GET({ params }) {
  const headers = { 'Cache-Control': 'no-store' };
  if (!isSatelliteLayer(params.layer)) return json({ error: 'Ugyldigt satellitlag.' }, { status: 400, headers });
  try {
    return json({ frames: await dmiSatelliteFrameStore.listRecent(params.layer) }, { headers });
  } catch (error) {
    console.error('Kunne ikke hente DMI’s satellitbilleder:', error);
    return json({ error: 'DMI’s historiske satellitbilleder er ikke tilgængelige.' }, { status: 500, headers });
  }
}
