import { createOpenMeteoForecastClient } from './open-meteo-forecast.js';
import { fetchArchivedWeather } from './raw-weather-fetch.js';

export function createMetModelClient(fetchImpl = fetch, now = () => Date.now()) {
  return createOpenMeteoForecastClient('metno_nordic', 'MET Nordic-modellen', fetchImpl, now);
}

export const fetchMetModel = createMetModelClient(fetchArchivedWeather);
