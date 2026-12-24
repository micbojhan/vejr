import { cities } from '../cities.js';
import { createDmiCapabilitiesClient, getDmiCapabilities } from './dmi-capabilities.js';
import { capturedDmiMapIds } from './dmi-captured-map-ids.js';
import { rawWeatherHistory } from './raw-weather-history.js';

const origin = 'https://www.dmi.dk';
const primaryDmiMapIds = `
2624652 2611755 2611738 2610319 2611497 2612689 2613102 2613939 2614776 2614553 2615006 2615876
2616038 2615961 2616599 2617030 2618528 2620147 2619154 2620425 2619771 2622447 2621230 2621471
2624144 2624692 2624886 2807344 2809134 2820456 2844588 2866135 2891122 2911298 2915616 2944388
2939658 2950620 7284171 2754817 2755251 3137115 3133681 3157090 3149318 3083829 3095049 3100139
2662149 2663536 2666670 2694762 2702261 2699310 2701713 2677234 2702979 2726576 2708365 2711537
2719485 2709600 2618425 263376 2610613 2611311 2610307 2611221 2611486 2610196 2611100 2611089
2610259 2612204 2612529 2613672 2613887 2613896 2614030 2613731 2614343 2614387 2614789 2614565
2615351 2615209 2615749 2615886 2616114 2615964 2616170 2616248 2616954 2616412 2616483 2616465
2617076 2617463 2617467 2618876 2619860 2620583 2619340 2619426 2620167 2619068 2619221 2618814
2619251 2620046 2620871 2620952 2620960 2621382 2620956 2620819 2621193 2620835 2621164 2621951
2622310 2622793 2621448 2621710 2624435 2624360 2623736 2624788 2623554 2624602 2624019 2623516
2623857 2619335 2614120 2613978 2610959 2610726 2612672 2613715 2616838 2616279 2617812 2618787
2620267 2622139 2611219`.trim().split(/\s+/);
export const dmiMapIds = [...new Set([...primaryDmiMapIds, ...capturedDmiMapIds])];

const existingIds = new Set(Object.values(cities).map((city) => city.yrId));
export const newDmiMapIds = dmiMapIds.filter((id) => !existingIds.has(id));

export const dmiMapAreas = [
  '7/52.9/59.0/3.9/16.6',
  '9/55.5/57.0/8.5/11.5',
  '9/55.5/57.1/8.2/11.2',
  '6/43.8/57.2/-10.6/31.6',
  '6/38.8/52.8/-7.3/29.7',
  '6/46.6/59.8/-13.4/32.3',
  '8/53.8/57.3/4.2/14.5',
  '9/55.0/56.8/6.9/12.0',
  '9/55.2/56.9/7.0/12.1',
  '9/55.2/56.9/7.3/12.4',
  '7/52.2/59.0/-0.7/21.2',
  '7/52.2/59.0/-0.5/21.5'
];

export function createDmiMapClient({
  fetchImpl = (...args) => fetch(...args), archive = rawWeatherHistory, now = Date.now,
  getCapabilities = createDmiCapabilitiesClient({ fetchImpl, archive, now })
} = {}) {
  async function collect(resource, url) {
    const response = await fetchImpl(url, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(20_000)
    });
    if (!response.ok) throw new Error(`DMI upstream HTTP ${response.status}`);
    const text = await response.text();
    const fetchedAt = new Date(now()).toISOString();
    let payload;
    try { payload = JSON.parse(text); } catch { throw new Error('DMI returned invalid JSON'); }
    await archive.save({ source: 'dmi-map', resource, fetchedAt, requestUrl: url, payload });
  }
  return {
    forecast(id) {
      if (!newDmiMapIds.includes(id)) throw new Error('Unknown DMI map forecast');
      return collect(`forecast-${id}`, `${origin}/NinJo2DmiDk/ninjo2dmidk?cmd=llj&id=${id}&tz=Europe/Copenhagen`);
    },
    area(area) {
      if (!dmiMapAreas.includes(area)) throw new Error('Unknown DMI map area');
      return collect(`area-${area.replaceAll('/', '-').replaceAll('.', '_')}`,
        `${origin}/dmidk_byvejrWS/rest/location/area/${area}`);
    },
    capabilities() {
      return getCapabilities();
    }
  };
}

export const dmiMapClient = createDmiMapClient({ getCapabilities: getDmiCapabilities });
