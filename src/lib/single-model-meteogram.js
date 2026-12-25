import { forecastSourceStyles } from './forecast-comparison.js';

const HOUR = 3_600_000;
export const METEOGRAM_WIDTH = 1160;
export const METEOGRAM_AXIS_START = 70;
export const METEOGRAM_AXIS_WIDTH = 1060;
const openMeteoIds = new Set([
  'met-model', 'icon', 'dwd-global', 'dwd-aicon', 'dwd-eu', 'dwd-d2', 'dwd-d2-ruc',
  'dmi-model', 'knmi', 'ukmo', 'ecmwf', 'ecmwf-open-data', 'meteofrance',
  'meteofrance-europe', 'meteofrance-world', 'chmi', 'gfs', 'gefs-ensemble', 'gem', 'jma', 'cma'
]);
const instant = (value) => typeof value === 'string' && /(?:Z|[+-]\d\d:\d\d)$/i.test(value)
  ? Date.parse(value) : NaN;
const nonnegative = (value) => Number.isFinite(value) && value >= 0 ? value : null;

export function meteogramIssuedAt(source) {
  const value = source?.id === 'met' ? source.issuedAt : null;
  const match = typeof value === 'string'
    ? /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.\d+)?(Z|[+-]\d{2}:\d{2})$/.exec(value) : null;
  if (!match || match[2] === '-00:00' || !Number.isFinite(instant(value))) return null;
  const local = Date.parse(`${match[1]}Z`);
  return Number.isFinite(local) && new Date(local).toISOString().slice(0, 19) === match[1] ? value : null;
}

export function meteogramTimeZone(zone) {
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone }).format(0);
    return typeof zone === 'string' && zone ? zone : 'UTC';
  } catch {
    return 'UTC';
  }
}

