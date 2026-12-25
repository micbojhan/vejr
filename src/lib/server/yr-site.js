import { cities } from '../cities.js';
import { createDmiSiteCache } from './dmi-site-cache.js';
import { fetchArchivedWeather, isLiveWeatherContext, isWeatherArchiveOnly } from './raw-weather-fetch.js';
import { rawWeatherHistory } from './raw-weather-history.js';
import { applyYrCacheHeaders } from './yr-cache-headers.js';
import path from 'node:path';

const origin = 'https://www.yr.no';
// Endpoints were probed around 16:55 Copenhagen time on 19 December 2026.
const initialHoldUntil = Date.parse('2026-12-19T16:10:00Z');
const aarhusProbeExpiry = {
  forecast: Date.parse('2026-12-19T16:11:24Z'),
  warnings: Date.parse('2026-12-19T16:23:26Z'),
  location: Date.parse('2026-12-19T17:13:14Z'),
  celestial: Date.parse('2026-12-19T23:29:23Z')
};
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function validDate(value) {
  if (typeof value !== 'string') return false;
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|[+-]\d{2}:\d{2})$/.exec(value);
  if (!m) return false;
  const [, year, month, day, hour, minute, second, zone] = m;
  const date = new Date(Date.UTC(+year, +month - 1, +day));
  return date.getUTCFullYear() === +year && date.getUTCMonth() === +month - 1 &&
    date.getUTCDate() === +day && +hour <= 23 && +minute <= 59 && +second <= 59 &&
    (zone === 'Z' || (+zone.slice(1, 3) <= 14 && +zone.slice(4, 6) <= 59 &&
      (+zone.slice(1, 3) !== 14 || +zone.slice(4, 6) === 0))) && Number.isFinite(Date.parse(value));
}

export function parseYrSiteWarnings(payload) {
  if (!object(payload) || !object(payload.status) || payload.status.code !== 'Ok' ||
      !Array.isArray(payload.warnings) || payload.warnings.length !== 0) {
    throw new Error('Yr warnings schema is not verified for this response');
  }
  return { warnings: [] };
}

export function parseYrSiteLocation(payload, id) {
  if (!object(payload) || payload.id !== `2-${id}` || typeof payload.name !== 'string' ||
      !object(payload.position) || !Number.isFinite(payload.position.lat) ||
      !Number.isFinite(payload.position.lon) || Math.abs(payload.position.lat) > 90 ||
      Math.abs(payload.position.lon) > 180 || typeof payload.timeZone !== 'string') {
    throw new Error('Invalid Yr location schema');
  }
  try { new Intl.DateTimeFormat('en', { timeZone: payload.timeZone }); }
  catch { throw new Error('Invalid Yr location timezone'); }
  return { id: payload.id, name: payload.name,
    position: { lat: payload.position.lat, lon: payload.position.lon }, timeZone: payload.timeZone };
}

export function parseYrSiteCelestial(payload, timeZone = 'Europe/Copenhagen') {
  const formatter = new Intl.DateTimeFormat('en', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit'
  });
  const dateKey = (value) => {
    const parts = Object.fromEntries(formatter.formatToParts(new Date(value)).map(({ type, value }) => [type, value]));
    return `${parts.year}-${parts.month}-${parts.day}`;
  };
  const days = new Map();
  const ensureDay = (date) => {
    if (!days.has(date)) days.set(date, { date, sun: null, moon: null });
    return days.get(date);
  };
  const project = (input, expectedDate) => {
    for (const [body, types, key] of [
      [input.sun, ['sunrise', 'sunset'], 'sun'],
      [input.moon, ['moonrise', 'moonset'], 'moon']
    ]) {
      if (!object(body) || !Array.isArray(body.events)) continue;
      for (const event of body.events) {
        if (!object(event) || !types.includes(event.type) || !validDate(event.time)) continue;
        const date = dateKey(event.time);
        if (expectedDate && date !== expectedDate) continue;
        const day = ensureDay(date);
        const target = key === 'sun' ? (day.sun ??= { sunrise: null, sunset: null })
          : (day.moon ??= { moonrise: null, moonset: null });
        target[event.type] = event.time;
      }
    }
  };
  if (object(payload) && Array.isArray(payload.days)) {
    for (const day of payload.days) {
      if (!object(day) || !validDate(day.date)) throw new Error('Invalid Yr celestial events schema');
      const date = dateKey(day.date);
      ensureDay(date);
      project(day, date);
    }
  } else if (object(payload) && object(payload.sun) && Array.isArray(payload.sun.events) &&
      object(payload.moon) && Array.isArray(payload.moon.events)) {
    project(payload);
  } else {
    throw new Error('Invalid Yr celestial events schema');
  }
  return { days: [...days.values()].sort((a, b) => a.date.localeCompare(b.date)) };
}

