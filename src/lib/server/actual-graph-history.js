import { cities } from '../cities.js';
import { stations, stationForCity } from '../stations.js';
import { municipalityForCity } from './dmi-climate.js';
import { forecastTimestamp } from './forecast-timestamp.js';
import { forecastHistory } from './forecast-history.js';
import { rawWeatherHistory } from './raw-weather-history.js';
import { isGraphHistoryHours } from '../graph-history-range.js';
import { collectionStatus } from './collection-status.js';

const HOUR = 3_600_000;
const metrics = ['temperature', 'precipitation', 'windSpeed', 'humidity', 'pressure'];
const stationParameters = { temp_dry: 'temperature', precip_past1h: 'precipitation', wind_speed: 'windSpeed', humidity: 'humidity', pressure_at_sea: 'pressure' };
// DMI documents mean_pressure only as "Mean pressure", not sea-level pressure.
const municipalityParameters = { mean_temp: 'temperature', acc_precip: 'precipitation', mean_wind_speed: 'windSpeed', mean_relative_hum: 'humidity' };
const iso = (time) => new Date(time).toISOString();
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const reanalysisMetrics = ['temperature', 'apparentTemperature', 'precipitation', 'windSpeed', 'cloudCover', 'humidity', 'pressure'];

function validValue(metric, value) {
  return Number.isFinite(value) && (metric !== 'windSpeed' || value >= 0) &&
    (metric !== 'precipitation' || value >= 0) &&
    (metric !== 'humidity' || (value >= 0 && value <= 100)) &&
    (metric !== 'pressure' || value > 0);
}

function resourcesFor(id, parameters, municipality) {
  return Object.keys(parameters).map((parameter) => ({
    parameter,
    base: municipality ? `municipality-${id}-${parameter}-hour` : `observation-${id}-${parameter}`,
    compact: municipality ? `p-${id}-${parameter}-hour` : `p-${id}-${parameter}`
  }));
}

function matchesResource(resource, { base, compact }) {
  return resource === base || (resource.startsWith(`${base}-offset-`) &&
    /^[1-9]\d*$/.test(resource.slice(base.length + 8))) ||
    (resource.startsWith(`${compact}-`) && /^[0-9A-Za-z]+$/.test(resource.slice(compact.length + 1)));
}

function collectionQuery(payload) {
  const self = Array.isArray(payload.links) ? payload.links.find((link) => link?.rel === 'self') : undefined;
  try {
    const url = new URL(self.href);
    return `${url.origin}${url.pathname}?${JSON.stringify([...url.searchParams]
      .filter(([key]) => key !== 'offset').sort(([ak, av], [bk, bv]) => ak.localeCompare(bk) || av.localeCompare(bv)))}`;
  } catch { return undefined; }
}

function checkPagination(entry, entries, source, errors, visited = new Set()) {
  if (visited.has(entry)) return;
  visited.add(entry);
  const { payload, resource } = entry;
  if (!payload.features.length && entry.row.resource !== resource.base) return;
  const warning = `${source.label}: ${resource.parameter}: en arkiveret side mangler eller kan ikke knyttes til den valgte hentning; serien kan have huller.`;
  if (payload.links !== undefined && !Array.isArray(payload.links)) {
    errors.add(`${source.label}: ${resource.parameter}: ugyldige sidelinks for den valgte hentning.`);
    return;
  }
  for (const link of payload.links ?? []) {
    if (link?.rel !== 'next') continue;
    let next;
    try { next = new URL(link.href); } catch { /* Report unresolved pagination. */ }
    if (entry.query !== undefined &&
        collectionQuery({ links: [{ rel: 'self', href: link.href }] }) !== entry.query) {
      errors.add(warning);
      continue;
    }
    const offset = next?.searchParams.get('offset');
    const digits = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
    let compactOffset = '';
    if (next?.searchParams.getAll('offset').length === 1 &&
        /^[1-9]\d*$/.test(offset ?? '') && Number.isSafeInteger(Number(offset))) {
      for (let value = BigInt(offset); value > 0n; value /= 62n) compactOffset = digits[Number(value % 62n)] + compactOffset;
    }
    const basePage = `${resource.base}-offset-${offset}`;
    const compactPage = `${resource.compact}-${compactOffset}`;
    // The resource key alone is insufficient: pagination keys are reused on
    // every collection round. Match the actual query, or exact fetch timestamp
    // when the archived response has no self link.
    const page = compactOffset && entries.find((candidate) =>
      (candidate.row.resource === basePage || candidate.row.resource === compactPage) &&
      candidate.row.source === entry.row.source &&
      (entry.query !== undefined ? candidate.query === entry.query && candidate.fetched >= entry.fetched
        : candidate.query === undefined && candidate.fetched === entry.fetched));
    if (!page) errors.add(warning);
    else if (visited.has(page)) errors.add(warning);
    else checkPagination(page, entries, source, errors, visited);
  }
  visited.delete(entry);
}