export function localDate(time, timeZone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(time).map(({ type, value }) => [type, value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function dayDomain(date, timeZone) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date ?? '')) return null;
  const base = Date.parse(`${date}T00:00:00Z`);
  if (!Number.isFinite(base) || new Date(base).toISOString().slice(0, 10) !== date) return null;
  const next = new Date(base + 86_400_000).toISOString().slice(0, 10);
  const boundary = (target) => {
    let lo = base - 2 * 86_400_000;
    let hi = base + 3 * 86_400_000;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (localDate(mid, timeZone) < target) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  const start = boundary(date);
  const end = boundary(next);
  return end > start && localDate(start, timeZone) === date ? { start, end } : null;
}

export function normalizeMeteogramPoint(sourceId, point) {
  const time = instant(point?.time);
  if (!Number.isFinite(time)) return null;
  const openMeteo = openMeteoIds.has(sourceId);
  const known = openMeteo || ['met', 'yr', 'dmi', 'bbc'].includes(sourceId);
  if (!known) return null;
  const cloudCover = openMeteo || sourceId === 'met' ? point.cloudCover : null;
  const wind = openMeteo || sourceId === 'met' || sourceId === 'bbc';
  const result = {
    time,
    temperature: Number.isFinite(point.temperature) ? point.temperature : null,
    precipitation: openMeteo || sourceId === 'met' ? nonnegative(point.precipitation) : null,
    windSpeed: wind ? nonnegative(point.windSpeed) : null,
    windGust: ['met', 'bbc'].includes(sourceId) ? nonnegative(point.windGust) : null,
    windDirection: sourceId === 'met' && Number.isFinite(point.windDirection) &&
      point.windDirection >= 0 && point.windDirection <= 360 ? point.windDirection : null,
    cloudCover: Number.isFinite(cloudCover) && cloudCover >= 0 && cloudCover <= 100 ? cloudCover : null,
    retrievedAt: Number.isFinite(instant(point.retrievedAt)) ? point.retrievedAt : null
  };
  return ['temperature', 'precipitation', 'windSpeed', 'windGust', 'windDirection', 'cloudCover']
    .some((key) => result[key] !== null) ? result : null;
}

export function meteogramSources(sources) {
  return (Array.isArray(sources) ? sources : []).filter((source) =>
    source && Object.hasOwn(forecastSourceStyles, source.id) && Array.isArray(source.points) &&
    source.points.some((point) => normalizeMeteogramPoint(source.id, point)));
}

export function meteogramPoints(source, domain) {
  if (!source || !domain) return [];
  const byTime = new Map();
  for (const raw of source.points) {
    const point = normalizeMeteogramPoint(source.id, raw);
    if (!point || point.time < domain.start || point.time >= domain.end) continue;
    // Conflicting duplicate times cannot be assigned a reliable value.
    byTime.set(point.time, byTime.has(point.time) ? null : point);
  }
  return [...byTime.entries()].sort(([a], [b]) => a - b).flatMap(([, point]) => point ? [point] : []);
}

export function meteogramPrecipitationIntervals(source, domain) {
  if (!domain || !source || !Array.isArray(source.points)) return { known: [], missing: [] };
  const byTime = new Map();
  for (const raw of source.points) {
    const time = instant(raw?.time);
    if (!Number.isFinite(time) || time >= domain.end || time + HOUR <= domain.start) continue;
    byTime.set(time, byTime.has(time) ? null : normalizeMeteogramPoint(source.id, raw));
  }
  const known = [...byTime.entries()].sort(([a], [b]) => a - b).flatMap(([time, point]) =>
    point?.precipitation !== null && point?.precipitation !== undefined ? [{
      start: Math.max(time, domain.start), end: Math.min(time + HOUR, domain.end),
      from: time, to: time + HOUR, value: point.precipitation
    }] : []);
  const missing = [];
  let cursor = domain.start;
  for (const interval of known) {
    if (interval.start > cursor) missing.push({ start: cursor, end: interval.start });
    cursor = Math.max(cursor, interval.end);
  }
  if (cursor < domain.end) missing.push({ start: cursor, end: domain.end });
  return { known, missing };
}

export function sunEvents(celestial, date, timeZone, domain) {
  const days = celestial?.days;
  if (!Array.isArray(days) || !domain) return [];
  return days.filter((day) => day?.date === date).flatMap((day) =>
    [['sunrise', 'Solopgang'], ['sunset', 'Solnedgang']].flatMap(([key, label]) => {
      const event = day.sun?.[key];
      const time = instant(typeof event === 'string' ? event : event?.time);
      return Number.isFinite(time) && time >= domain.start && time < domain.end &&
        localDate(time, timeZone) === date ? [{ key, label, time }] : [];
    }));
}

export function seriesPath(points, key, x, y) {
  let path = '';
  let previous = null;
  for (const point of points) {
    const value = point[key];
    if (value === null) { previous = null; continue; }
    path += `${previous !== null && point.time - previous <= HOUR ? ' L' : ' M'}${x(point.time)},${y(value)}`;
    previous = point.time;
  }
  return path.trim();
}

export function cloudSymbol(cover) {
  if (!Number.isFinite(cover) || cover < 0 || cover > 100) return null;
  if (cover === 0) return '○';
  if (cover <= 25) return '◔';
  if (cover <= 50) return '◑';
  if (cover <= 75) return '◕';
  return '●';
}

export function nearestMeteogramTime(points, domain, rect, clientX) {
  if (!points.length || !domain || !rect || !Number.isFinite(clientX) ||
      !Number.isFinite(rect.left) || !Number.isFinite(rect.width) || rect.width <= 0) return null;
  const svgX = (clientX - rect.left) / rect.width * METEOGRAM_WIDTH;
  const time = domain.start + (svgX - METEOGRAM_AXIS_START) / METEOGRAM_AXIS_WIDTH * (domain.end - domain.start);
  return points.reduce((nearest, point) =>
    Math.abs(point.time - time) < Math.abs(nearest.time - time) ? point : nearest).time;
}

export function createMeteogramPointer() {
  let start = null;
  const moved = (event) => Math.hypot(event.clientX - start.x, event.clientY - start.y) > 8;
  return {
    down(event) {
      if (start || event.isPrimary === false || event.button !== 0) {
        start = null;
        return;
      }
      start = { id: event.pointerId, x: event.clientX, y: event.clientY, dragged: false };
    },
    move(event, points, domain, rect) {
      if (start) {
        if (event.pointerId === start.id && moved(event)) start.dragged = true;
        return null;
      }
      return event.pointerType === 'mouse' && event.buttons === 0
        ? nearestMeteogramTime(points, domain, rect, event.clientX) : null;
    },
    up(event, points, domain, rect) {
      if (!start || event.pointerId !== start.id) return null;
      const dragged = start.dragged || moved(event);
      start = null;
      return dragged ? null : nearestMeteogramTime(points, domain, rect, event.clientX);
    },
    cancel(event) {
      if (start && event.pointerId === start.id) start = null;
    }
  };
}
