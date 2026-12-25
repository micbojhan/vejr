import path from 'node:path';
import { createDmiSiteCache } from './dmi-site-cache.js';
import { fetchArchivedWeather, isWeatherArchiveOnly } from './raw-weather-fetch.js';

const endpoint = 'https://opendataapi.dmi.dk/v2/climateData/collections/municipalityValue/items';
const municipalities = {
  aarhus: { id: '0751', name: 'Aarhus' },
  silkeborg: { id: '0740', name: 'Silkeborg' },
  langaa: { id: '0730', name: 'Randers' },
  laurbjerg: { id: '0710', name: 'Favrskov' },
  hadsten: { id: '0710', name: 'Favrskov' },
  sparkaer: { id: '0791', name: 'Viborg' }
};

export function municipalityForCity(cityId) {
  return Object.hasOwn(municipalities, cityId) ? municipalities[cityId] : undefined;
}
const limit = 200;
const detailLimit = 1000;
const maximumPages = 20;
const maximumOffset = maximumPages * detailLimit;
const resourceTimeout = 10 * 60_000;
const uiParameters = ['mean_temp', 'acc_precip', 'mean_wind_speed'];
// Hour/day support: https://www.dmi.dk/friedata/dokumentation/climate-data/parameters-for-10x10km-20x20km-municipality-and-country
const detailParameters = [
  'min_temp', 'max_temp_w_date', 'mean_temp', 'acc_precip', 'mean_relative_hum',
  'mean_pressure', 'mean_wind_speed', 'max_wind_speed_10min', 'max_wind_speed_3sec',
  'mean_wind_dir', 'bright_sunshine', 'no_lightning_strikes'
];
const minimumDelay = 30 * 60_000;
const aarhusTemperatureNotBefore = Date.parse('2026-12-19T16:47:00Z');
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function iso(value) {
  if (typeof value !== 'string') return false;
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3}0{0,3})?(Z|[+-]\d{2}:\d{2})$/.exec(value);
  if (!m) return false;
  const [, y, month, day, hour, minute, second, zone] = m;
  const date = new Date(Date.UTC(+y, +month - 1, +day));
  if (date.getUTCFullYear() !== +y || date.getUTCMonth() !== +month - 1 || date.getUTCDate() !== +day ||
      +hour > 23 || +minute > 59 || +second > 59) return false;
  if (zone !== 'Z' && (+zone.slice(1, 3) > 14 || +zone.slice(4, 6) > 59 ||
      (+zone.slice(1, 3) === 14 && +zone.slice(4, 6) !== 0))) return false;
  return Number.isFinite(Date.parse(value));
}

function calculatedTime(value) {
  if (typeof value !== 'string') return false;
  const match = /^(.+?)(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})?$/.exec(value);
  if (!match) return false;
  return iso(`${match[1]}${(match[2] ?? '').slice(0, 4)}${match[3] ?? 'Z'}`);
}

function decadePeriod(from, to) {
  const end = new Date(from);
  end.setUTCFullYear(end.getUTCFullYear() + 10);
  // DMI's 2011–2020 reference values use an inclusive final second.
  return Date.parse(to) === end.getTime() || Date.parse(to) + 1000 === end.getTime();
}

