import { json } from '@sveltejs/kit';
import { getCity } from '../../../lib/cities.js';
import { fetchEcmwfForecast, fetchKnmiForecast, fetchUkmoForecast } from '../../../lib/server/european-forecasts.js';
import { historyWarning, recordHistory } from '../../../lib/server/history-recording.js';

export async function GET({ url }) {
  const city = getCity(url.searchParams);
  if (!city) return json({ error: 'Ukendt by.' }, { status: 400, headers: { 'Cache-Control': 'no-store' } });

  const [knmi, ukmo, ecmwf] = await Promise.all([
    city.coverage?.knmi === false
      ? Promise.resolve({ status: 'unsupported' })
      : fetchKnmiForecast(city).then((value) => ({ status: 'fulfilled', value }), (reason) => ({ status: 'rejected', reason })),
    city.coverage?.ukmo === false
      ? Promise.resolve({ status: 'unsupported' })
      : fetchUkmoForecast(city).then((value) => ({ status: 'fulfilled', value }), (reason) => ({ status: 'rejected', reason })),
    fetchEcmwfForecast(city).then((value) => ({ status: 'fulfilled', value }), (reason) => ({ status: 'rejected', reason }))
  ]);
  if (knmi.status === 'rejected') console.error('Kunne ikke hente KNMI-prognosen:', knmi.reason);
  if (ukmo.status === 'rejected') console.error('Kunne ikke hente Met Office-prognosen:', ukmo.reason);
  if (ecmwf.status === 'rejected') console.error('Kunne ikke hente ECMWF-prognosen:', ecmwf.reason);

  const forecasts = [];
  if (knmi.status === 'fulfilled') forecasts.push({
    source: 'knmi', points: knmi.value.points, sourceRetrievedAt: knmi.value.retrievedAt
  });
  if (ukmo.status === 'fulfilled') forecasts.push({
    source: 'ukmo', points: ukmo.value.points, sourceRetrievedAt: ukmo.value.retrievedAt
  });
  if (ecmwf.status === 'fulfilled') forecasts.push({
    source: 'ecmwf', points: ecmwf.value.points, sourceRetrievedAt: ecmwf.value.retrievedAt
  });
  const failures = await recordHistory({ city: city.id, forecasts });
  return json({
    knmi: knmi.status === 'fulfilled' ? { data: knmi.value } : knmi.status === 'unsupported'
      ? { unavailable: 'KNMI-modellen dækker ikke denne by.' } : { error: 'KNMI-prognosen fra Open-Meteo er ikke tilgængelig.' },
    ukmo: ukmo.status === 'fulfilled' ? { data: ukmo.value } : ukmo.status === 'unsupported'
      ? { unavailable: 'Met Office-modellen dækker ikke denne by.' } : { error: 'Met Office-prognosen fra Open-Meteo er ikke tilgængelig.' },
    ecmwf: ecmwf.status === 'fulfilled' ? { data: ecmwf.value }
      : { error: 'ECMWF-prognosen fra Open-Meteo er ikke tilgængelig.' },
    ...historyWarning(failures)
  }, { headers: { 'Cache-Control': 'no-store' } });
}
