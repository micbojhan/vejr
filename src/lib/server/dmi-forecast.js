import { createOpenMeteoForecastClient } from './open-meteo-forecast.js';
import { fetchArchivedWeather } from './raw-weather-fetch.js';

export function createDmiForecastClient(fetchImpl = fetch, now = () => Date.now()) {
  return createOpenMeteoForecastClient('dmi_harmonie_arome_europe', 'DMI-modellen', fetchImpl, now);
}

export const fetchDmiForecast = createDmiForecastClient(fetchArchivedWeather);