function parseResponse(payload, municipalityId, parameterId, resolution = 'hour', responseLimit = limit, paginated = false) {
  if (!object(payload) || payload.type !== 'FeatureCollection' || !Array.isArray(payload.features) ||
      !Number.isInteger(payload.numberReturned) || payload.numberReturned < 0 ||
      payload.numberReturned !== payload.features.length) {
    throw new Error('Invalid DMI climate response schema');
  }
  if (payload.numberReturned > responseLimit) throw new Error('Invalid DMI climate response count');
  if (!paginated && payload.numberReturned === responseLimit) throw new Error('DMI climate response may be truncated');
  if (payload.links !== undefined && (!Array.isArray(payload.links) ||
      payload.links.some((link) => !object(link)))) throw new Error('Invalid DMI climate response links');
  if (payload.numberMatched !== undefined) {
    if (!Number.isInteger(payload.numberMatched) || payload.numberMatched < payload.numberReturned) {
      throw new Error('Invalid DMI climate response count');
    }
    if (!paginated && payload.numberMatched > payload.numberReturned) throw new Error('DMI climate response may be truncated');
  }
  const points = payload.features.map((feature) => {
    const p = feature?.properties;
    const duration = Date.parse(p?.to) - Date.parse(p?.from);
    if (!object(feature) || feature.type !== 'Feature' || !object(p) ||
        p.municipalityId !== municipalityId || p.parameterId !== parameterId || p.timeResolution !== resolution ||
        !iso(p.from) || !iso(p.to) ||
        (resolution === 'hour' ? duration !== 3_600_000 : resolution === 'day'
          // DMI daily periods may begin one millisecond after midnight.
          ? ![23, 24, 25].some((hours) => [hours * 3_600_000, hours * 3_600_000 - 1].includes(duration))
          : !decadePeriod(p.from, p.to)) ||
        !Number.isFinite(p.value)) {
      throw new Error('Invalid DMI climate feature');
    }
    for (const key of ['qcStatus', 'created', 'calculatedAt', 'timePeriod', 'normalOrReference']) {
      if (p[key] !== undefined && p[key] !== null &&
          (['qcStatus', 'timePeriod', 'normalOrReference'].includes(key) ? typeof p[key] !== 'string' : !calculatedTime(p[key]))) {
        throw new Error('Invalid DMI climate feature metadata');
      }
    }
    const point = { from: p.from, to: p.to, value: p.value };
    for (const key of ['qcStatus', 'created', 'calculatedAt', 'timePeriod', 'normalOrReference']) {
      if (Object.hasOwn(p, key)) point[key] = p[key];
    }
    return point;
  });
  return { municipalityId, parameterId, ...(resolution !== 'hour' ? { timeResolution: resolution } : {}), points };
}

function nextPage(payload, current) {
  const links = (payload.links ?? []).filter((link) => link.rel === 'next');
  if (links.length > 1) throw new Error('Invalid DMI climate pagination: multiple next links');
  const offset = Number(current.searchParams.get('offset'));
  let next;
  if (links.length) {
    if (typeof links[0].href !== 'string') throw new Error('Invalid DMI climate pagination URL');
    try { next = new URL(links[0].href, current); }
    catch { throw new Error('Invalid DMI climate pagination URL'); }
    const archiveOnly = isWeatherArchiveOnly();
    const query = (url) => JSON.stringify([...url.searchParams.entries()]
      .filter(([key]) => key !== 'offset' && !(archiveOnly && key === 'datetime'))
      .sort(([ak, av], [bk, bv]) => ak.localeCompare(bk) || av.localeCompare(bv)));
    if (next.origin !== current.origin || next.pathname !== current.pathname || next.username || next.password ||
        next.hash || query(next) !== query(current) || next.searchParams.getAll('offset').length !== 1 ||
        (archiveOnly && next.searchParams.getAll('datetime').length !== current.searchParams.getAll('datetime').length)) {
      throw new Error('Unsafe DMI climate pagination URL');
    }
    const value = next.searchParams.get('offset');
    if (!/^(0|[1-9]\d*)$/.test(value) || !Number.isSafeInteger(Number(value)) ||
        Number(value) !== offset + payload.numberReturned || Number(value) > maximumOffset) {
      throw new Error('Invalid DMI climate pagination offset');
    }
    if (archiveOnly && current.searchParams.has('datetime')) {
      next.searchParams.set('datetime', current.searchParams.get('datetime'));
    }
  } else if (payload.numberReturned) {
    next = new URL(current);
    next.searchParams.set('offset', String(offset + payload.numberReturned));
    if (offset + payload.numberReturned > maximumOffset) throw new Error('DMI climate pagination offset limit exceeded');
  }
  return next;
}

