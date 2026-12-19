import { json } from '@sveltejs/kit';
import { fetchDmiObservations, fetchWeather } from '../../../lib/server/weather.js';
import { fetchMetJson } from '../../../lib/server/met.js';
import { historyWarning, recordHistory } from '../../../lib/server/history-recording.js';
import { getCity } from '../../../lib/cities.js';

export async function GET({ url } = { url: new URL('http://localhost/') }) {
  const city = getCity(url.searchParams);
  if (!city) return json({ error: 'Ukendt by.' }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
  try {
    const weather = await fetchWeather(fetch, fetchMetJson, fetchDmiObservations, city);
    const hasObservation = Object.values(weather.observations).some((observation) =>
      Number.isFinite(Date.parse(observation?.observed)) && Number.isFinite(observation?.value)
    );
    const failures = await recordHistory({
      city: city.id,
      forecasts: [{ source: 'met', points: weather.forecastExtended, sourceIssuedAt: weather.forecastUpdatedAt }],
      observations: hasObservation
        ? [{ source: 'dmi-odum-06072', observations: weather.observations, sourceRetrievedAt: weather.updatedAt }]
        : []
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
