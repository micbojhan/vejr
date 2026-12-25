import { json } from '@sveltejs/kit';
import { getCity } from '../../../lib/cities.js';
import { fetchCmaForecast, fetchGemForecast, fetchGfsForecast, fetchJmaForecast } from '../../../lib/server/european-forecasts.js';
import { historyWarning, recordHistory } from '../../../lib/server/history-recording.js';

export async function GET({ url }) {
  const city = getCity(url.searchParams);
  if (!city) return json({ error: 'Ukendt by.' }, { status: 400, headers: { 'Cache-Control': 'no-store' } });

  const [gfs, gem, jma, cma] = await Promise.allSettled([
    fetchGfsForecast(city), fetchGemForecast(city), fetchJmaForecast(city), fetchCmaForecast(city)
  ]);
  if (gfs.status === 'rejected') console.error('Kunne ikke hente GFS-prognosen:', gfs.reason);
  if (gem.status === 'rejected') console.error('Kunne ikke hente GEM-prognosen:', gem.reason);
  if (jma.status === 'rejected') console.error('Kunne ikke hente JMA-prognosen:', jma.reason);
  if (cma.status === 'rejected') console.error('Kunne ikke hente CMA-prognosen:', cma.reason);

  const forecasts = [];
  if (gfs.status === 'fulfilled') forecasts.push({
    source: 'gfs', points: gfs.value.points, sourceRetrievedAt: gfs.value.retrievedAt
  });
  if (gem.status === 'fulfilled') forecasts.push({
    source: 'gem', points: gem.value.points, sourceRetrievedAt: gem.value.retrievedAt
  });
  if (jma.status === 'fulfilled') forecasts.push({
    source: 'jma', points: jma.value.points, sourceRetrievedAt: jma.value.retrievedAt
  });
  if (cma.status === 'fulfilled') forecasts.push({
    source: 'cma', points: cma.value.points, sourceRetrievedAt: cma.value.retrievedAt
  });
  const failures = await recordHistory({ city: city.id, forecasts });
  return json({
    gfs: gfs.status === 'fulfilled' ? { data: gfs.value } : { error: 'GFS-prognosen fra Open-Meteo er ikke tilgængelig.' },
    gem: gem.status === 'fulfilled' ? { data: gem.value } : { error: 'GEM-prognosen fra Open-Meteo er ikke tilgængelig.' },
    jma: jma.status === 'fulfilled' ? { data: jma.value } : { error: 'JMA-prognosen fra Open-Meteo er ikke tilgængelig.' },
    cma: cma.status === 'fulfilled' ? { data: cma.value } : { error: 'CMA-prognosen fra Open-Meteo er ikke tilgængelig.' },
    ...historyWarning(failures)
  }, { headers: { 'Cache-Control': 'no-store' } });
}
