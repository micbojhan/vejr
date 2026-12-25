import path from 'node:path';
import { createDmiSiteCache } from './dmi-site-cache.js';
import { createOpenMeteoForecastClient } from './open-meteo-forecast.js';
import { fetchArchivedWeather } from './raw-weather-fetch.js';

const cacheDuration = 30 * 60 * 1000;

export function createEuropeanForecasts({
  fetchImpl = (...args) => fetch(...args),
  now = Date.now,
  cache = createDmiSiteCache({ directory: path.resolve('.env.european-forecast-cache'), now })
} = {}) {
  const loadKnmi = createOpenMeteoForecastClient('knmi_harmonie_arome_europe', 'KNMI-modellen', fetchImpl, now);
  const loadUkmo = createOpenMeteoForecastClient('ukmo_global_deterministic_10km', 'Met Office-modellen', fetchImpl, now);
  const loadEcmwf = createOpenMeteoForecastClient('ecmwf_ifs', 'ECMWF IFS', fetchImpl, now, undefined, 15);

  async function cachedForecast(key, city, load) {
    const result = await cache(key, async (policy) => {
      policy.setMinimumDelay(cacheDuration);
      return load(city);
    });
    if (result.error) throw new Error(result.error);
    return result.data;
  }

  return {
    fetchKnmiForecast: (city) => cachedForecast(`knmi-${city.id}`, city, loadKnmi),
    fetchUkmoForecast: (city) => cachedForecast(`ukmo-${city.id}`, city, loadUkmo),
    fetchEcmwfForecast: (city) => cachedForecast(`ecmwf-${city.id}`, city, loadEcmwf)
  };
}

export const { fetchKnmiForecast, fetchUkmoForecast, fetchEcmwfForecast } = createEuropeanForecasts({ fetchImpl: fetchArchivedWeather });
