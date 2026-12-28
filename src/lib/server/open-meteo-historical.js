import { cities } from '../cities.js';
import { LEGACY_LONG_GRAPH_HISTORY_HOURS } from '../graph-history-range.js';
import { fetchArchivedWeather } from './raw-weather-fetch.js';
import { parseOpenMeteoPoints } from './open-meteo-points.js';

const HOUR = 3_600_000;
const hourly = 'temperature_2m,apparent_temperature,precipitation,wind_speed_10m,cloud_cover,relative_humidity_2m,pressure_msl';

export function historicalWeatherUrl(city, now = Date.now()) {
  if (!city || !Number.isFinite(city.lat) || !Number.isFinite(city.lon) || !Number.isFinite(now)) {
    throw new TypeError('Invalid historical weather request');
  }
  const start = new Date(Math.floor((now - LEGACY_LONG_GRAPH_HISTORY_HOURS * HOUR) / HOUR) * HOUR);
  const end = new Date(now);
  const url = new URL('https://archive-api.open-meteo.com/v1/archive');
  url.searchParams.set('latitude', String(city.lat));
  url.searchParams.set('longitude', String(city.lon));
  url.searchParams.set('start_date', start.toISOString().slice(0, 10));
  url.searchParams.set('end_date', end.toISOString().slice(0, 10));
  url.searchParams.set('hourly', hourly);
  url.searchParams.set('timezone', 'UTC');
  url.searchParams.set('timeformat', 'unixtime');
  url.searchParams.set('wind_speed_unit', 'ms');
  url.searchParams.set('models', 'ecmwf_ifs025');
  return url;
}

export function createOpenMeteoHistoricalClient({
  fetchImpl = fetchArchivedWeather,
  now = Date.now
} = {}) {
  return async function fetchHistoricalWeather(city = cities.hurghada) {
    const requestTime = now();
    const url = historicalWeatherUrl(city, requestTime);
    const response = await fetchImpl(url);
    if (!response.ok) throw new Error(`Open-Meteo historisk vejrdata svarede HTTP ${response.status}`);
    const data = await response.json();
    const points = parseOpenMeteoPoints(data).filter((point) =>
      Date.parse(point.time) + HOUR <= requestTime);
    if (!points.some((point) => Number.isFinite(point.temperature) ||
        Number.isFinite(point.precipitation) || Number.isFinite(point.windSpeed))) {
      throw new Error('Open-Meteo historisk vejrdata indeholder ingen afsluttede målinger');
    }
    return {
      points,
      retrievedAt: new Date(requestTime).toISOString(),
      model: 'ecmwf_ifs025'
    };
  };
}

export const fetchHistoricalWeather = createOpenMeteoHistoricalClient();
