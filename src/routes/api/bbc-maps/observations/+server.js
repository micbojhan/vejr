import { json } from '@sveltejs/kit';
import { getBbcMapObservations } from '../../../../lib/server/bbc-maps.js';

export async function GET({ url }) {
  const locations = url.searchParams.get('locations');
  if (locations === null) {
    return json({ error: 'Provide BBC location IDs in the locations parameter.' }, {
      status: 400,
      headers: { 'Cache-Control': 'no-store' }
    });
  }
  try {
    return json(await getBbcMapObservations(locations), { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    const invalid = error instanceof TypeError;
    if (!invalid) console.error('Could not load BBC map observations:', error);
    return json({ error: invalid ? error.message : 'BBC map observations are not available.' }, {
      status: invalid ? 400 : 503,
      headers: { 'Cache-Control': 'no-store' }
    });
  }
}
