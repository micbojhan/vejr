import { cities } from '../cities.js';
import { createDmiSiteCache } from './dmi-site-cache.js';
import { fetchArchivedWeather } from './raw-weather-fetch.js';

const origin = 'https://www.dmi.dk';
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const finite = (value) => Number.isFinite(value) ? value : null;

function iso(value) {
  if (typeof value !== 'string') return false;
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$/.exec(value);
  if (!m) return false;
  const [, y, month, day, hour, minute, second, zone] = m;
  const date = new Date(Date.UTC(+y, +month - 1, +day));
  if (date.getUTCFullYear() !== +y || date.getUTCMonth() !== +month - 1 || date.getUTCDate() !== +day ||
      +hour > 23 || +minute > 59 || +second > 59) return false;
  if (zone !== 'Z' && (+zone.slice(1, 3) > 14 || +zone.slice(4, 6) > 59 ||
      (+zone.slice(1, 3) === 14 && +zone.slice(4, 6) !== 0))) return false;
  return Number.isFinite(Date.parse(value));
}

export function parseDmiSiteForecast(payload, id) {
  if (!object(payload) || String(payload.id) !== id || !Array.isArray(payload.timeserie) ||
      typeof payload.timezone !== 'string') throw new Error('Invalid DMI forecast schema');
  try { new Intl.DateTimeFormat('en', { timeZone: payload.timezone }); } catch { throw new Error('Invalid DMI forecast timezone'); }
  const points = [];
  let lastTime = -Infinity;
  for (let i = 0; i < payload.timeserie.length; i++) {
    const row = payload.timeserie[i];
    if (!object(row) || !iso(row.localTimeIso)) continue;
    const time = Date.parse(row.localTimeIso);
    if (time <= lastTime) throw new Error('Invalid DMI forecast time order');
    lastTime = time;
    const next = payload.timeserie[i + 1];
    const precipitation = object(next) && iso(next.localTimeIso) && Date.parse(next.localTimeIso) - time === 3_600_000
      ? finite(next.precip1) : null;
    points.push({
      time: row.localTimeIso,
      temperature: finite(row.temp), windSpeed: finite(row.windSpeed),
      windGust: finite(row.windGust), humidity: finite(row.humidity),
      pressure: null, precipitation,
      cloudCover: null, apparentTemperature: null
    });
  }
  if (!points.some((p) => [p.temperature, p.windSpeed, p.windGust, p.humidity, p.pressure, p.precipitation].some(Number.isFinite))) {
    throw new Error('DMI forecast contains no usable values');
  }
  return { points };
}

export function parseDmiSiteLocation(payload) {
  if (!object(payload) || !object(payload.regionalForecast) || !Array.isArray(payload.sun)) {
    throw new Error('Invalid DMI location schema');
  }
  const r = payload.regionalForecast;
  let regionalForecast = null;
  if (Object.keys(r).length) {
    if (typeof r.headline !== 'string' || typeof r.weatherForecast !== 'string') {
      throw new Error('Invalid DMI regional forecast');
    }
    regionalForecast = {};
    for (const key of ['area', 'headline', 'date', 'valid', 'weatherForecast']) {
      if (r[key] != null && typeof r[key] !== 'string') throw new Error('Invalid DMI regional forecast');
      regionalForecast[key] = r[key] ?? null;
    }
  }
  const sun = payload.sun.map((entry) => {
    if (!object(entry) || typeof entry.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(entry.date) ||
        !iso(entry.localSunUp) || !iso(entry.localSunDown) ||
        !entry.localSunUp.startsWith(entry.date) || !entry.localSunDown.startsWith(entry.date) ||
        !Number.isFinite(entry.dayLengthSeconds) || entry.dayLengthSeconds < 0 ||
        entry.dayLengthSeconds > 86400) throw new Error('Invalid DMI sun data');
    return { date: entry.date, localSunUp: entry.localSunUp, localSunDown: entry.localSunDown,
      dayLengthSeconds: entry.dayLengthSeconds };
  });
  return { regionalForecast, sun };
}

export function parseDmiSiteWarnings(payload) {
  if (!object(payload) || !Array.isArray(payload.warnings) ||
      !payload.warnings.every((warning) => object(warning) && Object.keys(warning).length > 0)) {
    throw new Error('Invalid DMI warnings schema');
  }
  return payload;
}

export function parseDmiSiteSeaLevel(payload, type) {
  const entry = Array.isArray(payload) && payload.length === 1 ? payload[0] : null;
  if (!object(entry) || entry.stationId !== '22331' || !Array.isArray(entry.values) ||
      (type === 'obs' ? entry.dataType !== 'observationdata' : entry.dataType !== 'model data for arima and dkss') ||
      !iso(entry.generatedTime)) throw new Error('Invalid DMI sea-level schema');
  const values = entry.values.filter((value) => object(value) && iso(value.time) && Number.isFinite(value.value))
    .map((value) => ({ time: value.time, value: value.value, tide: finite(value.tide) }));
  if (!values.length) throw new Error('DMI sea-level data contains no usable values');
  return { generatedTime: entry.generatedTime, values };
}

