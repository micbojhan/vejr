const url = 'https://api.met.no/weatherapi/radar/2.0/5level_reflectivity.gif?area=nordic';
const userAgent = 'Vejr-lokal-dashboard/1.0 (https://github.com/micbojhan/vejr)';
const minimumCacheTime = 5 * 60 * 1000;

export function createNordicRadarClient(fetchImpl = fetch, now = () => Date.now()) {
  let cached;
  let pending;

  return async function fetchNordicRadar() {
    if (cached && now() < cached.expiresAt) return cached;
    if (pending) return pending;
    pending = (async () => {
      const headers = { Accept: 'image/gif', 'User-Agent': userAgent };
      if (cached?.lastModified) headers['If-Modified-Since'] = cached.lastModified;
      const response = await fetchImpl(url, { headers, signal: AbortSignal.timeout(20000) });
      if (response.status !== 304 && !response.ok) throw new Error(`MET Norway svarede med HTTP ${response.status}`);
      if (response.status === 304 && !cached) throw new Error('MET Norway returnerede 304 uden et cachet billede');
      if (response.status === 203) console.warn('MET Norway angiver, at radar-API’et er forældet');
      let image = cached?.image;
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
      cached = {
        image,
        lastModified: response.status === 304 ? response.headers.get('Last-Modified') ?? cached.lastModified : response.headers.get('Last-Modified'),
        expiresAt: Math.max(now() + minimumCacheTime, Number.isNaN(expires) ? 0 : expires)
      };
      return cached;
    })();
    try {
      return await pending;
    } finally {
      pending = undefined;
    }
  };
}

export const fetchNordicRadar = createNordicRadarClient((...args) => fetch(...args));