async function readSource(source, id, parameters, municipality, { now, start, hours, history, errors }) {
  const resources = resourcesFor(id, parameters, municipality);
  let rows;
  try {
    rows = await history.listActualSnapshots({
      source: municipality ? 'dmi-climate' : 'dmi-observation', resources, start, end: now
    });
  } catch {
    errors.add(`${source.label}: råarkivet kunne ikke læses.`);
    return;
  }
  const selected = new Map();
  const seen = new Set();
  const entries = [];
  const latestRoots = new Map();
  for (const row of rows) {
    const resource = resources.find((item) => matchesResource(row.resource, item));
    if (!resource) continue;
    const fetched = forecastTimestamp(row.fetchedAt);
    if (!Number.isFinite(fetched) || fetched < start || fetched > now) continue;
    let payload;
    try { payload = JSON.parse(row.payloadJson); }
    catch {
      errors.add(`${source.label}: ${resource.parameter}: ugyldigt arkiveret JSON.`);
      continue;
    }
    if (!object(payload) || payload.type !== 'FeatureCollection' || !Array.isArray(payload.features) ||
        (payload.numberReturned !== undefined && payload.numberReturned !== payload.features.length)) {
      errors.add(`${source.label}: ${resource.parameter}: ugyldig arkiveret samling.`);
      continue;
    }
    const entry = { row, payload, resource, fetched, query: collectionQuery(payload) };
    entries.push(entry);
    if (row.resource === resource.base &&
        (!latestRoots.has(resource.parameter) || fetched > latestRoots.get(resource.parameter).fetched)) {
      latestRoots.set(resource.parameter, entry);
    }
    const candidates = new Map();
    for (const feature of payload.features) {
      const p = feature?.properties;
      if (!object(p) || feature.type !== 'Feature' || p.parameterId !== resource.parameter ||
          (municipality ? p.municipalityId !== id || p.timeResolution !== 'hour' : p.stationId !== id)) {
        errors.add(`${source.label}: ${resource.parameter}: ugyldig station, kommune eller parameter i arkivet.`);
        continue;
      }
      const metric = parameters[resource.parameter];
      const observed = forecastTimestamp(municipality ? p.from : p.observed);
      const time = !municipality && metric === 'precipitation' ? observed - HOUR : observed;
      const to = municipality ? forecastTimestamp(p.to) : observed;
      if (!Number.isFinite(time) || !Number.isFinite(to)) {
        errors.add(`${source.label}: ${resource.parameter}: ugyldigt måletidspunkt.`);
        continue;
      }
      // Station samples retain their ten-minute timestamps; municipality values remain hourly.
      if (time < start || time > now || time % (municipality ? HOUR : 600_000) !== 0 || to > now || to > fetched ||
          (municipality && to - time !== HOUR)) continue;
      if (!validValue(metric, p.value)) {
        errors.add(`${source.label}: ${resource.parameter}: ugyldig måleværdi.`);
        continue;
      }
      const metadata = {
        parameterId: resource.parameter, fetchedAt: row.fetchedAt,
        ...(municipality ? { from: p.from, to: p.to, timeResolution: 'hour',
          semantics: metric === 'precipitation' ? 'hourly-accumulation' : 'hourly-mean' }
          : metric === 'precipitation' ? { observed: p.observed, from: iso(time), to: p.observed,
            timeResolution: 'hour', semantics: 'past-hour-accumulation' }
            : { observed: p.observed, semantics: 'station-observation' })
      };
      for (const key of ['qcStatus', 'created', 'calculatedAt']) {
        if (typeof p[key] === 'string') metadata[key] = p[key];
      }
      const key = `${time}/${metric}`;
      const previous = candidates.get(key);
      if (previous && previous.value !== p.value) {
        candidates.set(key, { ambiguous: true });
        errors.add(`${source.label}: ${resource.parameter}: modstridende værdier for samme tidspunkt.`);
      } else if (!previous) candidates.set(key, { time, metric, value: p.value, metadata, entry });
    }
    for (const [key, candidate] of candidates) {
      if (candidate.ambiguous) continue;
      const previous = selected.get(key);
      if (!previous || fetched > previous.fetched) selected.set(key, { ...candidate, fetched });
      else if (fetched === previous.fetched && candidate.value !== previous.value) {
        selected.set(key, { ...previous, ambiguous: true });
        errors.add(`${source.label}: ${resource.parameter}: modstridende værdier for samme hentetidspunkt.`);
      }
    }
  }
  const relevant = new Set(latestRoots.values());
  for (const value of selected.values()) {
    if (!value.ambiguous) relevant.add(value.entry);
  }
  for (const entry of relevant) checkPagination(entry, entries, source, errors);
  const points = new Map();
  for (const value of selected.values()) {
    if (value.ambiguous) continue;
    seen.add(value.metric);
    if (!points.has(value.time)) points.set(value.time, {
      time: iso(value.time), ...Object.fromEntries(metrics.map((metric) => [metric, null])), metadata: {}, details: {}
    });
    const point = points.get(value.time);
    point[value.metric] = value.value;
    point.metadata[value.metric] = value.metadata;
    point.details[value.metric] = value.metadata.from
      ? `${value.metric === 'precipitation' ? 'Nedbør i perioden' : 'Timemiddel'}: ${value.metadata.from} – ${value.metadata.to}`
      : `Stationsmåling: ${value.metadata.observed}`;
  }
  source.points = [...points.entries()].sort(([a], [b]) => a - b).map(([, point]) => point);
  for (const [parameter, metric] of Object.entries(parameters)) {
    if (!seen.has(metric)) errors.add(`${source.label}: ${parameter}: ingen gyldige arkiverede timemålinger i de seneste ${hours} timer.`);
  }
}

