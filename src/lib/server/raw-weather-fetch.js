import { AsyncLocalStorage } from 'node:async_hooks';
import { cities } from '../cities.js';
import { openMeteoCache } from './open-meteo-cache.js';
import { normalizeArchivedRequestUrl, rawWeatherHistory } from './raw-weather-history.js';

const liveWeatherContext = new AsyncLocalStorage();
const archiveTimestamps = new AsyncLocalStorage();
const legacyEnsembleHourlyVariables = 'temperature_2m,apparent_temperature,precipitation,wind_speed_10m,cloud_cover,relative_humidity_2m,pressure_msl';
export const ensembleHourlyVariables = `${legacyEnsembleHourlyVariables},temperature_2m_spread`;

export function runWithLiveWeather(callback) {
  return liveWeatherContext.run(true, callback);
}

export function isLiveWeatherContext() {
  return liveWeatherContext.getStore() === true;
}

export function isWeatherArchiveOnly() {
  return (process.env.NODE_ENV === 'development' || import.meta.env?.DEV === true) &&
    liveWeatherContext.getStore() !== true;
}

export function isObservationArchiveOnly() {
  return liveWeatherContext.getStore() !== true;
}

export async function collectArchiveTimestamps(callback) {
  const times = [];
  const parent = archiveTimestamps.getStore();
  const data = await archiveTimestamps.run({ times, parent }, callback);
  return { data, fetchedAt: times.length ? times.reduce((a, b) => Date.parse(a) <= Date.parse(b) ? a : b) : null };
}

const knownCities = Object.values(cities);
const models = new Set([
  'dwd_icon_seamless', 'dmi_harmonie_arome_europe', 'metno_nordic',
  'knmi_harmonie_arome_europe', 'ukmo_global_deterministic_10km', 'ecmwf_ifs', 'ecmwf_ifs025',
  'dwd_icon_global', 'dwd_aicon_global_native', 'dwd_icon_eu', 'dwd_icon_d2', 'dwd_icon_d2_ruc_native',
  'meteofrance_seamless', 'meteofrance_arpege_europe', 'meteofrance_arpege_world',
  'chmi_aladin_central_europe_2km',
  'ncep_gfs_seamless', 'cmc_gem_seamless', 'jma_seamless', 'cma_grapes_global'
]);
const safePart = (value) => typeof value === 'string' && /^[a-zA-Z0-9_]{1,30}$/.test(value);

function compactOffset(value) {
  const digits = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
  let number = BigInt(value);
  let result = '';
  while (number > 0n) {
    result = digits[Number(number % 62n)] + result;
    number /= 62n;
  }
  return result;
}

function cityByCoordinates(params, latitude, longitude) {
  const lat = params.get(latitude);
  const lon = params.get(longitude);
  if (lat === null || lon === null || !lat.trim() || !lon.trim()) return undefined;
  return knownCities.find((city) => city.lat === Number(lat) && city.lon === Number(lon))?.id;
}

function dmiSiteIdentity(resource, id) {
  const city = knownCities.find((item) => item.yrId === id)?.id;
  return city ? { resource, city } : { resource: `${resource}-${id}` };
}

