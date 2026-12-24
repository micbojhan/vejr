import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { cities } from '../cities.js';
import { createDmiSiteCache } from './dmi-site-cache.js';
import { fetchArchivedWeather } from './raw-weather-fetch.js';
import { applyYrCacheHeaders } from './yr-cache-headers.js';

const dmi = 'https://www.dmi.dk/dmidk_byvejrWS/rest';
const yr = 'https://www.yr.no/api/v0';

export function createAdditionalWeatherFeeds({
  fetchImpl = (...args) => fetch(...args),
  dmiCache = createDmiSiteCache(),
  yrCache = createDmiSiteCache({ directory: path.resolve('.env.yr-site-cache') }),
  wait = pause,
  random = Math.random
} = {}) {
  async function collect(resources, shouldStop) {
    const failures = [];
    let requested = false;
    for (const [name, url] of resources) {
      if (shouldStop()) throw new Error('Additional weather collection interrupted by shutdown');
      const isYr = url.startsWith(yr);
      const cache = isYr ? yrCache : dmiCache;
      try {
        const result = await cache(`additional-${name}`, async (policy) => {
          policy.setRequestUrl?.(url);
          if (requested) await wait(1_000 + Math.round(random() * 2_000));
          if (shouldStop()) throw new Error('Additional weather collection interrupted by shutdown');
          requested = true;
          const response = await fetchImpl(url, {
            headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(20_000), redirect: 'error'
          });
          if (isYr) applyYrCacheHeaders(response.headers, policy);
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          try { await response.json(); }
          catch { throw new Error('Invalid JSON'); }
          return true;
        });
        if (Object.hasOwn(result, 'error')) throw new Error(result.error);
      } catch (error) {
        failures.push(new Error(`${name}: ${error instanceof Error ? error.message : error}`, { cause: error }));
      }
    }
    if (failures.length) throw new AggregateError(failures, failures.map((error) => error.message).join('; '));
  }

  async function collectAdditionalCityFeeds(cityId, { dmi: includeDmi = true, yr: includeYr = true, shouldStop = () => false } = {}) {
    if (typeof cityId !== 'string' || !Object.hasOwn(cities, cityId)) throw new Error('Unknown city');
    const id = cities[cityId].yrId;
    const location = `${yr}/locations/2-${id}`;
    const resources = [];
    if (includeDmi) resources.push([`dmi-texts-${id}`, `${dmi}/texts.json/${id}`]);
    if (includeYr) resources.push(
      [`yr-forecast-currenthour-${id}`, `${location}/forecast/currenthour`],
      [`yr-observations-${id}`, `${location}/observations`],
      [`yr-subseasonalforecast-${id}`, `${location}/subseasonalforecast`],
      [`yr-celestial-single-day-${id}`, `${location}/celestialeventssingleday?language=nb`],
      [`yr-warnings-extreme-${id}`, `${location}/warnings/extreme?language=nb`],
      [`yr-cameras-${id}`, `${location}/cameras?language=nb`]
    );
    return collect(resources, shouldStop);
  }

  function collectAdditionalGlobalFeeds({ dmi: includeDmi = true, yr: includeYr = true, shouldStop = () => false } = {}) {
    const resources = [];
    if (includeDmi) resources.push(
      ['dmi-sea-level-active', `${dmi}/vandstand/active`],
      ['dmi-warning-overview', `${dmi}/json/Danmark/DK/WarningOverview`],
      ['dmi-national-land', `${dmi}/json/Danmark/DK/land`],
      ['dmi-uv-nuv-clear-cloud', `${dmi}/json/nuv_clear_cloud`],
      ['dmi-uv-10min', `${dmi}/json/uv10min`],
      ['dmi-uv-recent', `${dmi}/json/recent_uv`],
      ['dmi-coordinate-forecast', 'https://www.dmi.dk/NinJo2DmiDk/ninjo2dmidk?cmd=llj&lon=9.56&lat=56.20&hrs=24'],
      ...['obs', 'fcst'].map((type) => [
        `dmi-sea-level-20676-${type}`,
        `https://www.dmi.dk/NinJo2DmiDk/ninjo2dmidk?cmd=odj&stations=20676&datatype=${type}`
      ]),
      ...['2988507', '6940424', '2618425', '3421319', '2611396', '2615876', '2623999']
        .map((id) => [`dmi-warning-${id}`, `${dmi}/texts/varsler/geonameid/${id}`]),
      ['dmi-texts-2623999', `${dmi}/texts.json/2623999`]
    );
    if (includeYr) resources.push(
      ['yr-articles', `${yr}/articles?language=nb`],
      ['yr-service-announcements', `${yr}/serviceannouncements/web?language=nb`]
    );
    return collect(resources, shouldStop);
  }

  return { collectAdditionalCityFeeds, collectAdditionalGlobalFeeds };
}

export const { collectAdditionalCityFeeds, collectAdditionalGlobalFeeds } =
  createAdditionalWeatherFeeds({ fetchImpl: fetchArchivedWeather });