async function readReanalysis(source, cityId, { now, start, hours, history, errors }) {
  let records;
  try {
    records = await history.listObservations({ city: cityId, source: 'open-meteo-reanalysis' });
  } catch {
    errors.add(`${source.label}: historikdatabasen kunne ikke læses.`);
    return;
  }
  const timestamp = (record) => forecastTimestamp(record.sourceRetrievedAt ?? record.savedAt);
  records.sort((a, b) => timestamp(b) - timestamp(a) ||
    forecastTimestamp(b.savedAt) - forecastTimestamp(a.savedAt));
  const points = new Map();
  for (const record of records) {
    const saved = forecastTimestamp(record.savedAt);
    const retrieved = timestamp(record);
    if (record.type !== 'observations' || record.city !== cityId ||
        record.source !== 'open-meteo-reanalysis' || !Number.isFinite(saved) ||
        saved > now || !Number.isFinite(retrieved) || retrieved > saved || !object(record.observations) ||
        !Array.isArray(record.observations.points)) {
      errors.add(`${source.label}: ugyldig arkiveret reanalysepost.`);
      continue;
    }
    for (const value of record.observations.points) {
      const time = forecastTimestamp(value?.time);
      if (!Number.isFinite(time) || time % HOUR !== 0) {
        errors.add(`${source.label}: ugyldigt historisk måletidspunkt.`);
        continue;
      }
      if (time < start || time + HOUR > now) continue;
      const point = points.get(time) ?? {
        time: iso(time),
        ...Object.fromEntries(reanalysisMetrics.map((metric) => [metric, null])),
        metadata: {}, details: {}
      };
      for (const metric of reanalysisMetrics) {
        if (Number.isFinite(point[metric]) || !validValue(metric, value?.[metric])) continue;
        point[metric] = value[metric];
        point.metadata[metric] = {
          model: record.observations.model ?? 'ecmwf_ifs025',
          fetchedAt: record.sourceRetrievedAt ?? record.savedAt,
          timeResolution: 'hour',
          semantics: metric === 'precipitation' ? 'completed-hour-accumulation' : 'hourly-reanalysis'
        };
        point.details[metric] = 'Open-Meteo historisk IFS-reanalyse';
      }
      points.set(time, point);
    }
  }
  source.points = [...points.values()].sort((a, b) => Date.parse(a.time) - Date.parse(b.time));
  if (!source.points.length) {
    errors.add(`${source.label}: ingen gemte værdier i de seneste ${hours} timer; indsamlingsjobbet har muligvis endnu ikke kørt.`);
  }
}