async function getArchivedYrCelestial(cityId, timeZone, archive) {
  const byDate = new Map();
  for (const resource of ['celestial', 'celestial-single-day']) {
    try {
      const snapshot = await archive.latest({ source: 'yr', resource, city: cityId });
      if (!snapshot) continue;
      if (!validDate(snapshot.fetchedAt)) throw new Error('Invalid source retrieval time');
      const parsed = parseYrSiteCelestial(JSON.parse(snapshot.payloadJson), timeZone);
      for (const day of parsed.days) {
        if (!byDate.has(day.date)) byDate.set(day.date, { date: day.date, sun: null, moon: null });
        const current = byDate.get(day.date);
        for (const [body, fields] of [['sun', ['sunrise', 'sunset']], ['moon', ['moonrise', 'moonset']]]) {
          for (const field of fields) {
            const time = day[body]?.[field];
            if (!time) continue;
            current[body] ??= Object.fromEntries(fields.map((name) => [name, null]));
            const previous = current[body][field];
            if (!previous || Date.parse(snapshot.fetchedAt) > Date.parse(previous.retrievedAt)) {
              current[body][field] = { time, retrievedAt: snapshot.fetchedAt, source: resource };
            }
          }
        }
      }
    } catch (error) {
      console.error(`Yr celestial archive failure (${cityId}, ${resource}):`, error);
      return { error: 'Yr celestial-arkivet kunne ikke læses eller fortolkes' };
    }
  }
  if (!byDate.size) return { error: 'Yr celestial-data er ikke tilgængelige i arkivet' };
  return { data: { days: [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date)) } };
}

export function parseYrSiteForecast(payload) {
  if (!object(payload) || !object(payload.status) || payload.status.code !== 'Ok' ||
      !Array.isArray(payload.shortIntervals) || !Array.isArray(payload.longIntervals) ||
      !Array.isArray(payload.dayIntervals) ||
      ![...payload.shortIntervals, ...payload.longIntervals, ...payload.dayIntervals]
        .every((entry) => entry && typeof entry === 'object' && !Array.isArray(entry))) {
    throw new Error('Yr forecast schema is not verified for this response');
  }
  return payload;
}

// Yr's site API does not officially document these units or precipitation intervals.
export function projectYrSiteForecast(payload) {
  parseYrSiteForecast(payload);
  const points = [];
  let previous = -Infinity;
  for (const interval of payload.shortIntervals) {
    if (!validDate(interval.start) || !validDate(interval.end)) continue;
    const time = Date.parse(interval.start);
    if (time % 3_600_000 !== 0 || Date.parse(interval.end) - time !== 3_600_000) continue;
    const temperature = object(interval.temperature) && Number.isFinite(interval.temperature.value)
      ? interval.temperature.value : null;
    const precipitation = object(interval.precipitation) && Number.isFinite(interval.precipitation.value) &&
      interval.precipitation.value >= 0 ? interval.precipitation.value : null;
    const windSpeed = object(interval.wind) && Number.isFinite(interval.wind.speed) && interval.wind.speed >= 0
      ? interval.wind.speed : null;
    if (temperature === null && precipitation === null && windSpeed === null) continue;
    if (time <= previous) throw new Error('Invalid Yr forecast time order');
    previous = time;
    points.push({ time: interval.start, temperature, precipitation, windSpeed });
  }
  if (!points.length) throw new Error('Yr forecast contains no valid hourly points');
  return {
    points,
    units: { temperature: '°C', precipitation: 'mm', windSpeed: 'm/s' },
    precipitationInterval: 'following-hour',
    caveat: 'Enheder og nedbørens tidsinterval er ikke officielt dokumenteret for Yr-endpointet.'
  };
}

