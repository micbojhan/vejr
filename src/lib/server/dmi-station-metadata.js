import path from 'node:path';
import { createDmiSiteCache } from './dmi-site-cache.js';
import { fetchArchivedWeather, runWithLiveWeather } from './raw-weather-fetch.js';

const limit = 1000;
const maximumPages = 20;
const timeout = 10 * 60_000;
const delay = 30 * 60_000;
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function nextOffset(payload, url, offset, matched) {
  const count = payload.features.length;
  const links = payload.links ?? [];
  if (!Array.isArray(links) || links.some((link) => !object(link))) {
    throw new Error('Invalid DMI station metadata links');
  }
  const next = links.filter((link) => link.rel === 'next');
  if (next.length > 1) throw new Error('Invalid DMI station metadata pagination');
  const following = offset + count;
  if (matched !== undefined && following > matched) throw new Error('Invalid DMI station metadata total');
  if (next.length) {
    if (!count || typeof next[0].href !== 'string') throw new Error('Invalid DMI station metadata next link');
    let target;
    try { target = new URL(next[0].href, url); }
    catch { throw new Error('Invalid DMI station metadata next link'); }
    const query = (value) => JSON.stringify([...value.searchParams.entries()]
      .filter(([key]) => key !== 'offset')
      .sort(([ak, av], [bk, bv]) => ak.localeCompare(bk) || av.localeCompare(bv)));
    const offsets = target.searchParams.getAll('offset');
    if (target.origin !== url.origin || target.pathname !== url.pathname || target.username || target.password ||
        target.hash || query(target) !== query(url) || offsets.length !== 1 ||
        !/^(0|[1-9]\d*)$/.test(offsets[0]) || !Number.isSafeInteger(Number(offsets[0])) ||
        Number(offsets[0]) !== following || (matched !== undefined && following >= matched)) {
      throw new Error('Unsafe DMI station metadata next link');
    }
  }
  if (!count) {
    if (matched !== undefined && following !== matched) throw new Error('Incomplete DMI station metadata');
    return null;
  }
  if (matched !== undefined && following === matched) return null;
  return following;
}

export function createDmiStationMetadataCollector({
  fetchImpl = fetchArchivedWeather,
  cache = createDmiSiteCache({ directory: path.resolve('.env.weather-collector-cache') }),
  now = Date.now,
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
} = {}) {
  let queue = Promise.resolve();
  let requested = false;

  async function fetchPage(url, deadline, shouldStop) {
    const request = queue.then(async () => {
      if (requested) await wait(1000);
      if (shouldStop()) throw new Error('DMI station metadata collection interrupted by shutdown');
      const remaining = deadline - now();
      if (remaining <= 0) throw new Error('DMI station metadata time limit exceeded');
      requested = true;
      try {
        return await fetchImpl(url.toString(), {
          headers: { Accept: 'application/geo+json, application/json' },
          signal: AbortSignal.timeout(Math.min(20_000, remaining)),
          redirect: 'error'
        });
      } catch {
        throw new Error('DMI station metadata request failed');
      }
    });
    queue = request.catch(() => {});
    return request;
  }

  async function collectType(type, shouldStop) {
    const result = await cache(`collector-dmi-${type.toLowerCase()}-station-metadata`, async (policy) => {
      policy.setMinimumDelay(delay);
      const start = now();
      const url = new URL(`https://opendataapi.dmi.dk/v2/${type}/collections/station/items`);
      url.search = new URLSearchParams({
        status: 'Active', datetime: new Date(start).toISOString(), limit: String(limit), offset: '0'
      });
      let offset = 0;
      let matched;
      for (let page = 0; page < maximumPages; page++) {
        if (shouldStop()) throw new Error('DMI station metadata collection interrupted by shutdown');
        if (now() >= start + timeout) throw new Error('DMI station metadata time limit exceeded');
        url.searchParams.set('offset', String(offset));
        policy.setRequestUrl?.(url);
        const response = await fetchPage(url, start + timeout, shouldStop);
        if (!response.ok) throw new Error(`DMI station metadata HTTP ${response.status}`);
        let payload;
        try { payload = await response.json(); }
        catch { throw new Error('Invalid DMI station metadata JSON'); }
        if (now() >= start + timeout) throw new Error('DMI station metadata time limit exceeded');
        if (!object(payload) || payload.type !== 'FeatureCollection' || !Array.isArray(payload.features) ||
            payload.features.length > limit ||
            payload.features.some((feature) => !object(feature) || feature.type !== 'Feature' || !object(feature.properties)) ||
            (payload.numberReturned !== undefined && payload.numberReturned !== payload.features.length)) {
          throw new Error('Invalid DMI station metadata response');
        }
        if (payload.numberMatched !== undefined && payload.numberMatched !== 'unknown') {
          if (!Number.isSafeInteger(payload.numberMatched) || payload.numberMatched < 0 ||
              (matched !== undefined && matched !== payload.numberMatched)) {
            throw new Error('Invalid DMI station metadata total');
          }
          matched = payload.numberMatched;
        }
        const next = nextOffset(payload, url, offset, matched);
        if (next === null) return { pages: page + 1, stations: offset + payload.features.length };
        offset = next;
      }
      throw new Error('DMI station metadata page limit exceeded');
    });
    if (result.error) throw new Error(`${type}: ${result.error}`);
    return result.data;
  }

  return async function collectDmiStationMetadata(shouldStop = () => false) {
    return runWithLiveWeather(async () => {
      const results = await Promise.allSettled(['metObs', 'oceanObs'].map((type) => collectType(type, shouldStop)));
      const failures = results.filter((result) => result.status === 'rejected').map((result) => result.reason);
      if (failures.length) throw new AggregateError(failures, 'DMI station metadata collection failed');
      return { metObs: results[0].value, oceanObs: results[1].value };
    });
  };
}

export const collectDmiStationMetadata = createDmiStationMetadataCollector();
