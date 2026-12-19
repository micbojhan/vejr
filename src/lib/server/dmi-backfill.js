import { stations } from '../stations.js';
import { cities } from '../cities.js';
import { municipalityForCity } from './dmi-climate.js';
import { rawWeatherHistory } from './raw-weather-history.js';

const DAY = 24 * 3_600_000;
const LIMIT = 20_000;
const observationParameters = [
  'temp_dry', 'precip_past1h', 'humidity', 'pressure_at_sea', 'wind_speed',
  'wind_dir', 'temp_dew', 'wind_gust_always_past1h', 'wind_max', 'sun_last1h_glob', 'radia_glob_past1h'
];
const climateParameters = [
  'min_temp', 'max_temp_w_date', 'mean_temp', 'acc_precip', 'mean_relative_hum',
  'mean_pressure', 'mean_wind_speed', 'max_wind_speed_10min', 'max_wind_speed_3sec',
  'mean_wind_dir', 'bright_sunshine', 'no_lightning_strikes'
];
const stationClimateParameters = [
  'min_temp', 'mean_temp', 'max_temp_w_date', 'mean_relative_hum',
  'max_wind_speed_10min', 'max_wind_speed_3sec', 'mean_wind_dir', 'acc_precip'
];

export function dmiBackfillJobs() {
  const jobs = [];
  for (const station of Object.values(stations)) {
    for (const parameter of observationParameters) {
      jobs.push({ kind: 'observation', id: station.id, parameter });
    }
  }
  const municipalities = new Set(Object.keys(cities).map((id) => municipalityForCity(id)?.id).filter(Boolean));
  for (const id of municipalities) {
    for (const resolution of ['hour', 'day']) {
      for (const parameter of climateParameters) jobs.push({ kind: 'municipality', id, parameter, resolution });
    }
  }
  for (const id of new Set([...Object.keys(stations), '06180', '05202'])) {
    for (const parameter of stationClimateParameters) jobs.push({ kind: 'stationClimate', id, parameter });
  }
  return jobs;
}

function compactOffset(value) {
  const digits = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
  let number = value;
  let result = '';
  while (number > 0) {
    result = digits[number % 62] + result;
    number = Math.floor(number / 62);
  }
  return result;
}

function jobDetails(job, start, end) {
  const isObservation = job.kind === 'observation';
  const isMunicipality = job.kind === 'municipality';
  if (!isObservation && !isMunicipality && job.kind !== 'stationClimate') throw new TypeError('Invalid backfill job');
  const collection = isObservation ? 'metObs/collections/observation'
    : isMunicipality ? 'climateData/collections/municipalityValue' : 'climateData/collections/stationValue';
  const source = isObservation ? 'dmi-observation-backfill'
    : isMunicipality ? 'dmi-climate-backfill' : 'dmi-station-climate-backfill';
  const base = isObservation ? `observation-${job.id}-${job.parameter}`
    : isMunicipality ? `municipality-${job.id}-${job.parameter}-${job.resolution}`
      : `station-climate-${job.id}-${job.parameter}`;
  const url = new URL(`https://opendataapi.dmi.dk/v2/${collection}/items`);
  url.searchParams.set(isMunicipality ? 'municipalityId' : 'stationId', job.id);
  url.searchParams.set('parameterId', job.parameter);
  if (isMunicipality) url.searchParams.set('timeResolution', job.resolution);
  url.searchParams.set('datetime', `${new Date(start).toISOString()}/${new Date(end).toISOString()}`);
  url.searchParams.set('sortorder', isObservation ? 'observed,DESC' : 'from,DESC');
  url.searchParams.set('limit', String(LIMIT));
  return { source, base, url };
}

function pageResource(job, base, offset) {
  if (!offset) return base;
  const name = `${base}-offset-${offset}`;
  if (name.length <= 64) return name;
  const suffix = job.kind === 'municipality' ? `-${job.resolution}` : '';
  return `p-${job.id}-${job.parameter}${suffix}-${compactOffset(offset)}`;
}

