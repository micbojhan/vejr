import { combineForecasts, forecastMetrics } from './forecast-comparison.js';
import { selectTodayTomorrow } from './today-tomorrow.js';

export function buildHourlyOverview(sources, climate, now = Date.now(), timeZone = 'Europe/Copenhagen') {
  const dateFormatter = new Intl.DateTimeFormat('sv-SE', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit'
  });
  const forecast = selectTodayTomorrow(combineForecasts(sources, now, Infinity), now, timeZone).map((row) => {
    const contributors = {};
    const metrics = {};
    for (const { key } of forecastMetrics) {
      const available = sources.filter((source) => Number.isFinite(row.values[source.id]?.[key]));
      contributors[key] = { count: available.length, source: available.length === 1 ? available[0].id : null };
      metrics[key] = available.length === 1 ? row.values[available[0].id][key] : row.average[key];
    }
    const met = row.values.met;
    return {
      time: row.time, ...metrics,
      precipitationProbability: Number.isFinite(met?.precipitationProbability) ? met.precipitationProbability : null,
      windGust: Number.isFinite(met?.windGust) ? met.windGust : null,
      kind: 'forecast', contributors
    };
  });

  const today = dateFormatter.format(now);
  const actualByTime = new Map();
  for (const [parameter, metric] of [
    ['mean_temp', 'temperature'], ['acc_precip', 'precipitation'], ['mean_wind_speed', 'windSpeed']
  ]) {
    const latest = new Map();
    for (const point of climate?.[parameter]?.data?.points ?? []) {
      const from = Date.parse(point.from);
      const to = Date.parse(point.to);
      if (!Number.isFinite(from) || to - from !== 3_600_000 || to > now ||
          dateFormatter.format(from) !== today || !Number.isFinite(point.value)) continue;
      const created = Date.parse(point.created);
      const revision = Number.isFinite(created) ? created : -Infinity;
      if (!latest.has(from) || revision > latest.get(from).revision) {
        latest.set(from, { value: point.value, revision });
      }
    }
    for (const [time, { value }] of latest) {
      if (!actualByTime.has(time)) {
        actualByTime.set(time, {
          time: new Date(time).toISOString(), temperature: null, precipitation: null,
          windSpeed: null, windGust: null, precipitationProbability: null, kind: 'actual'
        });
      }
      actualByTime.get(time)[metric] = value;
    }
  }
  const actual = [...actualByTime.entries()].sort(([a], [b]) => a - b).map(([, point]) => point);
  return { actual, forecast };
}

export function mergeHistoricalForecasts(actual, historical) {
  const points = new Map(actual.map((point) => [Date.parse(point.time), { ...point }]));
  for (const forecast of historical ?? []) {
    const time = Date.parse(forecast.time);
    if (!Number.isFinite(time)) continue;
    const point = points.get(time) ?? {
      time: new Date(time).toISOString(), temperature: null, precipitation: null,
      windSpeed: null, windGust: null, precipitationProbability: null, kind: 'actual',
      actualMissing: true
    };
    point.historical = forecast;
    points.set(time, point);
  }
  return [...points.entries()].sort(([a], [b]) => a - b).map(([, point]) => point);
}
