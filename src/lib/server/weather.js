import { cities } from '../cities.js';
import { collectArchiveTimestamps, fetchArchivedWeather, isWeatherArchiveOnly } from './raw-weather-fetch.js';

const userAgent = 'Vejr-lokal-dashboard/1.0 (https://github.com/micbojhan/vejr)';
const observationCacheDuration = 5 * 60 * 1000;
const observationParameters = [
  ['temp_dry', '06072'],
  ['precip_past1h', '06072'],
  ['humidity', '06072'],
  ['pressure_at_sea', '06072'],
  ['wind_speed', '06072'],
  ['wind_dir', '06072'],
  ['temp_dew', '06072'],
  ['wind_gust_always_past1h', '06072']
];

async function fetchJson(url, fetchImpl) {
  const response = await fetchImpl(url, {
    headers: {
      Accept: 'application/geo+json, application/json',
      'User-Agent': userAgent
    },
    signal: AbortSignal.timeout(20_000)
  });

  if (!response.ok) {
    throw new Error(`${url.host} svarede med HTTP ${response.status}`);
  }

  return response.json();
}

async function fetchObservation(parameterId, stationId, fetchImpl) {
  const url = new URL('https://opendataapi.dmi.dk/v2/metObs/collections/observation/items');
  const now = Date.now();
  url.search = new URLSearchParams({
    stationId,
    parameterId,
    limit: '100',
    sortorder: 'observed,DESC',
    datetime: `${new Date(now - 24 * 60 * 60 * 1000).toISOString()}/${new Date(now).toISOString()}`
  });

  const data = await fetchJson(url, fetchImpl);
  if (!Array.isArray(data.features)) {
    throw new Error('DMI returnerede et ugyldigt observationssvar');
  }
  if (data.features.length === 0) return null;

  const properties = data.features[0].properties ?? {};
  let value = properties.value ?? null;
  if (typeof value === 'string') {
    const normalized = value.trim().replace(',', '.');
    value = normalized !== '' && Number.isFinite(Number(normalized)) ? Number(normalized) : null;
  }

  return {
    value,
    observed: properties.observed ?? null,
    stationId: properties.stationId ?? null
  };
}

export async function fetchMetForecast(getJson, city) {
  const url = new URL('https://api.met.no/weatherapi/locationforecast/2.0/complete');
  url.search = new URLSearchParams({ lat: String(city.lat), lon: String(city.lon) });
  const data = await getJson(url);
  const timeseries = data.properties?.timeseries;
  if (!Array.isArray(timeseries)) {
    throw new Error('MET Norway returnerede et ugyldigt prognosesvar');
  }

  const forecastExtended = timeseries.filter((series) => series.time != null).slice(0, 50).map((series) => {
    const details = series.data?.instant?.details ?? {};
    const nextHour = series.data?.next_1_hours?.details ?? {};
    return {
      time: series.time,
      temperature: details.air_temperature ?? null,
      apparentTemperature: details.apparent_air_temperature ?? null,
      windSpeed: details.wind_speed ?? null,
      windGust: details.wind_speed_of_gust ?? null,
      windDirection: details.wind_from_direction ?? null,
      humidity: details.relative_humidity ?? null,
      pressure: details.air_pressure_at_sea_level ?? null,
      cloudCover: details.cloud_area_fraction ?? null,
      precipitation: nextHour.precipitation_amount ?? null,
      precipitationProbability: nextHour.probability_of_precipitation ?? null
    };
  });

  const dateFormatter = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Europe/Copenhagen',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  });
  const days = new Map();
  for (const series of timeseries) {
    const temperature = series.data?.instant?.details?.air_temperature;
    if (!series.time || !Number.isFinite(temperature)) continue;
    const time = new Date(series.time);
    if (Number.isNaN(time.getTime())) continue;
    const date = dateFormatter.format(time);
    const day = days.get(date);
    if (day) {
      day.minimum = Math.min(day.minimum, temperature);
      day.maximum = Math.max(day.maximum, temperature);
    } else {
      days.set(date, { date, minimum: temperature, maximum: temperature });
    }
  }

  return {
    forecast: forecastExtended.slice(0, 24),
    forecastExtended,
    dailyForecast: [...days.values()].slice(0, 10),
    forecastUpdatedAt: data.properties.meta?.updated_at ?? null
  };
}

async function fetchObservations(fetchImpl) {
  const load = () => Promise.all(observationParameters.map(([parameterId, stationId]) =>
    fetchObservation(parameterId, stationId, fetchImpl)
  ));
  const archiveOnly = isWeatherArchiveOnly();
  const { data: values, fetchedAt } = archiveOnly
    ? await collectArchiveTimestamps(load)
    : { data: await load(), fetchedAt: null };
  return {
    observations: Object.fromEntries(observationParameters.map(([parameterId], index) => [parameterId, values[index]])),
    updatedAt: archiveOnly ? fetchedAt : new Date().toISOString()
  };
}

export function createObservationClient(fetchImpl = fetch, now = () => Date.now()) {
  let cached;
  let cachedAt;
  let pending;

  return async function getObservations() {
    if (isWeatherArchiveOnly()) {
      return fetchObservations(fetchImpl);
    }
    if (cached && now() - cachedAt < observationCacheDuration) return cached;
    if (pending) return pending;

    pending = (async () => {
      const observations = await fetchObservations(fetchImpl);
      cached = observations;
      cachedAt = now();
      return observations;
    })();

    try {
      return await pending;
    } finally {
      pending = undefined;
    }
  };
}

export const fetchDmiObservations = createObservationClient(fetchArchivedWeather);

export async function fetchWeather(fetchImpl = fetchArchivedWeather, getMetJson = (url) => fetchJson(url, fetchImpl), getObservations = () => fetchObservations(fetchImpl), city = cities.aarhus) {
  const [observationData, forecastData] = await Promise.all([
    getObservations(),
    fetchMetForecast(getMetJson, city)
  ]);

  return {
    ...observationData,
    ...forecastData,
  };
}
