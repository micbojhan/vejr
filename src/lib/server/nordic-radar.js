import path from 'node:path';
import { createMetCacheStore } from './met-cache-store.js';

const url = 'https://api.met.no/weatherapi/radar/2.0/5level_reflectivity.gif?area=nordic';
const userAgent = 'Vejr-lokal-dashboard/1.0 (https://github.com/micbojhan/vejr)';
const minimumCacheTime = 5 * 60 * 1000;

export function createNordicRadarClient(fetchImpl = fetch, now = () => Date.now(), { directory = path.resolve('.env.met-cache') } = {}) {
  const getCached = createMetCacheStore({ directory, now, failureCooldown: minimumCacheTime });

  async function fetchNordicRadar() {
    const record = await getCached(url, async (previous, { observeResponse }) => {
      const headers = { Accept: 'image/gif', 'User-Agent': userAgent };
      if (previous?.lastModified) headers['If-Modified-Since'] = previous.lastModified;
      const response = await fetchImpl(url, { headers, signal: AbortSignal.timeout(20000) });
      await observeResponse(response.headers);
      if (response.status !== 304 && !response.ok) throw new Error(`MET Norway svarede med HTTP ${response.status}`);
      if (response.status === 304 && !previous) throw new Error('MET Norway returnerede 304 uden et cachet billede');
      if (response.status === 203) console.warn('MET Norway angiver, at radar-API’et er forældet');
      let image = previous ? Buffer.from(previous.payload, 'base64') : undefined;
      if (previous && (image.toString('base64') !== previous.payload ||
          (image.subarray(0, 6).toString('ascii') !== 'GIF89a' && image.subarray(0, 6).toString('ascii') !== 'GIF87a'))) {
        throw new Error('MET cache contains an invalid radar image');
      }
      if (response.status !== 304) {
        if (!response.headers.get('Content-Type')?.toLowerCase().startsWith('image/gif')) {
          throw new Error('MET Norway returnerede ikke et GIF-radarbillede');
        }
        image = Buffer.from(await response.arrayBuffer());
        if (image.subarray(0, 6).toString('ascii') !== 'GIF89a' && image.subarray(0, 6).toString('ascii') !== 'GIF87a') {
          throw new Error('MET Norway returnerede et ugyldigt GIF-radarbillede');
        }
      }
      const expires = Date.parse(response.headers.get('Expires') ?? '');
      return {
        payload: image.toString('base64'),
        lastModified: response.status === 304 ? response.headers.get('Last-Modified') ?? previous.lastModified : response.headers.get('Last-Modified'),
        retrievedAt: response.status === 304 ? previous?.retrievedAt ?? null : new Date(now()).toISOString(),
        expiresAt: Math.max(now() + minimumCacheTime, Number.isNaN(expires) ? 0 : expires)
      };
    });

    const image = Buffer.from(record.payload, 'base64');
    if (image.toString('base64') !== record.payload ||
        (image.subarray(0, 6).toString('ascii') !== 'GIF89a' && image.subarray(0, 6).toString('ascii') !== 'GIF87a')) {
      throw new Error('MET cache contains an invalid radar image');
    }
    return {
      image, lastModified: record.lastModified, expiresAt: record.expiresAt,
      retrievedAt: typeof record.retrievedAt === 'string' && Number.isFinite(Date.parse(record.retrievedAt))
        ? record.retrievedAt : null
    };
  }
  fetchNordicRadar.cleanup = () => getCached.cleanupImage(url, 24 * 60 * 60 * 1000);
  return fetchNordicRadar;
}

export const fetchNordicRadar = createNordicRadarClient((...args) => fetch(...args));
