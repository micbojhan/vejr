import { json } from '@sveltejs/kit';
import { cities, getCity } from '../../../lib/cities.js';
import { getStation } from '../../../lib/stations.js';
import { getActualGraphHistory } from '../../../lib/server/actual-graph-history.js';
import { parseGraphHistoryHours } from '../../../lib/graph-history-range.js';

const headers = { 'Cache-Control': 'no-store' };

// Defaults and station-only city selection match +page.server.js. Explicit
// stations override the city default; municipality always follows selected city.
// Response: { sources: [{ id, label, color, includeInAverage: false, stationId
// or municipalityId, points: [{ time, temperature, precipitation, windSpeed,
// humidity, pressure, metadata: { [metric]: provenance }, details: {
// [metric]: Danish description } }] }], errors: string[] }.
// Metrics are finite numbers or null; missing hours are not created. UTC times
// fall within [now - hours, now], defaulting to 12 hours (or 50, 266 or 746 when requested).
// Station samples must already be aligned to ten-minute timestamps.
// Municipality means use their one-hour interval start, and only ended periods.
// precip_past1h uses observed minus one hour; acc_precip uses from/to. Both
// describe the completed hour beginning at time, like next-hour forecasts.
// Municipality mean_pressure is not asserted to be sea-level pressure.
// Hurghada also has a separately archived NOAA GHCNh HEGN series. Its METAR
// temperature and wind are timestamped station reports, often delayed by days;
// they are not hourly means. ECMWF reanalysis remains a separate source.
export async function GET({ url }) {
  const hours = parseGraphHistoryHours(url.searchParams);
  if (hours === null) return json({ error: 'Ugyldigt tidsinterval.' }, { status: 400, headers });
  const explicit = url.searchParams.has('station');
  const station = explicit ? getStation(url.searchParams) : undefined;
  if (explicit && !station) return json({ error: 'Ukendt station.' }, { status: 400, headers });
  const city = explicit && !url.searchParams.has('city') ? cities[station.cityId] : getCity(url.searchParams);
  if (!city) return json({ error: 'Ukendt by.' }, { status: 400, headers });
  if (explicit && city.coverage?.dmi === false) {
    return json({ error: 'DMI-stationer dækker ikke denne by.' }, { status: 400, headers });
  }
  try {
    return json(await getActualGraphHistory(city.id, station?.id, { hours }), { headers });
  } catch (error) {
    console.error('Kunne ikke hente faktiske målinger:', error);
    return json({ sources: [], errors: ['Kunne ikke hente faktiske målinger.'] }, { status: 500, headers });
  }
}
