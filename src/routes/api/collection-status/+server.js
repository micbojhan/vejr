import { json } from '@sveltejs/kit';
import { collectionStatus } from '../../../lib/server/collection-status.js';
import { getDiskRetention } from '../../../lib/server/disk-retention.js';

export async function GET() {
  try {
    const [jobs, disk] = await Promise.all([collectionStatus.list(), getDiskRetention()]);
    return json({ jobs, disk }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('Kunne ikke hente driftsstatus:', error);
    return json({ error: 'Driftsstatus kunne ikke hentes. Se serverloggen.' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } });
  }
}
