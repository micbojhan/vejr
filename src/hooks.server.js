import { building, dev } from '$app/environment';
import { createArchivedWeatherFetch, isWeatherArchiveOnly } from './lib/server/raw-weather-fetch.js';
import { startWeatherCollector } from './lib/server/weather-collector.js';

export async function handle({ event, resolve }) {
  if (isWeatherArchiveOnly() && /^\/api\/(?:rain-alert|nordic-radar)\/?$/.test(event.url.pathname)) {
    return Response.json({ error: 'Radar is unavailable in development archive mode' }, { status: 503 });
  }
  return resolve(event);
}

export async function handleFetch({ event, request, fetch }) {
  if (isWeatherArchiveOnly() && new URL(request.url).origin !== event.url.origin) {
    return createArchivedWeatherFetch({ fetchImpl: fetch })(request);
  }
  return fetch(request);
}

export function init() {
  if (!building && !dev) {
    const stop = startWeatherCollector();
    process.once('sveltekit:shutdown', stop);
  }
}