function nextPage(payload, url, offset) {
  const links = (payload.links ?? []).filter((link) => link?.rel === 'next');
  if (links.length > 1 || (links.length && typeof links[0].href !== 'string')) throw new Error('Invalid DMI next link');
  if (!links.length) {
    if (payload.features.length === LIMIT) throw new Error('DMI response may be truncated');
    return null;
  }
  if (!payload.features.length) throw new Error('DMI returned a next page after an empty page');
  const next = new URL(links[0].href, url);
  const query = (value) => JSON.stringify([...value.searchParams].filter(([key]) => key !== 'offset').sort());
  const offsets = next.searchParams.getAll('offset');
  if (next.origin !== url.origin || next.pathname !== url.pathname || next.username || next.password || next.hash ||
      query(next) !== query(url) || offsets.length !== 1 || !/^[1-9]\d*$/.test(offsets[0]) ||
      Number(offsets[0]) !== offset + payload.features.length) {
    throw new Error('Unsafe or inconsistent DMI next link');
  }
  return next;
}

export async function collectDmiBackfill({
  now = Date.now(), jobs = dmiBackfillJobs(), archive = rawWeatherHistory,
  fetchImpl = (...args) => fetch(...args),
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  random = Math.random, logger = console
} = {}) {
  if (!Number.isFinite(now) || !Array.isArray(jobs)) throw new TypeError('Invalid backfill request');
  const start = now - 30 * DAY;
  const failures = [];
  let pages = 0;
  let records = 0;
  let attempted = false;
  for (const [index, job] of jobs.entries()) {
    try {
      const { source, base, url: initial } = jobDetails(job, start, now);
      let url = initial;
      let offset = 0;
      for (let page = 0; page < 20; page++) {
        let response;
        for (let attempt = 0; attempt < 3; attempt++) {
          if (attempted) await wait(1000 + Math.floor(random() * 2000));
          attempted = true;
          response = await fetchImpl(url, {
            headers: { Accept: 'application/geo+json, application/json' },
            signal: AbortSignal.timeout(30_000)
          });
          if (response.status !== 429 && response.status < 500) break;
          if (attempt < 2) await wait((attempt + 1) * 10_000);
        }
        if (!response.ok) throw new Error(`DMI HTTP ${response.status}`);
        const payload = await response.json();
        if (payload?.type !== 'FeatureCollection' || !Array.isArray(payload.features) ||
            payload.features.length > LIMIT || payload.numberReturned !== payload.features.length ||
            (payload.links !== undefined && !Array.isArray(payload.links)) ||
            payload.features.some((feature) => feature?.type !== 'Feature' ||
              feature.properties?.parameterId !== job.parameter ||
              feature.properties?.[job.kind === 'municipality' ? 'municipalityId' : 'stationId'] !== job.id ||
              (job.kind === 'municipality' && feature.properties?.timeResolution !== job.resolution))) {
          throw new Error('Invalid DMI backfill response');
        }
        const next = nextPage(payload, url, offset);
        const fetchedAt = new Date().toISOString();
        await archive.save({ source, resource: pageResource(job, base, offset), fetchedAt, payload });
        pages++;
        records += payload.features.length;
        if (!next) break;
        if (page === 19) throw new Error('DMI backfill exceeded 20 pages');
        offset += payload.features.length;
        url = next;
      }
      logger.log(`DMI backfill ${index + 1}/${jobs.length}: ${job.kind} ${job.id} ${job.parameter}${job.resolution ? ` ${job.resolution}` : ''}`);
    } catch (error) {
      failures.push({ job, error: error instanceof Error ? error.message : String(error) });
      logger.error(`DMI backfill ${index + 1}/${jobs.length} failed:`, failures.at(-1));
    }
  }
  return { start: new Date(start).toISOString(), end: new Date(now).toISOString(), pages, records, failures };
}
