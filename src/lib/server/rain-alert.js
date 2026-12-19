import { XMLParser } from 'fast-xml-parser';
import { PNG } from 'pngjs';
import proj4 from 'proj4';

const serviceUrl = 'https://www.dmi.dk/ZoombareKort/map';
const interval = 5 * 60 * 1000;
const maxAge = 30 * 60 * 1000;
const [x, y] = proj4('EPSG:4326', '+proj=laea +lat_0=90 +lon_0=10 +datum=WGS84 +units=m +no_defs', [10.2108, 56.1572]);
const bbox = [x - 10000, y - 10000, x + 10000, y + 10000].map(Math.round).join(',');
const rainColors = [
  [92, 0, 51], [128, 0, 0], [204, 31, 31], [230, 57, 57], [255, 82, 82],
  [255, 124, 124], [255, 181, 181], [255, 142, 82], [255, 178, 0],
  [255, 217, 0], [0, 143, 233], [61, 171, 238], [109, 191, 242],
  [22, 225, 204], [22, 225, 206], [125, 238, 226], [158, 242, 233], [61, 134, 255]
];

export function containsRain(image) {
  const png = PNG.sync.read(image);
  if (png.width !== 512 || png.height !== 512) throw new Error('DMI returnerede et radarbillede med uventet størrelse');
  let visiblePixels = 0;
  let rain = false;
  for (let i = 0; i < png.data.length; i += 4) {
    if (png.data[i + 3] < 128) continue;
    visiblePixels++;
    if (!rain && rainColors.some(([r, g, b]) =>
      Math.abs(png.data[i] - r) <= 4 && Math.abs(png.data[i + 1] - g) <= 4 && Math.abs(png.data[i + 2] - b) <= 4
    )) rain = true;
  }
  if (visiblePixels < png.width * png.height * 0.9) throw new Error('DMI’s radarkort har manglende billeddækning');
  return rain;
}

function forecastTimes(xml, now) {
  const parsed = new XMLParser({ ignoreAttributes: false }).parse(xml);
  const layers = parsed.WMT_MS_Capabilities?.Capability?.Layer?.Layer;
  const layer = (Array.isArray(layers) ? layers : [layers]).find((item) => item?.Name === 'nowcast_radar');
  const extents = layer?.Extent;
  if (!Array.isArray(extents)) throw new Error('DMI mangler tidspunkter for radarfremskrivningen');
  const timeExtent = extents.find((item) => item['@_name'] === 'time');
  const reference = extents.find((item) => item['@_name'] === 'reference_time')?.['@_default'];
  const referenceTime = Date.parse(reference);
  if (!Number.isFinite(referenceTime) || referenceTime > now + interval || now - referenceTime > maxAge) {
    throw new Error('DMI’s radarfremskrivning er for gammel eller mangler et gyldigt opdateringstidspunkt');
  }
  if (typeof timeExtent?.['#text'] !== 'string') throw new Error('DMI mangler tidspunkter for radarfremskrivningen');
  const times = timeExtent['#text'].split(',').map((time) => ({ time, value: Date.parse(time) }));
  if (times.some((item) => !Number.isFinite(item.value))) throw new Error('DMI returnerede ugyldige radartidspunkter');
  const future = times.filter((item) => item.value >= now && item.value <= now + 90 * 60 * 1000)
    .sort((a, b) => a.value - b.value);
  if (!future.length || future[0].value - now > interval || future.at(-1).value - now < 30 * 60 * 1000 ||
      future.some((item, index) => index > 0 && item.value - future[index - 1].value !== interval)) {
    throw new Error('DMI’s radarfremskrivning er ufuldstændig');
  }
  return { reference, times: future };
}

export function createRainAlertClient(fetchImpl = fetch, now = () => Date.now()) {
  let cached;
  let cachedAt;
  let pending;

  return async function fetchRainAlert() {
    if (cached && now() - cachedAt < (cached.incomplete ? 60_000 : interval) &&
        now() - Date.parse(cached.referenceTime) <= maxAge &&
        Date.parse(cached.checkedUntil) >= now()) return cached;
    if (pending) return pending;
    pending = (async () => {
      const capabilities = new URL(serviceUrl);
      capabilities.search = new URLSearchParams({ SERVICE: 'WMS', VERSION: '1.1.1', REQUEST: 'GetCapabilities' });
      const response = await fetchImpl(capabilities, { signal: AbortSignal.timeout(20000) });
      if (!response.ok) throw new Error(`DMI svarede med HTTP ${response.status}`);
      const { reference, times } = forecastTimes(await response.text(), now());
      let firstRain = null;
      let checkedUntil = null;
      let incomplete = false;
      for (let i = 0; i < times.length; i += 3) {
        const batch = times.slice(i, i + 3);
        const results = await Promise.allSettled(batch.map(async ({ time }) => {
          const url = new URL(serviceUrl);
          url.search = new URLSearchParams({
            REQUEST: 'GetMap', SERVICE: 'WMS', VERSION: '1.1.1', FORMAT: 'image/png',
            STYLES: '', TRANSPARENT: 'true', TIME: time, REFERENCE_TIME: reference,
            LAYERS: 'nowcast_radar', WIDTH: '512', HEIGHT: '512', SRS: 'EPSG:3575', BBOX: bbox
          });
          const image = await fetchImpl(url, { signal: AbortSignal.timeout(10000) });
          if (!image.ok || !image.headers.get('content-type')?.toLowerCase().startsWith('image/png')) {
            throw new Error(`DMI returnerede ikke et gyldigt radar-kort (HTTP ${image.status})`);
          }
          return containsRain(Buffer.from(await image.arrayBuffer()));
        }));
        for (let j = 0; j < results.length; j++) {
          if (results[j].status === 'rejected') {
            if (!checkedUntil) throw results[j].reason;
            console.error('DMI’s radarfremskrivning kunne kun delvist undersøges:', results[j].reason);
            incomplete = true;
            break;
          }
          checkedUntil = batch[j].time;
          if (results[j].value) {
            firstRain = batch[j].time;
            break;
          }
        }
        if (firstRain || incomplete) break;
      }
      if (now() - Date.parse(reference) > maxAge) throw new Error('DMI’s radarfremskrivning blev for gammel');
      cached = { referenceTime: reference, checkedUntil, firstRain, incomplete };
      cachedAt = now();
      return cached;
    })();
    try {
      return await pending;
    } finally {
      pending = undefined;
    }
  };
}

export const fetchRainAlert = createRainAlertClient((...args) => fetch(...args));
