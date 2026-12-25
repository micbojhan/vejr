import { json } from '@sveltejs/kit';
import { getBbcMapObservations } from '../../../../lib/server/bbc-maps.js';

export async function GET({ url }) {
  const locations = url.searchParams.get('locations');
  if (locations === null) {
    return json({ error: 'Angiv BBC-sted-id’er i locations-parameteren.' }, {
      status: 400,
      headers: { 'Cache-Control': 'no-store' }
    });
  }
  try {
    return json(await getBbcMapObservations(locations), { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    const invalid = error instanceof TypeError;
    if (!invalid) console.error('Could not load BBC map observations:', error);
    return json({ error: invalid ? 'Ugyldige BBC-sted-id’er.' : 'BBC-kortobservationer er ikke tilgængelige.' }, {
      status: invalid ? 400 : 503,
      headers: { 'Cache-Control': 'no-store' }
    });
  }
}
