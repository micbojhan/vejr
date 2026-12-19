import { forecastHistory } from './forecast-history.js';
import { isWeatherArchiveOnly } from './raw-weather-fetch.js';

export async function recordHistory({ city, forecasts = [], observations = [] }, history = forecastHistory) {
  if (isWeatherArchiveOnly()) return [];
  const jobs = [];
  for (const forecast of forecasts) {
    if (!Array.isArray(forecast.points) || !forecast.points.some((point) => Number.isFinite(Date.parse(point?.time)))) continue;
    jobs.push({
      source: forecast.source,
      run: () => history.saveForecast({ city, ...forecast })
    });
  }
  for (const observation of observations) {
    if (!observation.observations) continue;
    jobs.push({
      source: observation.source,
      run: () => history.saveObservations({ city, ...observation })
    });
  }

  const failures = [];
  await Promise.all(jobs.map(async (job) => {
    try {
      await job.run();
    } catch (error) {
      console.error(`Kunne ikke gemme vejrhistorik for ${job.source}:`, error);
      failures.push(job.source);
    }
  }));
  return failures;
}

export function historyWarning(failures) {
  return failures.length ? { historyError: `Historik kunne ikke gemmes for: ${failures.join(', ')}.` } : {};
}
