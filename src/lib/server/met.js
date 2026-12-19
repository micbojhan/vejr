import path from 'node:path';
import { fetchArchivedWeather, isWeatherArchiveOnly } from './raw-weather-fetch.js';
import { createMetCacheStore } from './met-cache-store.js';

const userAgent = 'Vejr-lokal-dashboard/1.0 (https://github.com/micbojhan/vejr)';
const minimumCacheTime = 30 * 60 * 1000;

export function createMetClient(fetchImpl = fetch, now = () => Date.now(), { directory = path.resolve('.env.met-cache') } = {}) {
  const getCached = createMetCacheStore({ directory, now, failureCooldown: minimumCacheTime });

  return async function fetchMetJson(url) {
    const archiveOnly = isWeatherArchiveOnly();
    const load = async (previous, { observeResponse = () => {} } = {}) => {
      const headers = {
        Accept: 'application/geo+json, application/json',
        'User-Agent': userAgent
      };
      if (previous?.lastModified) headers['If-Modified-Since'] = previous.lastModified;

      const response = await fetchImpl(url, {
        headers,
        signal: AbortSignal.timeout(20_000)
      });
      await observeResponse(response.headers);
      if (!response.ok && response.status !== 304) {
        throw new Error(`${url.host} svarede med HTTP ${response.status}`);
      }
      if (response.status === 304 && !previous) {
        throw new Error(`${url.host} returnerede 304 uden et cachet svar`);
      }
      if (response.status === 203) {
        console.warn(`${url.host} angiver, at vejr-API'et er forældet`);
      }

      const data = response.status === 304 ? previous?.payload : await response.json();
      const expires = Date.parse(response.headers.get('Expires') ?? '');
      return {
        payload: data,
        expiresAt: Math.max(now() + minimumCacheTime, Number.isNaN(expires) ? 0 : expires),
        lastModified: response.status === 304
          ? response.headers.get('Last-Modified') ?? previous.lastModified
          : response.headers.get('Last-Modified')
      };
    };

    if (archiveOnly) return (await load()).payload;
    return (await getCached(url.toString(), load)).payload;
  };
}

export const fetchMetJson = createMetClient(fetchArchivedWeather);