export function createDmiSiteClient({ fetchImpl = (...args) => fetch(...args), cache = createDmiSiteCache() } = {}) {
  function verifiedForecast(result) {
    if (!result.data) return result;
    return { ...result, data: { points: result.data.points.map((point) => ({ ...point, pressure: null })) } };
  }

  async function resource(key, url, parse) {
    try {
      return await cache(key, async (policy) => {
        policy.setRequestUrl?.(url);
        let response;
        try {
          response = await fetchImpl(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(20_000) });
        } catch {
          throw new Error('DMI upstream request failed');
        }
        if (!response.ok) throw new Error(`DMI upstream HTTP ${response.status}`);
        let payload;
        try { payload = await response.json(); } catch { throw new Error('DMI upstream returned invalid JSON'); }
        return parse(payload);
      });
    } catch (error) {
      console.error('DMI site cache failure:', error);
      return { error: 'DMI cache unavailable; upstream request refused' };
    }
  }
  return async function getDmiSite(cityId, { forecastOnly = false, resource: selected } = {}) {
    if (typeof cityId !== 'string' || !Object.hasOwn(cities, cityId)) throw new Error('Unknown city');
    const choices = ['forecast', 'location', 'warnings', 'sea-observations', 'sea-forecast'];
    if (selected !== undefined && (!choices.includes(selected) || (forecastOnly && selected !== 'forecast'))) {
      throw new TypeError('Unknown DMI resource');
    }
    if (selected?.startsWith('sea-') && cityId !== 'aarhus') throw new TypeError('Sea-level data is available only for Aarhus Harbour');
    const id = cities[cityId].yrId;
    if (selected || forecastOnly) {
      const name = selected ?? 'forecast';
      if (name === 'forecast') return { forecast: verifiedForecast(await resource(`forecast-${id}`, `${origin}/NinJo2DmiDk/ninjo2dmidk?cmd=llj&id=${id}`, (data) => parseDmiSiteForecast(data, id))) };
      if (name === 'location') return { location: await resource(`location-${id}`, `${origin}/dmidk_byvejrWS/rest/json/id/${id}`, parseDmiSiteLocation) };
      if (name === 'warnings') return { warnings: await resource(`warnings-${id}`, `${origin}/dmidk_byvejrWS/rest/texts/varsler/geonameid/${id}`, parseDmiSiteWarnings) };
      const type = name === 'sea-observations' ? 'obs' : 'fcst';
      const key = type === 'obs' ? 'observations' : 'forecast';
      const value = await resource(`sea-${type}-22331`, `${origin}/NinJo2DmiDk/ninjo2dmidk?cmd=odj&stations=22331&datatype=${type}`,
        (data) => parseDmiSiteSeaLevel(data, type));
      return { seaLevel: { data: { station: 'Aarhus Harbour', stationId: '22331', unit: 'cm', datum: 'DVR90', [key]: value } } };
    }
    const forecast = resource(`forecast-${id}`, `${origin}/NinJo2DmiDk/ninjo2dmidk?cmd=llj&id=${id}`, (data) => parseDmiSiteForecast(data, id));
    const location = resource(`location-${id}`, `${origin}/dmidk_byvejrWS/rest/json/id/${id}`, parseDmiSiteLocation);
    const warnings = resource(`warnings-${id}`, `${origin}/dmidk_byvejrWS/rest/texts/varsler/geonameid/${id}`, parseDmiSiteWarnings);
    const seaLevel = cityId === 'aarhus' ? Promise.all(['obs', 'fcst'].map((type) =>
      resource(`sea-${type}-22331`, `${origin}/NinJo2DmiDk/ninjo2dmidk?cmd=odj&stations=22331&datatype=${type}`,
        (data) => parseDmiSiteSeaLevel(data, type))
    )).then(([observations, forecast]) => {
      const times = [observations.retrievedAt, forecast.retrievedAt].filter(Boolean).sort();
      return times.length ? { data: { station: 'Aarhus Harbour', stationId: '22331', unit: 'cm', datum: 'DVR90', observations, forecast }, retrievedAt: times.at(-1) }
        : { error: `Aarhus Harbour sea level unavailable: observations: ${observations.error}; forecast: ${forecast.error}` };
    }) : Promise.resolve({ error: 'Sea-level data is available only for Aarhus Harbour' });
    const results = await Promise.all([forecast, location, warnings, seaLevel]);
    results[0] = verifiedForecast(results[0]);
    return Object.fromEntries(['forecast', 'location', 'warnings', 'seaLevel'].map((name, i) => [name, results[i]]));
  };
}

export const getDmiSite = createDmiSiteClient({ fetchImpl: fetchArchivedWeather });
