import { building, dev } from '$app/environment';
import { startWeatherCollector } from './lib/server/weather-collector.js';

export function init() {
  if (!building && !dev) {
    const stop = startWeatherCollector();
    process.once('sveltekit:shutdown', stop);
  }
}
