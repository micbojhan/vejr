import { fetchArchivedWeather, isWeatherArchiveOnly } from './raw-weather-fetch.js';

const url = 'https://api.rainviewer.com/public/weather-maps.json';
const cacheDuration = 5 * 60 * 1000;

export function createRainviewerClient(fetchImpl = fetch, now = () => Date.now()) {
  let cached;
  let cachedAt;
  let pending;

  return async function fetchRadarTimeline() {
    const archiveOnly = isWeatherArchiveOnly();
    if (!archiveOnly && cached && now() - cachedAt < cacheDuration && cached.frames.at(-1).time * 1000 >= now() - 30 * 60 * 1000) return cached;
    if (!archiveOnly && pending) return pending;
    const request = (async () => {
      const response = await fetchImpl(url, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(20000)
      });
      if (!response.ok) throw new Error(`RainViewer svarede med HTTP ${response.status}`);
      const data = await response.json();
      if (data.host !== 'https://tilecache.rainviewer.com' || !Array.isArray(data.radar?.past)) {
        throw new Error('RainViewer returnerede en ugyldig radartidslinje');
      }
      const frames = data.radar.past.map((frame) => {
        if (!Number.isInteger(frame.time) || typeof frame.path !== 'string' || !/^\/v2\/radar\/[a-zA-Z0-9]+$/.test(frame.path)) {
          throw new Error('RainViewer returnerede et ugyldigt radartidspunkt');
        }
        return { time: frame.time, path: frame.path };
      }).sort((a, b) => a.time - b.time);
      if (frames.length < 2 || frames.some((frame, index) => index > 0 && frame.time <= frames[index - 1].time) ||
          frames.at(-1).time * 1000 > now() + 5 * 60 * 1000 ||
          frames.at(-1).time * 1000 < now() - 30 * 60 * 1000) {
        throw new Error('RainViewers radartidslinje mangler eller er for gammel');
      }
      const selected = frames.filter((_, index) => (frames.length - 1 - index) % 2 === 0);
      const result = { host: data.host, frames: selected.length >= 2 ? selected : frames };
      if (!archiveOnly) {
        cached = result;
        cachedAt = now();
      }
      return result;
    })();
    if (archiveOnly) return request;
    pending = request;
    try {
      return await pending;
    } finally {
      pending = undefined;
    }
  };
}

export const fetchRadarTimeline = createRainviewerClient(fetchArchivedWeather);

