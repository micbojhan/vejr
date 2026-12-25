import proj4 from 'proj4';

export const DMI_ANIMATION_INTERVAL_MS = 400;

const projection = '+proj=laea +lat_0=90 +lon_0=10 +datum=WGS84 +units=m +no_defs';
const bounds = { minX: -300000, minY: -4050000, maxX: 400000, maxY: -3350000 };

export function satellitePosition(city) {
  const [x, y] = proj4('EPSG:4326', projection, [city.lon, city.lat]);
  return {
    x: (x - bounds.minX) / (bounds.maxX - bounds.minX) * 100,
    y: (bounds.maxY - y) / (bounds.maxY - bounds.minY) * 100
  };
}

export function validSatelliteFrames(layer, frames) {
  return Array.isArray(frames) && frames.every((frame, index) =>
    Number.isSafeInteger(frame?.time) && frame.time >= 0 &&
    Number.isFinite(new Date(frame.time).getTime()) &&
    (index === 0 || frame.time > frames[index - 1].time) &&
    frame.url === `/api/dmi-satellite-frames/${layer}/${frame.time}`
  );
}

function loadImage(url, signal) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    const cleanup = () => {
      image.onload = null;
      image.onerror = null;
      signal.removeEventListener('abort', abort);
    };
    const abort = () => {
      cleanup();
      image.src = '';
      reject(new DOMException('Indlæsning afbrudt', 'AbortError'));
    };
    if (signal.aborted) {
      abort();
      return;
    }
    image.onload = async () => {
      try {
        if (typeof image.decode === 'function') await image.decode();
        if (signal.aborted) return;
        cleanup();
        resolve(image);
      } catch (error) {
        cleanup();
        reject(error);
      }
    };
    image.onerror = () => { cleanup(); reject(new Error('Satellitbilledet kunne ikke hentes')); };
    signal.addEventListener('abort', abort, { once: true });
    image.src = url;
  });
}

export async function preloadSatelliteFrames(frames, { signal, onProgress = () => {}, onFrame = () => {}, load = loadImage, previousImages = new Map() }) {
  const results = new Array(frames.length);
  let next = frames.length - 1;
  let completed = 0;
  async function worker() {
    while (next >= 0 && !signal.aborted) {
      const index = next--;
      try {
        const image = previousImages.get(frames[index].url) ?? await load(frames[index].url, signal);
        results[index] = { frame: frames[index], image };
      } catch (error) {
        if (signal.aborted) throw error;
        results[index] = { frame: frames[index], error };
      }
      if (signal.aborted) throw new DOMException('Indlæsning afbrudt', 'AbortError');
      if (results[index].image) onFrame(results[index]);
      onProgress(++completed, frames.length);
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, frames.length) }, worker));
  if (signal.aborted) throw new DOMException('Indlæsning afbrudt', 'AbortError');
  return {
    loaded: results.filter((result) => result.image),
    failed: results.filter((result) => result.error).length
  };
}