async function readHurghadaObservations(source, { now, start, hours, history, errors }) {
  let records;
  try {
    records = await history.listObservations({ city: 'hurghada', source: source.id });
  } catch {
    errors.add(`${source.label}: historikdatabasen kunne ikke læses.`);
    return;
  }
  records.sort((a, b) => forecastTimestamp(b.savedAt) - forecastTimestamp(a.savedAt));
  const points = new Map();
  const seen = new Set();
  let latest = -Infinity;
  for (const record of records) {
    const saved = forecastTimestamp(record.savedAt);
    const fetched = forecastTimestamp(record.sourceRetrievedAt);
    if (record.type !== 'observations' || record.city !== 'hurghada' || record.source !== source.id ||
        !Number.isFinite(saved) || saved > now || !Number.isFinite(fetched) || fetched > saved ||
        record.observations?.station !== 'EGI0000HEGN' || !Array.isArray(record.observations.points)) {
      errors.add(`${source.label}: ugyldig arkiveret observationspost.`);
      continue;
    }
    for (const value of record.observations.points) {
      const time = forecastTimestamp(value?.time);
      if (!Number.isFinite(time) || time > fetched) {
        errors.add(`${source.label}: ugyldigt observationstidspunkt.`);
        continue;
      }
      if (seen.has(time)) continue;
      seen.add(time);
      const valid = ['temperature', 'windSpeed'].filter((metric) =>
        validValue(metric, value[metric]) &&
        (metric !== 'temperature' || (value[metric] >= -90 && value[metric] <= 65)) &&
        (metric !== 'windSpeed' || value[metric] <= 150));
      if (!valid.length) continue;
      latest = Math.max(latest, time);
      if (time < start || time > now) continue;
      const point = points.get(time) ?? {
        time: iso(time), ...Object.fromEntries(reanalysisMetrics.map((metric) => [metric, null])), metadata: {}, details: {}
      };
      for (const metric of valid) {
        if (point[metric] !== null) continue;
        point[metric] = value[metric];
        point.metadata[metric] = { observed: iso(time), fetchedAt: record.sourceRetrievedAt,
          stationId: 'HEGN', semantics: 'station-observation' };
        point.details[metric] = `NOAA GHCNh, Hurghada lufthavn HEGN: ${iso(time)}`;
      }
      points.set(time, point);
    }
  }
  source.points = [...points.values()].sort((a, b) => Date.parse(a.time) - Date.parse(b.time));
  if (!source.points.length) errors.add(`${source.label}: ingen gemte målinger i de seneste ${hours} timer.`);
  if (Number.isFinite(latest) && now - latest > 24 * HOUR) {
    errors.add(`${source.label}: seneste gemte måling er ${iso(latest)}; kilden er forsinket.`);
  }
}

export async function getActualGraphHistory(cityId, stationId, {
  now = Date.now(), history = rawWeatherHistory, observationHistory = forecastHistory,
  status = collectionStatus, hours = 12
} = {}) {
  if (!Object.hasOwn(cities, cityId) || !Number.isFinite(now) || !isGraphHistoryHours(hours)) throw new TypeError('Invalid actual history request');
  const city = cities[cityId];
  const station = stationId === undefined ? stationForCity(cityId) : stations[stationId];
  if (stationId !== undefined && !Object.hasOwn(stations, stationId)) throw new TypeError('Invalid station');
  const municipality = municipalityForCity(cityId);
  const errors = new Set();
  const sources = [];
  const context = { now, start: Math.ceil((now - hours * HOUR) / 600_000) * 600_000, hours, history, errors };
  if (city.coverage?.dmi === false) {
    const source = {
      id: 'open-meteo-reanalysis', label: 'Open-Meteo IFS 9 km (historisk reanalyse)',
      color: '#91d9ff', includeInAverage: false, points: []
    };
    sources.push(source);
    await readReanalysis(source, cityId, { ...context, history: observationHistory });
    if (cityId === 'hurghada') {
      const stationSource = {
        id: 'noaa-ghcnh-hegn', label: 'NOAA GHCNh: Hurghada lufthavn HEGN (forsinkede stationsmålinger)',
        color: '#ffcf5c', includeInAverage: false, stationId: 'HEGN', points: []
      };
      sources.push(stationSource);
      await readHurghadaObservations(stationSource, { ...context, history: observationHistory });
      try {
        const job = (await status.list()).find((entry) => entry.key === 'collector-hurghada-ghcnh-observations');
        if (job?.lastSucceeded === 0 && Number.isFinite(job.lastAttempt) && job.lastAttempt <= now) {
          errors.add(`${stationSource.label}: seneste indsamling mislykkedes ${iso(job.lastAttempt)}; arkiverede målinger er bevaret.`);
        }
      } catch {
        errors.add(`${stationSource.label}: indsamlingsstatus kunne ikke læses.`);
      }
    }
    return { sources, errors: [...errors].sort() };
  }
  if (station) sources.push({
    id: 'dmi-observation', label: `DMI station: ${station.name}`, color: '#ffcf5c',
    includeInAverage: false, stationId: station.id, points: []
  });
  if (municipality) sources.push({
    id: 'dmi-municipality', label: `DMI kommune: ${municipality.name}`, color: '#52e0cc',
    includeInAverage: false, municipalityId: municipality.id, points: []
  });
  if (!station) errors.add('Ingen DMI-station er tilknyttet denne by.');
  if (!municipality) errors.add('Ingen DMI-kommune er tilknyttet denne by.');
  await Promise.all(sources.map((source) => readSource(source,
    source.stationId ?? source.municipalityId,
    source.stationId ? stationParameters : municipalityParameters, !source.stationId, context)));
  if (municipality) errors.add(`DMI kommune: ${municipality.name}: mean_pressure er udeladt; tryk ved havniveau er ikke verificeret.`);
  return { sources, errors: [...errors].sort() };
}
