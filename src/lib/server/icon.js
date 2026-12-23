import { cities } from '../cities.js';
import { parseOpenMeteoDaily, parseOpenMeteoPoints } from './open-meteo-points.js';
import { openMeteoHourlyVariables, openMeteoDailyVariables } from './open-meteo-forecast.js';
import { fetchArchivedWeather, isWeatherArchiveOnly } from './raw-weather-fetch.js';
import { openMeteoCache } from './open-meteo-cache.js';

const cacheDuration = 30 * 60 * 1000;

export function createIconClient(fetchImpl = fetchArchivedWeather, now = () => Date.now(), persistentCache = fetchImpl === fetchArchivedWeather ? openMeteoCache : undefined) {
  const cache = new Map();
  const pending = new Map();

  return async function fetchIconForecast(city = cities.aarhus) {
    const archiveOnly = isWeatherArchiveOnly();
    const key = `${city.lat},${city.lon}`;
    const cached = archiveOnly ? undefined : cache.get(key);
    if (cached && now() >= cached.cachedAt && now() - cached.cachedAt < cacheDuration) return cached.data;
    if (!archiveOnly && pending.has(key)) return pending.get(key);

    const request = (async () => {
      const url = new URL('https://api.open-meteo.com/v1/forecast');
      url.search = new URLSearchParams({
        latitude: String(city.lat),
        longitude: String(city.lon),
        hourly: openMeteoHourlyVariables,
        daily: openMeteoDailyVariables,
        models: 'dwd_icon_seamless',
        temperature_unit: 'celsius',
        precipitation_unit: 'mm',
        wind_speed_unit: 'ms',
        timeformat: 'unixtime',
        timezone: 'UTC',
        forecast_days: '16'
      });

      const stored = archiveOnly ? undefined : persistentCache?.get(url.href, now(), cacheDuration);
      if (stored) {
        cache.set(key, { data: stored.forecast, cachedAt: stored.cachedAt });
        return stored.forecast;
      }
      if (!archiveOnly) persistentCache?.assertAvailable(now());
      const response = await fetchImpl(url, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(20_000)
      });
      if (!response.ok) {
        if (!archiveOnly && response.status === 429) persistentCache?.recordRateLimit(now(), response.headers.get('retry-after'));
        throw new Error(`Open-Meteo svarede med HTTP ${response.status}`);
      }

      const data = await response.json();
      const points = parseOpenMeteoPoints(data);
      const daily = parseOpenMeteoDaily(data);
      const result = {
        points,
        ...daily,
        retrievedAt: response.headers.get('x-weather-source-fetched-at') ?? (archiveOnly ? null : new Date(now()).toISOString())
      };
      if (!archiveOnly) {
        const cachedAt = now();
        persistentCache?.set(url.href, cachedAt, result);
        cache.set(key, { data: result, cachedAt });
      }
      return result;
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

export const fetchIconForecast = createIconClient();
