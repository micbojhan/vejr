import path from 'node:path';
import { createDmiSiteCache } from './dmi-site-cache.js';
import { parseOpenMeteoPoints } from './open-meteo-points.js';
import { ensembleHourlyVariables, fetchArchivedWeather } from './raw-weather-fetch.js';

export function createEnsembleForecastClient({
  fetchImpl = fetchArchivedWeather,
  now = Date.now,
  cache = createDmiSiteCache({ directory: path.resolve('.env.european-forecast-cache'), now })
} = {}) {
  return async function fetchEnsembleForecast(city) {
    const url = new URL('https://ensemble-api.open-meteo.com/v1/ensemble');
    url.search = new URLSearchParams({
      latitude: String(city.lat), longitude: String(city.lon),
      models: 'ncep_gefs05_ensemble_mean', hourly: ensembleHourlyVariables,
      wind_speed_unit: 'ms', timeformat: 'unixtime', timezone: 'UTC', forecast_days: '23'
    });
    const result = await cache(`gefs-ensemble-${city.id}`, async (policy) => {
      policy.setMinimumDelay(30 * 60_000);
      const response = await fetchImpl(url, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(20_000)
      });
      if (!response.ok) throw new Error(`Open-Meteo ensemble svarede med HTTP ${response.status}`);
      const points = parseOpenMeteoPoints(await response.json());
      if (!points.some((point) => Number.isFinite(point.temperature))) {
        throw new Error('NOAA GEFS ensemble har ingen temperaturprognose for stedet');
      }
      policy.setMinimumDelay(6 * 60 * 60_000);
      return {
        points,
        retrievedAt: response.headers.get('x-weather-source-fetched-at') ?? new Date(now()).toISOString()
      };
    });
    if (result.error) throw new Error(result.error);
    return result.data;
  };
}

export const fetchEnsembleForecast = createEnsembleForecastClient();
