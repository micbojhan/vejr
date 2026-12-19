import { fetchArchivedWeather, isWeatherArchiveOnly } from './raw-weather-fetch.js';

const userAgent = 'Vejr-lokal-dashboard/1.0 (https://github.com/micbojhan/vejr)';
const minimumCacheTime = 30 * 60 * 1000;

export function createMetClient(fetchImpl = fetch, now = () => Date.now()) {
  const cache = new Map();
  const pending = new Map();

  return async function fetchMetJson(url) {
    const archiveOnly = isWeatherArchiveOnly();
    const key = url.toString();
    const previous = archiveOnly ? undefined : cache.get(key);
    if (previous && now() < previous.expiresAt) return previous.data;
    if (!archiveOnly && pending.has(key)) return pending.get(key);

    const request = (async () => {
      const headers = {
        Accept: 'application/geo+json, application/json',
        'User-Agent': userAgent
      };
      if (previous?.lastModified) headers['If-Modified-Since'] = previous.lastModified;

      const response = await fetchImpl(url, {
        headers,
        signal: AbortSignal.timeout(20_000)
      });
      if (!response.ok && response.status !== 304) {
        throw new Error(`${url.host} svarede med HTTP ${response.status}`);
      }
      if (response.status === 304 && !previous) {
        throw new Error(`${url.host} returnerede 304 uden et cachet svar`);
      }
      if (response.status === 203) {
        console.warn(`${url.host} angiver, at vejr-API'et er forældet`);
      }

      const data = response.status === 304 ? previous.data : await response.json();
      const expires = Date.parse(response.headers.get('Expires') ?? '');
      const expiresAt = Math.max(now() + minimumCacheTime, Number.isNaN(expires) ? 0 : expires);
      if (!archiveOnly) {
        cache.set(key, {
          data,
          expiresAt,
          lastModified: response.status === 304
            ? response.headers.get('Last-Modified') ?? previous.lastModified
            : response.headers.get('Last-Modified')
        });
      }
      return data;
    })();

    if (archiveOnly) return request;
    pending.set(key, request);
    try {
      return await request;
    } finally {
      pending.delete(key);
    }
  };
}

export const fetchMetJson = createMetClient(fetchArchivedWeather);

