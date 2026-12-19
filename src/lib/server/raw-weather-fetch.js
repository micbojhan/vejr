import { cities } from '../cities.js';
import { rawWeatherHistory } from './raw-weather-history.js';

const knownCities = Object.values(cities);
const models = new Set([
  'dwd_icon_seamless', 'dmi_harmonie_arome_europe', 'metno_nordic',
  'knmi_harmonie_arome_europe', 'ukmo_global_deterministic_10km'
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

function identity(input) {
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

  if (hostname === 'api.met.no') {
    const match = /^\/weatherapi\/(locationforecast|subseasonal)\/(?:2\.0|1\.0)\/complete$/.exec(pathname);
    if (!match) return undefined;
    source = 'met';
    resource = match[1];
    city = cityByCoordinates(params, 'lat', 'lon');
  } else if (hostname === 'api.open-meteo.com' && pathname === '/v1/forecast') {
    const model = params.get('models');
    if (!models.has(model)) return undefined;
    source = 'open-meteo';
    resource = `forecast-${model}`;
    city = cityByCoordinates(params, 'latitude', 'longitude');
  } else if (hostname === 'api.rainviewer.com' && pathname === '/public/weather-maps.json') {
    source = 'rainviewer';
    resource = 'timeline';
  } else if (hostname === 'opendataapi.dmi.dk' && pathname === '/v2/metObs/collections/observation/items') {
    const station = params.get('stationId');
    const parameter = params.get('parameterId');
    if (!safePart(station) || !safePart(parameter) || `observation-${station}-${parameter}`.length > 64) return undefined;
    source = 'dmi-observation';
    resource = `observation-${station}-${parameter}`;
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
      city = knownCities.find((item) => item.yrId === match[1])?.id;
    }
  } else if (hostname === 'www.dmi.dk') {
    source = 'dmi-site';
    if (pathname === '/NinJo2DmiDk/ninjo2dmidk' && params.get('cmd') === 'llj') {
      resource = 'forecast';
      city = knownCities.find((item) => item.yrId === params.get('id'))?.id;
    } else if (pathname === '/NinJo2DmiDk/ninjo2dmidk' && params.get('cmd') === 'odj') {
      const station = params.get('stations');
      const type = params.get('datatype');
      if (!safePart(station) || !['obs', 'fcst'].includes(type)) return undefined;
      resource = `sea-level-${station}-${type}`;
    } else if (pathname === '/dmidk_byvejrWS/rest/vandstand/active') {
      resource = 'sea-level-active';
    } else if (pathname === '/dmidk_byvejrWS/rest/json/Danmark/DK/WarningOverview') {
      resource = 'warning-overview';
    } else {
      const match = /^\/dmidk_byvejrWS\/rest\/(json\/id|texts\/varsler\/geonameid|texts\.json)\/(\d+)$/.exec(pathname);
      if (!match) return undefined;
      resource = ({ 'json/id': 'location', 'texts/varsler/geonameid': 'warnings', 'texts.json': 'texts' })[match[1]];
      city = knownCities.find((item) => item.yrId === match[2])?.id;
    }
  } else {
    return undefined;
  }
  return city ? { source, resource, city } : { source, resource };
}

export function createArchivedWeatherFetch({ fetchImpl = (...args) => fetch(...args), archive = rawWeatherHistory, now = Date.now } = {}) {
  return async function fetchArchivedWeather(...args) {
    const response = await fetchImpl(...args);
    const details = identity(args[0]);
    if (!response.ok || !details) return response;
    const fetchedAt = new Date(now()).toISOString();
    let payload;
    try {
      payload = await response.clone().json();
    } catch {
      return response;
    }
    try {
      await archive.save({ ...details, fetchedAt, payload });
    } catch (error) {
      console.error('Raw weather archive failed:', error);
      throw error;
    }
    return response;
  };
}

export const fetchArchivedWeather = createArchivedWeatherFetch();
