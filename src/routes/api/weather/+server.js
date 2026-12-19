import { json } from '@sveltejs/kit';
import { fetchDmiObservations, fetchWeather } from '../../../lib/server/weather.js';
import { fetchMetJson } from '../../../lib/server/met.js';
import { historyWarning, recordHistory } from '../../../lib/server/history-recording.js';
import { getCity } from '../../../lib/cities.js';
import { stations } from '../../../lib/stations.js';

export async function GET({ url } = { url: new URL('http://localhost/') }) {
  const city = getCity(url.searchParams);
  if (!city) return json({ error: 'Ukendt by.' }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
  const stationValues = url.searchParams.getAll('station');
  const hasDmiCoverage = city.coverage?.dmi !== false;
  const stationId = hasDmiCoverage ? (stationValues.length ? stationValues[0] : '06072') : null;
  if (stationValues.length > 1 || (hasDmiCoverage && !Object.hasOwn(stations, stationId)) ||
      (!hasDmiCoverage && stationValues.length > 0)) {
    return json({ error: 'Ukendt station.' }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
  }
  try {
    const weather = await fetchWeather(fetch, fetchMetJson, fetchDmiObservations, city, stationId);
    const failures = await recordHistory({
      city: city.id,
      forecasts: [{ source: 'met', points: weather.forecastExtended, sourceIssuedAt: weather.forecastUpdatedAt }]
    });
    return json({ ...weather, ...historyWarning(failures) }, {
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
