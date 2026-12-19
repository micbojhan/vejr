import { forecastMetrics, forecastSourceStyles } from '../forecast-comparison.js';
import { cities } from '../cities.js';
import { forecastHistory } from './forecast-history.js';
import { forecastTimestamp } from './forecast-timestamp.js';
import { isGraphHistoryHours } from '../graph-history-range.js';

const HOUR = 3_600_000;
const sourceIds = Object.keys(forecastSourceStyles);

// end is exclusive; points cover completed hours and the current hour.
export async function getForecastGraphHistory(city, { now = Date.now(), history = forecastHistory, hours = 12 } = {}) {
  if (!isGraphHistoryHours(hours)) throw new TypeError('Invalid graph history range');
  const end = Math.floor(now / HOUR) * HOUR;
  const targets = Array.from({ length: hours + 1 }, (_, index) => end - (hours - index) * HOUR);
  const snapshots = await history.listForecasts({ city, targets, sources: sourceIds, includeCurrentHour: true });
  const points = targets.map((target) => {
    const values = Object.fromEntries(sourceIds.map((id) => [id, null]));
    const selected = new Map();
    for (const snapshot of snapshots) {
      if (!Object.hasOwn(values, snapshot.source)) continue;
      const saved = forecastTimestamp(snapshot.savedAt);
      if (!Number.isFinite(saved) || saved >= target ||
          (selected.has(snapshot.source) && selected.get(snapshot.source) >= saved)) continue;
      if (['sourceRetrievedAt', 'sourceIssuedAt'].some((key) => {
        if (snapshot[key] == null) return false;
        const time = forecastTimestamp(snapshot[key]);
        return !Number.isFinite(time) || time > saved || time >= target;
      })) continue;
      if (!Array.isArray(snapshot.points)) continue;
      const matches = snapshot.points.filter((point) => forecastTimestamp(point?.time) === target);
      if (matches.length !== 1) continue;
      const point = matches[0];
      selected.set(snapshot.source, saved);
      values[snapshot.source] = {
        savedAt: snapshot.savedAt,
        sourceRetrievedAt: snapshot.sourceRetrievedAt ?? null,
        sourceIssuedAt: snapshot.sourceIssuedAt ?? null,
        metrics: Object.fromEntries(forecastMetrics.map(({ key }) =>
          [key, Number.isFinite(point[key]) ? point[key] : null]))
      };
    }
    return { time: new Date(target).toISOString(), values };
  });
  return {
    city,
    timeZone: cities[city].timeZone,
    start: new Date(targets[0]).toISOString(),
    end: new Date(end + HOUR).toISOString(),
    metrics: forecastMetrics,
    sources: sourceIds.map((id) => ({ id, ...forecastSourceStyles[id] })),
    points
  };
}