function identity(input, strict = false) {
  let url;
  try {
    url = new URL(input instanceof Request ? input.url : input);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'https:') return undefined;
  const { hostname, pathname, searchParams: params } = url;
  let source;
  let resource;
  let city;
  let cityRequired = false;

  if (strict && ['lat', 'lon', 'latitude', 'longitude', 'models', 'start_date', 'end_date',
    'hourly', 'timezone', 'timeformat', 'wind_speed_unit', 'stationId', 'parameterId',
    'municipalityId', 'timeResolution', 'id', 'cmd', 'stations', 'datatype']
    .some((key) => params.getAll(key).length > 1)) {
    return undefined;
  }

  if (hostname === 'weather-broker-cdn.api.bbci.co.uk') {
    const match = /^\/en\/forecast\/aggregated\/(\d+)$/.exec(pathname);
    if (!match || params.size) return undefined;
    source = 'bbc';
    resource = 'forecast';
    cityRequired = true;
    city = knownCities.find((item) => item.bbcId === match[1])?.id;
    if (!city) return undefined;
  } else if (hostname === 'api.met.no') {
    const match = /^\/weatherapi\/(locationforecast|subseasonal)\/(?:2\.0|1\.0)\/complete$/.exec(pathname);
    if (!match) return undefined;
    source = 'met';
    resource = match[1];
    cityRequired = true;
    city = cityByCoordinates(params, 'lat', 'lon');
  } else if (hostname === 'api.open-meteo.com' && pathname === '/v1/forecast') {
    const model = params.get('models');
    if (!models.has(model)) return undefined;
    source = 'open-meteo';
    resource = `forecast-${model}`;
    cityRequired = true;
    city = cityByCoordinates(params, 'latitude', 'longitude');
  } else if (hostname === 'ensemble-api.open-meteo.com' && pathname === '/v1/ensemble') {
    const expected = new Set(['latitude', 'longitude', 'models', 'hourly', 'wind_speed_unit', 'timeformat', 'timezone', 'forecast_days']);
    if (params.get('models') !== 'ncep_gefs05_ensemble_mean' ||
        ![legacyEnsembleHourlyVariables, ensembleHourlyVariables].includes(params.get('hourly')) ||
        params.get('wind_speed_unit') !== 'ms' || params.get('timeformat') !== 'unixtime' ||
        params.get('timezone') !== 'UTC' || params.get('forecast_days') !== '23' ||
        [...params.keys()].some((key) => !expected.has(key)) ||
        [...expected].some((key) => params.getAll(key).length !== 1)) return undefined;
    source = 'open-meteo';
    resource = params.get('hourly') === ensembleHourlyVariables
      ? 'ensemble-ncep_gefs05_mean-spread' : 'ensemble-ncep_gefs05_mean';
    cityRequired = true;
    city = cityByCoordinates(params, 'latitude', 'longitude');
  } else if (hostname === 'archive-api.open-meteo.com' && pathname === '/v1/archive') {
    const model = params.get('models');
    const start = params.get('start_date');
    const end = params.get('end_date');
    const dateTime = (value) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value ?? '')) return NaN;
      const time = Date.parse(`${value}T00:00:00Z`);
      return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value ? time : NaN;
    };
    const startTime = dateTime(start);
    const endTime = dateTime(end);
    const expected = new Set([
      'latitude', 'longitude', 'start_date', 'end_date', 'hourly', 'timezone', 'timeformat',
      'wind_speed_unit', 'models'
    ]);
    if (model !== 'ecmwf_ifs025' || !Number.isFinite(startTime) || !Number.isFinite(endTime) ||
        endTime < startTime || endTime - startTime > 14 * 24 * 60 * 60_000 ||
        params.get('hourly') !== 'temperature_2m,apparent_temperature,precipitation,wind_speed_10m,cloud_cover,relative_humidity_2m,pressure_msl' ||
        params.get('timezone') !== 'UTC' || params.get('timeformat') !== 'unixtime' ||
        params.get('wind_speed_unit') !== 'ms' ||
        [...params.keys()].some((key) => !expected.has(key)) ||
        [...expected].some((key) => params.getAll(key).length !== 1)) return undefined;
    source = 'open-meteo';
    resource = `historical-${model}-${start.replaceAll('-', '')}-${end.replaceAll('-', '')}`;
    cityRequired = true;
    city = cityByCoordinates(params, 'latitude', 'longitude');
  } else if (hostname === 'api.rainviewer.com' && pathname === '/public/weather-maps.json') {
    source = 'rainviewer';
    resource = 'timeline';
  } else if (hostname === 'opendataapi.dmi.dk' &&
      /^\/v2\/(metObs|oceanObs)\/collections\/station\/items$/.test(pathname)) {
    const type = pathname.split('/')[2];
    if (params.getAll('status').length !== 1 || params.get('status') !== 'Active' ||
        params.getAll('datetime').length !== 1 || !Number.isFinite(Date.parse(params.get('datetime'))) ||
        params.getAll('limit').length > 1 ||
        (params.has('limit') && (!/^[1-9]\d{0,3}$/.test(params.get('limit')) || Number(params.get('limit')) > 1000)) ||
        params.getAll('api_key').length > 1 ||
        [...params.keys()].some((key) => !['status', 'datetime', 'limit', 'offset', 'api_key'].includes(key))) return undefined;
    const offsets = params.getAll('offset');
    if (offsets.length > 1 || (offsets.length && !/^\d+$/.test(offsets[0]))) {
      throw new Error('Invalid DMI station metadata page offset');
    }
    const offset = offsets.length ? Number(offsets[0]) : 0;
    if (!Number.isSafeInteger(offset)) throw new Error('Invalid DMI station metadata page offset');
    source = 'dmi-station-metadata';
    const pageSize = params.get('limit');
    resource = `${type === 'metObs' ? 'met' : 'ocean'}-station${pageSize === '1000' ? '' : `-limit-${pageSize ?? 'default'}`}${offset ? `-offset-${offset}` : ''}`;
  } else if (hostname === 'opendataapi.dmi.dk' && pathname === '/v2/metObs/collections/observation/items') {
    const station = params.get('stationId');
    const parameter = params.get('parameterId');
    if (!safePart(station) || !safePart(parameter) || `observation-${station}-${parameter}`.length > 64) return undefined;
    source = 'dmi-observation';
    resource = `observation-${station}-${parameter}`;
    const offsets = params.getAll('offset');
    if (offsets.length > 1 || (offsets.length && !/^\d+$/.test(offsets[0]))) {
      throw new Error('Invalid DMI observation page offset');
    }
    const offset = offsets.length ? Number(offsets[0]) : 0;
    if (!Number.isSafeInteger(offset)) throw new Error('Invalid DMI observation page offset');
    if (offset > 0) {
      const pageResource = `${resource}-offset-${offset}`;
      resource = pageResource.length <= 64
        ? pageResource
        : `p-${station}-${parameter}-${compactOffset(offset)}`;
      if (resource.length > 64) throw new Error('Invalid DMI observation page identity');
    }
  } else if (hostname === 'opendataapi.dmi.dk' && pathname === '/v2/climateData/collections/municipalityValue/items') {
    const municipality = params.get('municipalityId');
    const parameter = params.get('parameterId');
    const resolution = params.get('timeResolution');
    if (!safePart(municipality) || !safePart(parameter) || !safePart(resolution) ||
        `municipality-${municipality}-${parameter}-${resolution}`.length > 64) return undefined;
    source = 'dmi-climate';
    resource = `municipality-${municipality}-${parameter}-${resolution}`;
    const offsets = params.getAll('offset');
    if (offsets.length > 1 || (offsets.length && !/^\d+$/.test(offsets[0]))) {
      throw new Error('Invalid DMI climate page offset');
    }
    const offset = offsets.length ? Number(offsets[0]) : 0;
    if (!Number.isSafeInteger(offset)) throw new Error('Invalid DMI climate page offset');
    if (offset > 0) {
      const pageResource = `${resource}-offset-${offset}`;
      // The disjoint prefix and base-62 offset keep even the longest base identity reversible.
      resource = pageResource.length <= 64
        ? pageResource
        : `p-${municipality}-${parameter}-${resolution}-${compactOffset(offset)}`;
    }
  } else if (hostname === 'www.yr.no') {
    source = 'yr';
    const globals = {
      '/api/v0/articles': 'articles',
      '/api/v0/serviceannouncements/web': 'service-announcements'
    };
    if (Object.hasOwn(globals, pathname)) {
      resource = globals[pathname];
    } else {
      const match = /^\/api\/v0\/locations\/2-(\d+)(\/forecast(?:\/currenthour)?|\/observations|\/subseasonalforecast|\/warnings(?:\/extreme)?|\/celestialeventsmultipledays|\/celestialeventssingleday|\/cameras)?$/.exec(pathname);
      if (!match) return undefined;
      resource = ({
        '/forecast': 'forecast',
        '/forecast/currenthour': 'forecast-currenthour',
        '/observations': 'observations',
        '/subseasonalforecast': 'subseasonalforecast',
        '/warnings': 'warnings',
        '/warnings/extreme': 'warnings-extreme',
        '/celestialeventsmultipledays': 'celestial',
        '/celestialeventssingleday': 'celestial-single-day',
        '/cameras': 'cameras'
      })[match[2]] ?? 'location';
      cityRequired = true;
      city = knownCities.find((item) => item.yrId === match[1])?.id;
    }
  } else if (hostname === 'www.dmi.dk') {
    source = 'dmi-site';
    if (pathname === '/NinJo2DmiDk/ninjo2dmidk' && params.get('cmd') === 'llj') {
      const id = params.get('id');
      if (id !== null) {
        if (params.getAll('id').length !== 1 || !/^\d{1,20}$/.test(id)) return undefined;
        ({ resource, city } = dmiSiteIdentity('forecast', id));
      } else {
        const expected = new Set(['cmd', 'lon', 'lat', 'hrs', 'api_key']);
        if (params.getAll('cmd').length !== 1 ||
            params.getAll('lon').length !== 1 || params.get('lon') !== '9.56' ||
            params.getAll('lat').length !== 1 || params.get('lat') !== '56.20' ||
            params.getAll('hrs').length !== 1 || params.get('hrs') !== '24' ||
            params.getAll('api_key').length > 1 ||
            [...params.keys()].some((key) => !expected.has(key))) return undefined;
        resource = 'forecast-coordinates';
      }
    } else if (pathname === '/NinJo2DmiDk/ninjo2dmidk' && params.get('cmd') === 'odj') {
      const station = params.get('stations');
      const type = params.get('datatype');
      if (!safePart(station) || !['obs', 'fcst'].includes(type)) return undefined;
      resource = `sea-level-${station}-${type}`;
    } else if (pathname === '/dmidk_byvejrWS/rest/vandstand/active') {
      resource = 'sea-level-active';
    } else if (pathname === '/dmidk_byvejrWS/rest/json/Danmark/DK/WarningOverview') {
      resource = 'warning-overview';
    } else if (pathname === '/dmidk_byvejrWS/rest/json/Danmark/DK/land') {
      resource = 'national-land';
    } else if (/^\/dmidk_byvejrWS\/rest\/json\/(?:nuv_clear_cloud|uv10min|recent_uv)$/.test(pathname)) {
      resource = `uv-${pathname.split('/').at(-1).replaceAll('_', '-')}`;
    } else {
      const match = /^\/dmidk_byvejrWS\/rest\/(json\/id|texts\/varsler\/geonameid|texts\.json)\/(\d{1,20})$/.exec(pathname);
      if (!match) return undefined;
      const name = ({ 'json/id': 'location', 'texts/varsler/geonameid': 'warnings', 'texts.json': 'texts' })[match[1]];
      ({ resource, city } = dmiSiteIdentity(name, match[2]));
    }
  } else {
    return undefined;
  }
  if (strict && cityRequired && !city) return undefined;
  return city ? { source, resource, city } : { source, resource };
}

