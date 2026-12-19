import { statfs } from 'node:fs/promises';
import path from 'node:path';

const GIB = 1024 ** 3;
export const LOW_SPACE_BYTES = 5 * GIB;

export async function getDiskRetention({ directory = path.resolve('.'), getStats = statfs } = {}) {
  const { bsize, blocks, bavail } = await getStats(directory);
  const freeBytes = Number(bavail) * Number(bsize);
  const totalBytes = Number(blocks) * Number(bsize);
  if (!Number.isFinite(freeBytes) || !Number.isFinite(totalBytes) ||
      freeBytes < 0 || totalBytes <= 0 || freeBytes > totalBytes) {
    throw new Error('Kan ikke bestemme ledig diskplads');
  }
  const lowSpace = freeBytes < LOW_SPACE_BYTES && freeBytes / totalBytes < 0.1;
  return { freeBytes, totalBytes, lowSpace, retentionDays: lowSpace ? 14 : 30 };
}
