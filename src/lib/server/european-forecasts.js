import path from 'node:path';
import { createDmiSiteCache } from './dmi-site-cache.js';
import { createOpenMeteoForecastClient } from './open-meteo-forecast.js';
import { fetchArchivedWeather } from './raw-weather-fetch.js';

const cacheDuration = 30 * 60 * 1000;
const globalCacheDuration = 2 * 60 * 60 * 1000;

export function createEuropeanForecasts({
  fetchImpl = (...args) => fetch(...args),
  now = Date.now,
  cache = createDmiSiteCache({ directory: path.resolve('.env.european-forecast-cache'), now })
} = {}) {
  const loadKnmi = createOpenMeteoForecastClient('knmi_harmonie_arome_europe', 'KNMI-modellen', fetchImpl, now);
  const loadUkmo = createOpenMeteoForecastClient('ukmo_global_deterministic_10km', 'Met Office-modellen', fetchImpl, now);
  const loadEcmwf = createOpenMeteoForecastClient('ecmwf_ifs', 'ECMWF IFS', fetchImpl, now, undefined, 15);
  const loadMeteoFrance = createOpenMeteoForecastClient('meteofrance_seamless', 'Météo-France', fetchImpl, now, undefined, 4);
  const loadChmi = createOpenMeteoForecastClient('chmi_aladin_central_europe_2km', 'CHMI ALADIN', fetchImpl, now, undefined, 4);
  const loadGfs = createOpenMeteoForecastClient('ncep_gfs_seamless', 'NOAA GFS', fetchImpl, now);
  const loadGem = createOpenMeteoForecastClient('cmc_gem_seamless', 'Canada GEM', fetchImpl, now, undefined, 10);
  const loadJma = createOpenMeteoForecastClient('jma_seamless', 'JMA', fetchImpl, now, undefined, 11);

  async function cachedForecast(key, city, load, successDuration = cacheDuration) {
    const result = await cache(key, async (policy) => {
      policy.setMinimumDelay(cacheDuration);
      const forecast = await load(city);
      policy.setMinimumDelay(successDuration);
      return forecast;
    });
    if (result.error) throw new Error(result.error);
    return result.data;
  }

  return {
    fetchKnmiForecast: (city) => cachedForecast(`knmi-${city.id}`, city, loadKnmi),
    fetchUkmoForecast: (city) => cachedForecast(`ukmo-${city.id}`, city, loadUkmo),
    fetchEcmwfForecast: (city) => cachedForecast(`ecmwf-${city.id}`, city, loadEcmwf),
    fetchMeteoFranceForecast: (city) => cachedForecast(`meteofrance-${city.id}`, city, loadMeteoFrance),
    fetchChmiForecast: (city) => cachedForecast(`chmi-${city.id}`, city, loadChmi),
    fetchGfsForecast: (city) => cachedForecast(`gfs-${city.id}`, city, loadGfs, globalCacheDuration),
    fetchGemForecast: (city) => cachedForecast(`gem-${city.id}`, city, loadGem, globalCacheDuration),
    fetchJmaForecast: (city) => cachedForecast(`jma-${city.id}`, city, loadJma, globalCacheDuration)
  };
}

export const {
  fetchKnmiForecast, fetchUkmoForecast, fetchEcmwfForecast, fetchMeteoFranceForecast, fetchChmiForecast,
  fetchGfsForecast, fetchGemForecast, fetchJmaForecast
} = createEuropeanForecasts({ fetchImpl: fetchArchivedWeather });
