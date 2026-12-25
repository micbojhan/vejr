import { combineForecasts, createForecastSources, forecastAverageContribution } from '../forecast-comparison.js';
import { forecastHistory } from './forecast-history.js';
import { forecastTimestamp as timestamp } from './forecast-timestamp.js';
import { cities } from '../cities.js';

const HOUR = 3_600_000;
const sourceKeys = {
  yr: 'yrForecast', met: 'metForecast', 'met-model': 'metModelForecast',
  icon: 'iconForecast', dmi: 'dmiForecast', 'dmi-model': 'dmiModelForecast',
  knmi: 'knmiForecast', ukmo: 'ukmoForecast', ecmwf: 'ecmwfForecast',
  'dwd-global': 'dwdGlobalForecast', 'dwd-aicon': 'dwdAiconForecast', 'dwd-eu': 'dwdEuForecast',
  'dwd-d2': 'dwdD2Forecast', 'dwd-d2-ruc': 'dwdD2RucForecast',
  'ecmwf-open-data': 'ecmwfOpenDataForecast',
  meteofrance: 'meteoFranceForecast', 'meteofrance-europe': 'meteoFranceEuropeForecast',
  'meteofrance-world': 'meteoFranceWorldForecast', chmi: 'chmiForecast',
  gfs: 'gfsForecast', 'gefs-ensemble': 'gefsEnsembleForecast', gem: 'gemForecast', jma: 'jmaForecast',
  cma: 'cmaForecast', bbc: 'bbcForecast'
};
const metrics = ['temperature', 'precipitation', 'windSpeed'];

export async function getHistoricalForecast(city, { now = Date.now(), history = forecastHistory } = {}) {
  const dateFormatter = new Intl.DateTimeFormat('sv-SE', {
    timeZone: cities[city]?.timeZone ?? 'Europe/Copenhagen', year: 'numeric', month: '2-digit', day: '2-digit'
  });
  const end = Math.floor(now / HOUR) * HOUR;
  const today = dateFormatter.format(now);
  const targets = [];
  for (let time = end - 26 * HOUR; time < end; time += HOUR) {
    if (dateFormatter.format(time) === today) targets.push(time);
  }
  if (!targets.length) return { points: [] };
  const snapshots = await history.listForecasts({
    city, targets, sources: Object.keys(sourceKeys)
  });
  const points = [];
  for (const target of targets) {
    const selected = new Map();
    for (const snapshot of snapshots) {
      const saved = timestamp(snapshot.savedAt);
      if (!Object.hasOwn(sourceKeys, snapshot.source) || selected.has(snapshot.source) ||
          !Number.isFinite(saved) || saved >= target) continue;
      if (['sourceRetrievedAt', 'sourceIssuedAt'].some((key) => {
        if (snapshot[key] == null) return false;
        const time = timestamp(snapshot[key]);
        return !Number.isFinite(time) || time > saved || time >= target;
      })) continue;
      if (!Array.isArray(snapshot.points)) continue;
      const matches = snapshot.points.filter((point) => timestamp(point?.time) === target);
      if (matches.length !== 1) continue;
      selected.set(snapshot.source, { snapshot, point: matches[0] });
    }
    const inputs = {};
    for (const [source, { point }] of selected) inputs[sourceKeys[source]] = [point];
    const sources = createForecastSources(inputs);
    const row = combineForecasts(sources, target, target + HOUR)[0];
    if (!row) continue;
    const contributors = {};
    const values = {};
    const used = new Set();
    for (const key of metrics) {
      const contribution = forecastAverageContribution(sources, row, key);
      contributors[key] = { count: contribution.count, source: contribution.source };
      values[key] = contribution.value;
      const available = sources.filter((source) => Number.isFinite(row.values[source.id]?.[key]));
      for (const source of available) used.add(source.id);
    }
    if (!used.size) continue;
    const sourceTimes = sources.map(({ id }) => {
      const { snapshot } = selected.get(id);
      return {
        source: id, savedAt: snapshot.savedAt,
        sourceRetrievedAt: snapshot.sourceRetrievedAt ?? null,
        sourceIssuedAt: snapshot.sourceIssuedAt ?? null,
        ...Object.fromEntries(metrics.map((key) =>
          [key, Number.isFinite(row.values[id]?.[key]) ? row.values[id][key] : null]))
      };
    });
    points.push({ time: row.time, ...values, contributors, sourceTimes });
  }
  return { points };
}
