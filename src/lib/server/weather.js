import { cities } from '../cities.js';
import { stationForCity } from '../stations.js';
import { collectArchiveTimestamps, fetchArchivedWeather, isObservationArchiveOnly } from './raw-weather-fetch.js';

const userAgent = 'Vejr-lokal-dashboard/1.0 (https://github.com/micbojhan/vejr)';
const observationCacheDuration = 5 * 60 * 1000;
const observationParameters = [
  'temp_dry', 'precip_past1h', 'humidity', 'pressure_at_sea',
  'wind_speed', 'wind_dir', 'temp_dew', 'wind_gust_always_past1h'
];
const additionalObservationParameters = ['wind_max', 'sun_last1h_glob', 'radia_glob_past1h'];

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

async function fetchObservation(parameterId, stationId, fetchImpl, { wait, spacing = 0, random = Math.random, shouldStop = () => false } = {}) {
  const url = new URL('https://opendataapi.dmi.dk/v2/metObs/collections/observation/items');
  const now = Date.now();
  url.search = new URLSearchParams({
    stationId,
    parameterId,
    limit: '1000',
    sortorder: 'observed,DESC',
    datetime: `${new Date(now - 24 * 60 * 60 * 1000).toISOString()}/${new Date(now).toISOString()}`
  });

  let first;
  let offset = 0;
  for (let page = 0; page < 20; page++) {
    if (shouldStop()) throw new Error('DMI observation collection interrupted by shutdown');
    if (page) {
      if (wait && spacing > 0) await wait(spacing * (1 + random() * 2));
      url.searchParams.set('offset', String(offset));
    }
    if (shouldStop()) throw new Error('DMI observation collection interrupted by shutdown');
    const data = await fetchJson(url, fetchImpl);
    if (!Array.isArray(data.features) || data.features.length > 1000) {
      throw new Error('DMI returnerede et ugyldigt observationssvar');
    }
    if (!page) first = data.features[0];
    offset += data.features.length;
    const hasNext = Array.isArray(data.links) && data.links.some((link) => link?.rel === 'next');
    if (isObservationArchiveOnly() || !data.features.length || (!hasNext && data.features.length < 1000)) break;
    if (page === 19) throw new Error('DMI-observationer overskred sidegrænsen');
  }
  if (!first) return null;

  const properties = first.properties ?? {};
  if (properties.stationId !== stationId ||
      (properties.parameterId != null && properties.parameterId !== parameterId)) {
    throw new Error('DMI returnerede en observation for en anden station eller parameter');
  }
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

export async function fetchMetForecast(getJson, city, { includeAll = false } = {}) {
  const url = new URL('https://api.met.no/weatherapi/locationforecast/2.0/complete');
  url.search = new URLSearchParams({ lat: String(city.lat), lon: String(city.lon) });
  const data = await getJson(url);
  const timeseries = data.properties?.timeseries;
  if (!Array.isArray(timeseries) || timeseries.length === 0) {
    throw new Error('MET Norway returnerede et ugyldigt prognosesvar');
  }

  const forecastAll = timeseries.filter((series) => series.time != null).map((series) => {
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
    timeZone: city.timeZone ?? 'Europe/Copenhagen',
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
    forecast: forecastAll.slice(0, 24),
    forecastExtended: forecastAll.slice(0, 50),
    ...(includeAll ? { forecastAll } : {}),
    dailyForecast: [...days.values()].slice(0, 10),
    forecastUpdatedAt: data.properties.meta?.updated_at ?? null
  };
}

async function fetchObservations(fetchImpl, stationId = stationForCity('aarhus').id, { wait, spacing = 0, random = Math.random, includeAdditional = false, shouldStop = () => false } = {}) {
  const load = async () => {
    const observations = {};
    const errors = {};
    const parameters = includeAdditional ? [...observationParameters, ...additionalObservationParameters] : observationParameters;
    for (const [index, parameterId] of parameters.entries()) {
      if (shouldStop()) throw new Error('DMI observation collection interrupted by shutdown');
      if (index && wait && spacing > 0) await wait(spacing * (1 + random() * 2));
      if (shouldStop()) throw new Error('DMI observation collection interrupted by shutdown');
      try {
        observations[parameterId] = await fetchObservation(parameterId, stationId, fetchImpl, { wait, spacing, random, shouldStop });
      } catch (error) {
        errors[parameterId] = error.message;
      }
    }
    return { observations, errors };
  };
  const archiveOnly = isObservationArchiveOnly();
  const { data, fetchedAt } = archiveOnly
    ? await collectArchiveTimestamps(load)
    : { data: await load(), fetchedAt: null };
  const errors = Object.entries(data.errors);
  return {
    stationId,
    observations: data.observations,
    updatedAt: archiveOnly ? fetchedAt : new Date().toISOString(),
    ...(errors.length ? {
      observationError: `DMI-observationer kunne ikke hentes: ${errors.map(([id, message]) => `${id}: ${message}`).join('; ')}`,
      observationErrors: data.errors
    } : {})
  };
}

export function createObservationClient(fetchImpl = fetchArchivedWeather, now = () => Date.now()) {
  const cache = new Map();
  const pending = new Map();

  return async function getObservations(stationId = stationForCity('aarhus').id, options) {
    if (isObservationArchiveOnly()) {
      return fetchObservations(fetchImpl, stationId, options);
    }
    const cached = cache.get(stationId);
    if (cached && now() - cached.cachedAt < observationCacheDuration) return cached.data;
    if (pending.has(stationId)) return pending.get(stationId);

    const request = (async () => {
      const observations = await fetchObservations(fetchImpl, stationId, options);
      cache.set(stationId, { data: observations, cachedAt: now() });
      return observations;
    })();
    pending.set(stationId, request);

    try {
      return await request;
    } finally {
      pending.delete(stationId);
    }
  };
}

export const fetchDmiObservations = createObservationClient(fetchArchivedWeather);

export async function fetchWeather(fetchImpl = fetchArchivedWeather, getMetJson = (url) => fetchJson(url, fetchImpl), getObservations = (stationId) => fetchObservations(fetchImpl, stationId), city = cities.aarhus, stationId = stationForCity(city.id)?.id) {
  const hasDmiCoverage = city.coverage?.dmi !== false;
  const [observationData, forecastData] = await Promise.all([
    hasDmiCoverage
      ? Promise.resolve().then(() => getObservations(stationId)).catch((error) => ({
        observations: {}, updatedAt: null, observationError: `DMI-observationer kunne ikke hentes: ${error.message}`
      }))
      : Promise.resolve({
        observations: {}, updatedAt: null, stationId: null,
        observationError: 'DMI-stationsmålinger er ikke tilgængelige uden for DMI’s dækningsområde.'
      }),
    fetchMetForecast(getMetJson, city, { includeAll: true }).catch((error) => ({
      forecast: [], forecastExtended: [], forecastAll: [], dailyForecast: [], forecastUpdatedAt: null,
      forecastError: `MET-prognosen kunne ikke hentes: ${error.message}`
    }))
  ]);

  return {
    ...observationData,
    ...forecastData,
    stationId: hasDmiCoverage ? stationId : null
  };
}
