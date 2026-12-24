import { XMLValidator } from 'fast-xml-parser';
import path from 'node:path';
import { createDmiSiteCache } from './dmi-site-cache.js';
import { isWeatherArchiveOnly } from './raw-weather-fetch.js';
import { rawWeatherHistory } from './raw-weather-history.js';

const url = 'https://www.dmi.dk/ZoombareKort/map?SERVICE=WMS&VERSION=1.1.1&REQUEST=GetCapabilities';
const minimumInterval = 15 * 60_000;

export function createDmiCapabilitiesClient({
  fetchImpl = (...args) => fetch(...args),
  cache = createDmiSiteCache({ directory: path.resolve('.env.weather-collector-cache') }),
  archive = rawWeatherHistory,
  now = Date.now,
  archiveOnly = isWeatherArchiveOnly
} = {}) {
  return async function getCapabilities() {
    if (archiveOnly()) {
      const snapshot = await archive.latest({ source: 'dmi-map', resource: 'wms-capabilities', city: null });
      if (!snapshot) throw new Error('DMI capabilities archive is unavailable');
      const data = { xml: JSON.parse(snapshot.payloadJson).xml, fetchedAt: snapshot.fetchedAt };
      if (typeof data.xml !== 'string' || typeof data.fetchedAt !== 'string' ||
          !Number.isFinite(Date.parse(data.fetchedAt))) throw new Error('DMI capabilities archive is invalid');
      return data;
    }
    const result = await cache('collector-dmi-map-capabilities', async (policy) => {
      policy.setMinimumDelay(minimumInterval);
      policy.setRequestUrl?.(url);
      const response = await fetchImpl(new URL(url), {
        headers: { Accept: 'application/xml, text/xml' },
        signal: AbortSignal.timeout(20_000)
      });
      if (!response.ok) throw new Error(`DMI svarede med HTTP ${response.status}`);
      const xml = await response.text();
      const fetchedAt = new Date(now()).toISOString();
      if (XMLValidator.validate(xml) !== true || !/<(?:WMT_MS_Capabilities|WMS_Capabilities)(?:\s|>)/.test(xml)) {
        throw new Error('DMI returned invalid WMS capabilities XML');
      }
      await archive.save({
        source: 'dmi-map', resource: 'wms-capabilities', fetchedAt, requestUrl: url, payload: { xml }
      });
      return { xml, fetchedAt };
    });
    if (result.error) throw new Error(result.error);
    let data = result.data;
    if (data?.saved === true) {
      const snapshot = await archive.latest({ source: 'dmi-map', resource: 'wms-capabilities', city: null });
      if (!snapshot) throw new Error('DMI capabilities archive is unavailable');
      data = { xml: JSON.parse(snapshot.payloadJson).xml, fetchedAt: snapshot.fetchedAt };
    }
    if (typeof data?.xml !== 'string' || typeof data.fetchedAt !== 'string' ||
        !Number.isFinite(Date.parse(data.fetchedAt))) {
      throw new Error('DMI capabilities cache is invalid');
    }
    return data;
  };
}

export const getDmiCapabilities = createDmiCapabilitiesClient();