export function createDmiClimateClient({
  fetchImpl = (...args) => fetchArchivedWeather(...args),
  cache = createDmiSiteCache({ directory: path.resolve('.env.dmi-climate-cache') }),
  now = Date.now,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  random = Math.random
} = {}) {
  let detailQueue = Promise.resolve();
  let detailAttempted = false;
  function fetchDetail(url, options, deadline) {
    if (isWeatherArchiveOnly()) return fetchImpl(url, options);
    const request = detailQueue.then(async () => {
      if (detailAttempted) await sleep(1000 + Math.floor(Math.max(0, Math.min(1, random())) * 2000));
      if (now() >= deadline) throw new Error('DMI climate resource exceeded 10-minute time limit');
      detailAttempted = true;
      return fetchImpl(url, { ...options, signal: AbortSignal.timeout(Math.min(20_000, deadline - now())) });
    });
    detailQueue = request.catch(() => {});
    return request;
  }

  async function readPayload(url, details = false, deadline) {
    let response;
    try {
      const options = { headers: { Accept: 'application/json' } };
      response = details
        ? await fetchDetail(url.toString(), options, deadline)
        : await fetchImpl(url.toString(), { ...options, signal: AbortSignal.timeout(20_000) });
    } catch (error) {
      if (error.message?.includes('10-minute')) throw error;
      throw new Error('DMI upstream request failed');
    }
    if (!response.ok) throw new Error(`DMI upstream HTTP ${response.status}`);
    try { return await response.json(); } catch { throw new Error('DMI upstream returned invalid JSON'); }
  }

  async function collectPages(key, initial, municipalityId, parameterId, resolution, deadline, shouldStop) {
    let url = new URL(initial);
    url.searchParams.set('offset', '0');
    let data;
    let matched;
    for (let page = 0; page < maximumPages; page++) {
      if (shouldStop()) throw new Error('DMI climate collection interrupted by shutdown');
      if (now() >= deadline) throw new Error('DMI climate resource exceeded 10-minute time limit');
      const offset = url.searchParams.get('offset');
      const result = await cache(`${key}-page-${offset}`, async (policy) => {
        policy.setMinimumDelay(resolution === '10years' ? 24 * 60 * 60_000 : minimumDelay);
        policy.setRequestUrl?.(url);
        const payload = await readPayload(url, true, deadline);
        const parsed = parseResponse(payload, municipalityId, parameterId, resolution, detailLimit, true);
        const next = parsed.points.length ? nextPage(payload, url) : undefined;
        return { parsed, url: url.toString(), next: next?.toString() ?? null, matched: payload.numberMatched ?? null };
      });
      if (result.error) throw new Error(`DMI climate page offset ${offset}: ${result.error}`);
      if (now() >= deadline) throw new Error('DMI climate resource exceeded 10-minute time limit');
      const current = result.data;
      if (!current || current.url !== url.toString()) throw new Error(`DMI climate cached page offset ${offset} has a different query; retry after cooldown`);
      if (current.matched !== null) {
        if (matched !== undefined && matched !== current.matched) throw new Error('Invalid DMI climate response: changing numberMatched');
        matched = current.matched;
      }
      if (!data) data = { ...current.parsed, points: [] };
      data.points.push(...current.parsed.points);
      if (!current.parsed.points.length) {
        if (matched !== undefined && matched !== data.points.length) throw new Error('DMI climate response may be truncated: total count mismatch');
        return data;
      }
      if (now() >= deadline) throw new Error('DMI climate resource exceeded 10-minute time limit');
      url = new URL(current.next);
    }
    throw new Error('DMI climate response may be truncated: pagination exceeded 20-page limit');
  }

  async function resource(municipalityId, parameterId, resolution = 'hour', details = false, shouldStop = () => false) {
    if (!isWeatherArchiveOnly() && municipalityId === '0751' && parameterId === 'mean_temp' && resolution === 'hour' && now() < aarhusTemperatureNotBefore) {
      return { error: 'DMI-temperaturen for Aarhus afventer næste tilladte hentning kl. 17.47 dansk tid.' };
    }
    try {
      const key = details
        ? `climate-details-${municipalityId}-${parameterId.replaceAll('_', '-')}-${resolution}`
        : `climate-${municipalityId}-${parameterId.replaceAll('_', '-')}`;
      return await cache(key, async (policy) => {
        policy.setMinimumDelay(resolution === '10years' ? 24 * 60 * 60_000 : minimumDelay);
        const time = now();
        const url = new URL(endpoint);
        url.searchParams.set('municipalityId', municipalityId);
        url.searchParams.set('parameterId', parameterId);
        url.searchParams.set('timeResolution', resolution);
        if (resolution !== '10years') {
          url.searchParams.set('datetime', `${new Date(time - (details && resolution === 'day' ? 30 * 24 : 48) * 3_600_000).toISOString()}/${new Date(time).toISOString()}`);
        }
        url.searchParams.set('limit', String(details ? detailLimit : limit));
        policy.setRequestUrl?.(url);
        if (details) return collectPages(key, url, municipalityId, parameterId, resolution, time + resourceTimeout, shouldStop);
        return parseResponse(await readPayload(url), municipalityId, parameterId);
      });
    } catch (error) {
      console.error('DMI climate cache failure:', error);
      return { error: 'DMI cache unavailable; upstream request refused' };
    }
  }

  async function getDmiClimate(cityId, { resource: selected } = {}) {
    if (selected !== undefined && !uiParameters.includes(selected)) throw new TypeError('Unknown DMI climate resource');
    if (typeof cityId !== 'string' || !Object.hasOwn(municipalities, cityId)) {
      return { error: 'DMI-klimadata er endnu ikke tilknyttet denne by.' };
    }
    const municipality = municipalities[cityId];
    const municipalityId = municipality.id;
    if (selected) return { municipality, [selected]: await resource(municipalityId, selected) };
    const [mean_temp, acc_precip, mean_wind_speed] = await Promise.all([
      resource(municipalityId, 'mean_temp'),
      resource(municipalityId, 'acc_precip'),
      resource(municipalityId, 'mean_wind_speed')
    ]);
    return { municipality, mean_temp, acc_precip, mean_wind_speed };
  }

  // Collector-only: callers also collect getDmiClimate's three existing hourly resources.
  getDmiClimate.collectDmiClimateDetails = async (cityId, shouldStop = () => false) => {
    if (typeof cityId !== 'string' || !Object.hasOwn(municipalities, cityId)) {
      throw new Error('DMI-klimadata er endnu ikke tilknyttet denne by.');
    }
    const municipality = municipalities[cityId];
    const result = { municipality, hour: {}, day: {} };
    for (const resolution of ['hour', 'day']) {
      for (const parameterId of detailParameters) {
        if (resolution === 'hour' && uiParameters.includes(parameterId)) continue;
        if (shouldStop()) throw new Error('DMI climate collection interrupted by shutdown');
        result[resolution][parameterId] = await resource(municipality.id, parameterId, resolution, true, shouldStop);
      }
    }
    const errors = [];
    for (const resolution of ['hour', 'day']) {
      for (const [parameterId, resourceResult] of Object.entries(result[resolution])) {
        if (resourceResult.error) errors.push({
          municipalityId: municipality.id, parameterId, timeResolution: resolution, error: resourceResult.error
        });
      }
    }
    if (errors.length) {
      const error = new AggregateError(
        errors.map((failure) => new Error(
          `${failure.municipalityId}/${failure.parameterId}/${failure.timeResolution}: ${failure.error}`
        )),
        `DMI climate detail collection failed: ${errors.map((failure) =>
          `${failure.municipalityId}/${failure.parameterId}/${failure.timeResolution}: ${failure.error}`).join('; ')}`
      );
      error.result = result;
      throw error;
    }
    return result;
  };
  getDmiClimate.collectDmiClimateDecades = async (cityId, shouldStop = () => false) => {
    const municipality = municipalityForCity(cityId);
    if (!municipality) throw new Error('DMI-klimadata er endnu ikke tilknyttet denne by.');
    const result = { municipality, '10years': {} };
    const failures = [];
    for (const parameter of ['acc_precip', 'mean_temp', 'bright_sunshine']) {
      if (shouldStop()) throw new Error('DMI climate collection interrupted by shutdown');
      const value = await resource(municipality.id, parameter, '10years', true, shouldStop);
      result['10years'][parameter] = value;
      if (value.error) failures.push(new Error(`${municipality.id}/${parameter}/10years: ${value.error}`));
    }
    if (failures.length) {
      const error = new AggregateError(failures, failures.map((failure) => failure.message).join('; '));
      error.result = result;
      throw error;
    }
    return result;
  };
  return getDmiClimate;
}

export const getDmiClimate = createDmiClimateClient();
export async function collectDmiClimateDetails(cityId, shouldStop = () => false) {
  const results = await Promise.allSettled([
    getDmiClimate.collectDmiClimateDetails(cityId, shouldStop), getDmiClimate.collectDmiClimateDecades(cityId, shouldStop)
  ]);
  const failures = results.filter((result) => result.status === 'rejected').map((result) => result.reason);
  if (failures.length) throw new AggregateError(failures, failures.map((failure) => failure.message).join('; '));
  return { ...results[0].value, ...results[1].value };
}
