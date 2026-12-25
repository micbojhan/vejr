import path from 'node:path';
import { createDmiSiteCache } from './dmi-site-cache.js';
import { forecastTimestamp } from './forecast-timestamp.js';
import { fetchArchivedWeather } from './raw-weather-fetch.js';
import { rawWeatherHistory } from './raw-weather-history.js';
import { applyYrCacheHeaders } from './yr-cache-headers.js';

const finite = (value) => Number.isFinite(value) ? value : null;

function localTime(date, time, formatter) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date ?? '') || !/^\d{2}:\d{2}$/.test(time ?? '')) return null;
  const local = `${date}T${time}:00`;
  const naive = Date.parse(`${local}Z`);
  if (!Number.isFinite(naive) || new Date(naive).toISOString().slice(0, 19) !== local) return null;
  const offsets = new Set([-36, -12, 12, 36].map((hours) => {
    const sample = naive + hours * 3_600_000;
    const parts = Object.fromEntries(formatter.formatToParts(sample).map(({ type, value }) => [type, value]));
    return Date.parse(`${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:00Z`) - sample;
  }));
  const candidates = [...offsets].map((offset) => naive - offset).filter((candidate) => {
    const parts = Object.fromEntries(formatter.formatToParts(candidate).map(({ type, value }) => [type, value]));
    return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:00` === local;
  });
  return candidates.length === 1 ? new Date(candidates[0]).toISOString() : null;
}

export function parseBbcForecast(payload, city) {
  if (!payload || String(payload.location?.id) !== city.bbcId || !Array.isArray(payload.forecasts)) {
    throw new Error('BBC returnerede et ugyldigt prognosesvar');
  }
  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone: city.timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  });
  const points = new Map();
  for (const day of payload.forecasts) {
    if (!Array.isArray(day?.detailed?.reports)) throw new Error('BBC returnerede ugyldige prognosetidspunkter');
    for (const report of day.detailed.reports) {
      const time = localTime(report?.localDate, report?.timeslot, formatter);
      if (!time) continue;
      points.set(time, {
        time,
        temperature: finite(report.temperatureC),
        apparentTemperature: finite(report.feelsLikeTemperatureC),
        windSpeed: Number.isFinite(report.windSpeedKph) ? report.windSpeedKph / 3.6 : null,
        windGust: Number.isFinite(report.gustSpeedKph) ? report.gustSpeedKph / 3.6 : null,
        humidity: finite(report.humidity),
        precipitationProbability: finite(report.precipitationProbabilityInPercent),
        precipitation: null,
        pressure: null,
        cloudCover: null
      });
    }
  }
  const values = [...points.values()].sort((a, b) => a.time.localeCompare(b.time));
  if (!values.some((point) => [point.temperature, point.windSpeed, point.humidity].some(Number.isFinite))) {
    throw new Error('BBC-prognosen indeholder ingen gyldige værdier');
  }
  return { points: values, issuedAt: Number.isFinite(forecastTimestamp(payload.issueDate)) ? payload.issueDate : null };
}

export function createBbcForecastClient({
  fetchImpl = (...args) => fetch(...args),
  cache = createDmiSiteCache({ directory: path.resolve('.env.bbc-forecast-cache') }),
  archive = rawWeatherHistory,
  now = Date.now
} = {}) {
  return async function fetchBbcForecast(city) {
    if (!/^\d+$/.test(city?.bbcId ?? '')) throw new Error('BBC-prognosen er ikke tilgængelig for denne by');
    const url = `https://weather-broker-cdn.api.bbci.co.uk/en/forecast/aggregated/${city.bbcId}`;
    const result = await cache(`forecast-${city.bbcId}`, async (policy) => {
      policy.setMinimumDelay(15 * 60_000);
      policy.setRequestUrl?.(url);
      const response = await fetchImpl(url, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(20_000)
      });
      applyYrCacheHeaders(response.headers, policy);
      const retryAfter = response.headers.get('retry-after');
      if (retryAfter) {
        if (/^\d+$/.test(retryAfter)) policy.setMinimumDelay(Number(retryAfter) * 1000);
        else if (Number.isFinite(Date.parse(retryAfter))) policy.setExpiresAt(Date.parse(retryAfter));
      }
      if (!response.ok) throw new Error(`BBC svarede med HTTP ${response.status}`);
      return parseBbcForecast(await response.json(), city);
    });
    if (result.error) {
      const snapshot = await archive.latest({ source: 'bbc', resource: 'forecast', city: city.id });
      if (!snapshot) throw new Error(result.error);
      const fetchedAt = Date.parse(snapshot.fetchedAt);
      if (!Number.isFinite(fetchedAt) || fetchedAt > now() || now() - fetchedAt > 30 * 24 * 60 * 60_000) {
        throw new Error(`${result.error}; den gemte BBC-prognose er for gammel eller har et ugyldigt hentetidspunkt`);
      }
      const data = parseBbcForecast(JSON.parse(snapshot.payloadJson), city);
      return { ...data, retrievedAt: snapshot.fetchedAt, staleError: result.error };
    }
    return { ...result.data, retrievedAt: result.retrievedAt };
  };
}

export const fetchBbcForecast = createBbcForecastClient({ fetchImpl: fetchArchivedWeather });
