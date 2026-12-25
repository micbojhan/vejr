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
  const loadEcmwfOpenData = createOpenMeteoForecastClient('ecmwf_ifs025', 'ECMWF IFS Open Data', fetchImpl, now, undefined, 15);
  const loadDwdGlobal = createOpenMeteoForecastClient('dwd_icon_global', 'DWD ICON Global', fetchImpl, now, undefined, 8);
  const loadDwdAicon = createOpenMeteoForecastClient('dwd_aicon_global_native', 'DWD AICON Global', fetchImpl, now, undefined, 8);
  const loadDwdEurope = createOpenMeteoForecastClient('dwd_icon_eu', 'DWD ICON Europe', fetchImpl, now, undefined, 5);
  const loadDwdD2 = createOpenMeteoForecastClient('dwd_icon_d2', 'DWD ICON-D2', fetchImpl, now, undefined, 3);
  const loadDwdD2Ruc = createOpenMeteoForecastClient('dwd_icon_d2_ruc_native', 'DWD ICON-D2 RUC', fetchImpl, now, undefined, 2);
  const loadMeteoFrance = createOpenMeteoForecastClient('meteofrance_seamless', 'Météo-France', fetchImpl, now, undefined, 4);
  const loadMeteoFranceEurope = createOpenMeteoForecastClient('meteofrance_arpege_europe', 'Météo-France ARPEGE Europe', fetchImpl, now, undefined, 4);
  const loadMeteoFranceWorld = createOpenMeteoForecastClient('meteofrance_arpege_world', 'Météo-France ARPEGE World', fetchImpl, now, undefined, 4);
  const loadChmi = createOpenMeteoForecastClient('chmi_aladin_central_europe_2km', 'CHMI ALADIN', fetchImpl, now, undefined, 4);
  const loadGfs = createOpenMeteoForecastClient('ncep_gfs_seamless', 'NOAA GFS', fetchImpl, now);
  const loadGem = createOpenMeteoForecastClient('cmc_gem_seamless', 'Canada GEM', fetchImpl, now, undefined, 10);
  const loadJma = createOpenMeteoForecastClient('jma_seamless', 'JMA', fetchImpl, now, undefined, 11);
  const loadCma = createOpenMeteoForecastClient('cma_grapes_global', 'CMA GRAPES Global', fetchImpl, now, undefined, 10);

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
    fetchEcmwfOpenDataForecast: (city) => cachedForecast(`ecmwf-open-data-${city.id}`, city, loadEcmwfOpenData, globalCacheDuration),
    fetchDwdGlobalForecast: (city) => cachedForecast(`dwd-global-${city.id}`, city, loadDwdGlobal),
    fetchDwdAiconForecast: (city) => cachedForecast(`dwd-aicon-${city.id}`, city, loadDwdAicon),
    fetchDwdEuropeForecast: (city) => cachedForecast(`dwd-europe-${city.id}`, city, loadDwdEurope),
    fetchDwdD2Forecast: (city) => cachedForecast(`dwd-d2-${city.id}`, city, loadDwdD2),
    fetchDwdD2RucForecast: (city) => cachedForecast(`dwd-d2-ruc-${city.id}`, city, loadDwdD2Ruc),
    fetchMeteoFranceForecast: (city) => cachedForecast(`meteofrance-${city.id}`, city, loadMeteoFrance),
    fetchMeteoFranceEuropeForecast: (city) => cachedForecast(`meteofrance-europe-${city.id}`, city, loadMeteoFranceEurope),
    fetchMeteoFranceWorldForecast: (city) => cachedForecast(`meteofrance-world-${city.id}`, city, loadMeteoFranceWorld),
    fetchChmiForecast: (city) => cachedForecast(`chmi-${city.id}`, city, loadChmi),
    fetchGfsForecast: (city) => cachedForecast(`gfs-${city.id}`, city, loadGfs, globalCacheDuration),
    fetchGemForecast: (city) => cachedForecast(`gem-${city.id}`, city, loadGem, globalCacheDuration),
    fetchJmaForecast: (city) => cachedForecast(`jma-${city.id}`, city, loadJma, globalCacheDuration),
    fetchCmaForecast: (city) => cachedForecast(`cma-${city.id}`, city, loadCma, globalCacheDuration)
  };
}

export const {
  fetchKnmiForecast, fetchUkmoForecast, fetchEcmwfForecast, fetchEcmwfOpenDataForecast,
  fetchDwdGlobalForecast, fetchDwdAiconForecast, fetchDwdEuropeForecast, fetchDwdD2Forecast,
  fetchDwdD2RucForecast, fetchMeteoFranceForecast, fetchMeteoFranceEuropeForecast, fetchMeteoFranceWorldForecast,
  fetchChmiForecast, fetchGfsForecast, fetchGemForecast, fetchJmaForecast, fetchCmaForecast
} = createEuropeanForecasts({ fetchImpl: fetchArchivedWeather });
