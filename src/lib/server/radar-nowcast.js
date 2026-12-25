import { dmiRadarFrameStore } from './dmi-radar-frames.js';

const windowLength = 90 * 60 * 1000;
const maxForecastAge = 30 * 60 * 1000;

function validFrame(frame, now) {
  if (!frame || !Number.isSafeInteger(frame.time) || frame.time < 0 ||
      typeof frame.capturedAt !== 'string' || !Number.isFinite(Date.parse(frame.capturedAt)) ||
      Date.parse(frame.capturedAt) > now) return false;
  if (frame.kind === 'observation') {
    return frame.url === `/api/dmi-radar-frames/${frame.time}`;
  }
  if (frame.kind === 'forecast') {
    return Number.isSafeInteger(frame.referenceTime) && frame.referenceTime >= 0 &&
      frame.url === `/api/dmi-radar-frames/forecast-${frame.referenceTime}-${frame.time}`;
  }
  return false;
}

export function selectRadarNowcastFrames(frames, now) {
  if (!Array.isArray(frames) || !Number.isFinite(now)) throw new TypeError('Invalid radar timeline');
  return frames.filter((frame) => {
    if (!validFrame(frame, now)) return false;
    if (frame.kind === 'observation') {
      return frame.time <= now && frame.time >= now - windowLength;
    }
    return frame.time > now && frame.time <= now + windowLength &&
      frame.referenceTime <= now && frame.referenceTime >= now - maxForecastAge;
  }).sort((a, b) => a.time - b.time);
}

export function createRadarNowcastClient({
  store = dmiRadarFrameStore,
  now = Date.now
} = {}) {
  return async function fetchRadarNowcast(cityId) {
    if (cityId !== 'aarhus') throw new RangeError('Radarfremskrivningen er kun tilgængelig for Aarhus.');
    const currentTime = now();
    if (!Number.isFinite(currentTime)) throw new RangeError('Invalid clock');
    const frames = await store.listRecent();
    return {
      cityId,
      generatedAt: new Date(currentTime).toISOString(),
      windowStart: currentTime,
      windowEnd: currentTime + windowLength,
      coverage: 'unknown',
      frames: selectRadarNowcastFrames(frames, currentTime)
    };
  };
}

export const fetchRadarNowcast = createRadarNowcastClient();
