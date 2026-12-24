import { json } from '@sveltejs/kit';
import { dmiWmsFrameStore, isDmiWmsLayer } from '../../../../lib/server/dmi-wms-frames.js';

export async function GET({ params }) {
  const headers = { 'Cache-Control': 'no-store' };
  if (!isDmiWmsLayer(params.layer)) return json({ error: 'Ugyldigt DMI WMS-lag.' }, { status: 400, headers });
  try {
    return json({ frames: await dmiWmsFrameStore.listRecent(params.layer) }, { headers });
  } catch (error) {
    console.error('Kunne ikke hente DMI’s WMS-billeder:', error);
    return json({ error: 'DMI’s historiske WMS-billeder er ikke tilgængelige.' }, { status: 500, headers });
  }
}
