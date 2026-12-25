import { json } from '@sveltejs/kit';
import { getCity } from '../../../lib/cities.js';
import {
  fetchChmiForecast, fetchDwdAiconForecast, fetchDwdD2Forecast, fetchDwdD2RucForecast,
  fetchDwdEuropeForecast, fetchDwdGlobalForecast, fetchEcmwfForecast, fetchEcmwfOpenDataForecast,
  fetchKnmiForecast, fetchMeteoFranceEuropeForecast, fetchMeteoFranceForecast,
  fetchMeteoFranceWorldForecast, fetchUkmoForecast
} from '../../../lib/server/european-forecasts.js';
import { historyWarning, recordHistory } from '../../../lib/server/history-recording.js';

const availableSources = [
  { key: 'knmi', id: 'knmi', label: 'KNMI HARMONIE', fetch: fetchKnmiForecast, coverage: 'knmi' },
  { key: 'ukmo', id: 'ukmo', label: 'Met Office', fetch: fetchUkmoForecast, coverage: 'ukmo' },
  { key: 'ecmwf', id: 'ecmwf', label: 'ECMWF IFS HRES', fetch: fetchEcmwfForecast },
  { key: 'ecmwfOpenData', id: 'ecmwf-open-data', label: 'ECMWF IFS Open Data', fetch: fetchEcmwfOpenDataForecast },
  { key: 'dwdGlobal', id: 'dwd-global', label: 'DWD ICON Global', fetch: fetchDwdGlobalForecast },
  { key: 'dwdAicon', id: 'dwd-aicon', label: 'DWD AICON Global', fetch: fetchDwdAiconForecast },
  { key: 'dwdEurope', id: 'dwd-eu', label: 'DWD ICON Europe', fetch: fetchDwdEuropeForecast, coverage: 'dwdRegional' },
  { key: 'dwdD2', id: 'dwd-d2', label: 'DWD ICON-D2', fetch: fetchDwdD2Forecast, coverage: 'dwdRegional' },
  { key: 'dwdD2Ruc', id: 'dwd-d2-ruc', label: 'DWD ICON-D2 RUC', fetch: fetchDwdD2RucForecast, coverage: 'dwdRegional' },
  { key: 'meteofrance', id: 'meteofrance', label: 'Météo-France Seamless', fetch: fetchMeteoFranceForecast },
  { key: 'meteofranceEurope', id: 'meteofrance-europe', label: 'Météo-France ARPEGE Europe', fetch: fetchMeteoFranceEuropeForecast, coverage: 'meteoFranceEurope' },
  { key: 'meteofranceWorld', id: 'meteofrance-world', label: 'Météo-France ARPEGE World', fetch: fetchMeteoFranceWorldForecast },
  { key: 'chmi', id: 'chmi', label: 'CHMI ALADIN', fetch: fetchChmiForecast, coverage: 'chmi' }
];

export async function GET({ url }) {
  const city = getCity(url.searchParams);
  if (!city) return json({ error: 'Ukendt by.' }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
  const requested = url.searchParams.getAll('source');
  if (requested.length > 1 || (requested.length && !availableSources.some((source) => source.id === requested[0]))) {
    return json({ error: 'Ukendt model.' }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
  }
  const sources = requested.length
    ? availableSources.filter((source) => source.id === requested[0]) : availableSources;

  const results = new Map();
  for (let index = 0; index < sources.length; index += 4) {
    await Promise.all(sources.slice(index, index + 4).map(async (source) => {
      if (source.coverage && city.coverage?.[source.coverage] === false) {
        results.set(source.key, { status: 'unsupported' });
        return;
      }
      try {
        results.set(source.key, { status: 'fulfilled', value: await source.fetch(city) });
      } catch (reason) {
        console.error(`Kunne ikke hente ${source.label}-prognosen:`, reason);
        results.set(source.key, { status: 'rejected' });
      }
    }));
  }

  const forecasts = sources.flatMap((source) => {
    const result = results.get(source.key);
    return result.status === 'fulfilled' ? [{
      source: source.id, points: result.value.points, sourceRetrievedAt: result.value.retrievedAt
    }] : [];
  });
  const failures = await recordHistory({ city: city.id, forecasts });
  const response = Object.fromEntries(sources.map((source) => {
    const result = results.get(source.key);
    if (result.status === 'fulfilled') return [source.key, { data: result.value }];
    if (result.status === 'unsupported') return [source.key, { unavailable: `${source.label} dækker ikke denne by.` }];
    return [source.key, { error: `${source.label}-prognosen fra Open-Meteo er ikke tilgængelig.` }];
  }));
  return json({ ...response, ...historyWarning(failures) }, { headers: { 'Cache-Control': 'no-store' } });
}
