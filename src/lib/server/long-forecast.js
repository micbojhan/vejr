import { fetchMetJson } from './met.js';
import { cities } from '../cities.js';

export async function fetchLongForecast(getJson = fetchMetJson, city = cities.aarhus) {
  const url = new URL('https://api.met.no/weatherapi/subseasonal/1.0/complete');
  url.search = new URLSearchParams({ lat: String(city.lat), lon: String(city.lon) });
  const data = await getJson(url);
  const timeseries = data.properties?.timeseries;
  if (!Array.isArray(timeseries)) {
    throw new Error('MET Norway returnerede et ugyldigt langtidsprognosesvar');
  }

  const periods = timeseries
    .filter((series) => series.time && !Number.isNaN(Date.parse(series.time)) && series.data?.next_24_hours?.details)
    .slice(0, 21)
    .map((series) => {
      const details = series.data.next_24_hours.details;
      return {
        start: series.time,
        end: new Date(Date.parse(series.time) + 24 * 60 * 60 * 1000).toISOString(),
        minimum: details.air_temperature_min ?? null,
        maximum: details.air_temperature_max ?? null,
        precipitation: details.precipitation_amount ?? null,
        precipitationProbability: details.probability_of_precipitation ?? null,
        frostProbability: details.probability_of_frost ?? null
      };
    });

  return { periods, updatedAt: data.properties.meta?.updated_at ?? null };
}
