import { json } from '@sveltejs/kit';
import { fetchDmiObservations, fetchMetForecast, fetchWeather } from '../../../lib/server/weather.js';
import { fetchMetJsonWithMetadata } from '../../../lib/server/met.js';
import { historyWarning, recordHistory } from '../../../lib/server/history-recording.js';
import { getCity } from '../../../lib/cities.js';
import { stations, stationForCity } from '../../../lib/stations.js';

export async function GET({ url } = { url: new URL('http://localhost/') }) {
  const city = getCity(url.searchParams);
  if (!city) return json({ error: 'Ukendt by.' }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
  const stationValues = url.searchParams.getAll('station');
  const parts = url.searchParams.getAll('part');
  if (parts.length > 1 || (parts.length && !['forecast', 'observations'].includes(parts[0]))) {
    return json({ error: 'Ukendt vejrdataområde.' }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
  }
  const hasDmiCoverage = city.coverage?.dmi !== false;
  const stationId = hasDmiCoverage ? (stationValues.length ? stationValues[0] : stationForCity(city.id)?.id) : null;
  if (stationValues.length > 1 || (hasDmiCoverage && !Object.hasOwn(stations, stationId)) ||
      (!hasDmiCoverage && stationValues.length > 0)) {
    return json({ error: 'Ukendt station.' }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
  }
  try {
    let forecastRetrievedAt = null;
    const getMetJson = async (target) => {
      const result = await fetchMetJsonWithMetadata(target);
      forecastRetrievedAt = result.retrievedAt;
      return result.data;
    };
    if (parts[0] === 'observations') {
      if (!hasDmiCoverage) {
        return json({ error: 'DMI-stationsmålinger er ikke tilgængelige for denne by.' }, {
          status: 400, headers: { 'Cache-Control': 'no-store' }
        });
      }
      const observations = await fetchDmiObservations(stationId);
      return json(observations, { headers: { 'Cache-Control': 'no-store' } });
    }
    const weather = parts[0] === 'forecast'
      ? await fetchMetForecast(getMetJson, city, { includeAll: true })
      : await fetchWeather(fetch, getMetJson, fetchDmiObservations, city, stationId);
    const failures = await recordHistory({
      city: city.id,
      forecasts: [{
        source: 'met', points: weather.forecastAll,
        sourceRetrievedAt: forecastRetrievedAt, sourceIssuedAt: weather.forecastUpdatedAt
      }]
    });
    return json({ ...weather, forecastRetrievedAt: weather.forecastError ? null : forecastRetrievedAt, ...historyWarning(failures) }, {
      headers: { 'Cache-Control': 'no-store' }
    });
  } catch (error) {
    console.error('Kunne ikke hente vejrdata:', error);
    return json({ error: 'Kunne ikke hente vejrdata fra DMI eller MET Norway.' }, {
      status: 502,
      headers: { 'Cache-Control': 'no-store' }
    });
  }
}
