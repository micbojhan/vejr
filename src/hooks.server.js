import { building, dev } from '$app/environment';
import { createArchivedWeatherFetch, isWeatherArchiveOnly } from './lib/server/raw-weather-fetch.js';
import { startWeatherCollector } from './lib/server/weather-collector.js';
import { registerWeatherShutdown } from './lib/server/weather-shutdown.js';

export async function handleFetch({ event, request, fetch }) {
  if (isWeatherArchiveOnly() && new URL(request.url).origin !== event.url.origin) {
    return createArchivedWeatherFetch({ fetchImpl: fetch })(request);
  }
  return fetch(request);
}

export function init() {
  if (!building && !dev) {
    const stop = startWeatherCollector();
    registerWeatherShutdown(stop);
  }
}
