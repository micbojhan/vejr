import { combineForecasts, forecastMetrics, makeForecastGraph } from './forecast-comparison.js';

const hour = 3_600_000;

export const cityComparisonStyles = {
  aarhus: { color: '#73c7ff', dash: '' },
  silkeborg: { color: '#ffbd70', dash: '9 4' },
  hurghada: { color: '#77e4b7', dash: '3 4' },
  'playa-del-ingles': { color: '#eda8ff', dash: '12 4 3 4' }
};

const comparisonMetrics = forecastMetrics.filter(({ key }) =>
  ['temperature', 'precipitation', 'windSpeed', 'cloudCover'].includes(key));

export async function loadCityForecast(city, fetchImpl, signal) {
  const response = await fetchImpl(`/api/weather?city=${encodeURIComponent(city.id)}&part=forecast`, { signal });
  if (!response.ok) throw new Error(`Prognosen kunne ikke hentes (HTTP ${response.status}).`);
  const data = await response.json();
  if (data.forecastError) throw new Error(data.forecastError);
  if (!Array.isArray(data.forecastAll) || !data.forecastAll.some((point) => Number.isFinite(Date.parse(point?.time)))) {
    throw new Error('Prognosen indeholder ingen gyldige tidspunkter.');
  }
  return {
    points: data.forecastAll,
    retrievedAt: data.forecastRetrievedAt,
    issuedAt: data.forecastUpdatedAt,
    historyError: data.historyError
  };
}

export function makeCityComparison(results, now, hours, hiddenCities = []) {
  const start = Math.floor(now / hour) * hour;
  const domain = { start, end: start + hours * hour, hourlyTicks: true };
  const sources = results.filter(({ city, data }) => data && !hiddenCities.includes(city.id))
    .map(({ city, data }) => ({
      id: city.id, label: city.name, ...cityComparisonStyles[city.id],
      points: data.points, includeInAverage: false
    }));
  const rows = combineForecasts(sources, now, domain.end, domain.start);
  const charts = comparisonMetrics.map((metric) => {
    const graph = makeForecastGraph(rows, sources, metric.key, domain);
    if (graph) graph.timeTicks = graph.timeTicks.filter((_, index) => index % 6 === 0);
    return { ...metric, graph };
  });
  return { domain, sources, rows, charts };
}