export function createYrSiteClient({
  fetchImpl = (...args) => fetch(...args),
  cache = createDmiSiteCache({ directory: path.resolve('.env.yr-site-cache') }),
  archive = rawWeatherHistory,
  now = Date.now
} = {}) {
  async function resource(id, name, suffix, parse) {
    const holdUntil = Math.max(initialHoldUntil, id === '2624652' ? (aarhusProbeExpiry[name] ?? 0) : 0);
    if (!isWeatherArchiveOnly() && now() < holdUntil) return { error: 'Yr afventer udløbet af en tidligere cachefrist' };
    try {
      return await cache(`${name}-${id}`, async (policy) => {
        const url = `${origin}/api/v0/locations/2-${id}${suffix}`;
        policy.setRequestUrl?.(url);
        let response;
        try {
          response = await fetchImpl(url, {
            headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(20_000)
          });
        } catch {
          throw new Error('Yr upstream request failed');
        }
        applyYrCacheHeaders(response.headers, policy);
        if (!response.ok) throw new Error(`Yr upstream HTTP ${response.status}`);
        let payload;
        try { payload = await response.json(); } catch { throw new Error('Yr upstream returned invalid JSON'); }
        return parse(payload);
      });
    } catch (error) {
      console.error('Yr site cache failure:', error);
      return { error: 'Yr cache unavailable; upstream request refused' };
    }
  }

  return async function getYrSite(cityId, { forecastOnly = false, resource: selected } = {}) {
    if (typeof cityId !== 'string' || !Object.hasOwn(cities, cityId)) throw new Error('Unknown city');
    if (selected !== undefined && (!['forecast', 'location', 'warnings', 'celestial'].includes(selected) ||
        (forecastOnly && selected !== 'forecast'))) throw new TypeError('Unknown Yr resource');
    const id = cities[cityId].yrId;
    if (selected && selected !== 'forecast') {
      if (selected === 'location') return { location: await resource(id, 'location', '?language=nb', (payload) => parseYrSiteLocation(payload, id)) };
      if (selected === 'warnings') return { warnings: await resource(id, 'warnings', '/warnings?language=nb', parseYrSiteWarnings) };
      const celestial = isLiveWeatherContext()
        ? await resource(id, 'celestial', '/celestialeventsmultipledays', (payload) => parseYrSiteCelestial(payload, cities[cityId].timeZone))
        : await getArchivedYrCelestial(cityId, cities[cityId].timeZone, archive);
      return { celestial };
    }
    const forecastRequest = resource(id, 'forecast', '/forecast', parseYrSiteForecast);
    const onlyForecast = forecastOnly || selected === 'forecast';
    const celestialRequest = onlyForecast ? null : isLiveWeatherContext()
      ? resource(id, 'celestial', '/celestialeventsmultipledays', (payload) => parseYrSiteCelestial(payload, cities[cityId].timeZone))
      : getArchivedYrCelestial(cityId, cities[cityId].timeZone, archive);
    const [forecast, location, warnings, celestial] = await Promise.all(onlyForecast
      ? [forecastRequest]
      : [
        forecastRequest,
        resource(id, 'location', '?language=nb', (payload) => parseYrSiteLocation(payload, id)),
        resource(id, 'warnings', '/warnings?language=nb', parseYrSiteWarnings),
        celestialRequest
      ]);
    let projected = forecast;
    if (Object.hasOwn(forecast, 'data')) {
      try {
        projected = { data: projectYrSiteForecast(forecast.data), retrievedAt: forecast.retrievedAt };
      } catch (error) {
        projected = { error: error instanceof Error ? error.message : 'Invalid Yr forecast' };
      }
    }
    if (onlyForecast) return { forecast: projected };
    return {
      forecast: projected,
      location,
      warnings,
      celestial
    };
  };
}

export const getYrSite = createYrSiteClient({ fetchImpl: fetchArchivedWeather });