function unavailable() {
  return Response.json({ error: 'Weather archive unavailable' }, { status: 503 });
}

export function createArchivedWeatherFetch({
  fetchImpl = (...args) => fetch(...args),
  archive = rawWeatherHistory,
  now = Date.now,
  archiveOnly = isWeatherArchiveOnly,
  rateLimitCache = openMeteoCache
} = {}) {
  const pendingRequests = new Map();

  async function fetchLive(args, details) {
    const request = args[0] instanceof Request ? args[0] : undefined;
    const method = String(args[1]?.method ?? request?.method ?? 'GET').toUpperCase();
    const requestUrl = request?.url ?? String(args[0]);
    const key = method === 'GET' ? `${method} ${requestUrl}` : undefined;
    const pending = key && pendingRequests.get(key);
    if (pending) return (await pending).clone();

    const liveRequest = (async () => {
      if (details?.source === 'open-meteo') rateLimitCache.assertAvailable(now());
      const response = await fetchImpl(...args);
      if (details?.source === 'open-meteo' && response.status === 429) {
        rateLimitCache.recordRateLimit(now(), response.headers.get('retry-after'));
      }
      if (!response.ok || !details) return response;
      const fetchedAt = new Date(now()).toISOString();
      let payload;
      try {
        payload = await response.clone().json();
      } catch {
        return response;
      }
      const archivedUrl = normalizeArchivedRequestUrl(requestUrl);
      try {
        await archive.save({ ...details, fetchedAt, requestUrl: archivedUrl, payload });
      } catch (error) {
        console.error('Raw weather archive failed:', error);
        throw error;
      }
      return response;
    })();

    if (key) pendingRequests.set(key, liveRequest);
    try {
      const response = await liveRequest;
      return key ? response.clone() : response;
    } finally {
      if (key) pendingRequests.delete(key);
    }
  }

  return async function fetchArchivedWeather(...args) {
    let observationRequest = false;
    try {
      const url = new URL(args[0] instanceof Request ? args[0].url : args[0]);
      observationRequest = url.hostname === 'opendataapi.dmi.dk' &&
        url.pathname === '/v2/metObs/collections/observation/items';
    } catch { /* Invalid URLs are handled below or by fetch. */ }
    if (archiveOnly() || (observationRequest && isObservationArchiveOnly())) {
      const request = args[0] instanceof Request ? args[0] : undefined;
      const method = String(args[1]?.method ?? request?.method ?? 'GET').toUpperCase();
      let details;
      try {
        details = method === 'GET' ? identity(args[0], true) : undefined;
      } catch {
        return unavailable();
      }
      if (!details) return unavailable();

      let snapshot;
      try {
        snapshot = await archive.latest({ ...details, city: details.city ?? null });
      } catch (error) {
        console.error('Raw weather archive lookup failed:', error);
        return unavailable();
      }
      if (snapshot) {
        try {
          JSON.parse(snapshot.payloadJson);
          if (typeof snapshot.fetchedAt !== 'string' || !Number.isFinite(Date.parse(snapshot.fetchedAt))) {
            throw new Error('Invalid archived fetchedAt timestamp');
          }
        } catch (error) {
          console.error('Raw weather archive snapshot is invalid:', error);
          return unavailable();
        }
        for (let context = archiveTimestamps.getStore(); context; context = context.parent) {
          context.times.push(snapshot.fetchedAt);
        }
        return new Response(snapshot.payloadJson, {
          headers: {
            'content-type': 'application/json; charset=utf-8',
            'x-weather-source-fetched-at': snapshot.fetchedAt
          }
        });
      }
    }
    const details = identity(args[0]);
    return fetchLive(args, details);
  };
}

export const fetchArchivedWeather = createArchivedWeatherFetch();
