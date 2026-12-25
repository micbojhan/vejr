// NOAA GHCNh documentation: https://noaa-ghcnh-pds.s3.amazonaws.com/hourly/doc/ghcnh_DOCUMENTATION.pdf
// NODD terms: https://registry.opendata.aws/noaa-ghcnh/
const STATION = 'EGI0000HEGN';
const DAY = 86_400_000;
const MAX_BYTES = 16 * 1024 * 1024;
const WINDOW = 14 * DAY;
const fields = ['STATION', 'DATE', ...['temperature', 'wind_speed'].flatMap((name) =>
  [name, `${name}_Measurement_Code`, `${name}_Quality_Code`, `${name}_Report_Type`,
    `${name}_Source_Code`, `${name}_Source_Station_ID`])];

export function parseHurghadaObservations(text, { now = Date.now(), year } = {}) {
  const lines = text.split(/\r?\n/);
  const header = lines.shift()?.split('|') ?? [];
  if (new Set(header).size !== header.length || fields.some((field) => !header.includes(field))) {
    throw new Error('NOAA GHCNh har et ukendt dataformat');
  }
  const index = Object.fromEntries(fields.map((field) => [field, header.indexOf(field)]));
  const points = new Map();
  for (const line of lines) {
    if (!line) continue;
    const row = line.split('|');
    if (row.length !== header.length || row[index.STATION] !== STATION) throw new Error('NOAA GHCNh har ugyldige stationsdata');
    const date = row[index.DATE];
    if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/.test(date)) throw new Error('NOAA GHCNh har et ugyldigt tidspunkt');
    const time = Date.parse(`${date}Z`);
    if (!Number.isFinite(time) || new Date(time).toISOString() !== `${date}.000Z` ||
        (year !== undefined && Number(date.slice(0, 4)) !== year)) {
      throw new Error('NOAA GHCNh har et ugyldigt tidspunkt');
    }
    if (time < now - WINDOW || time > now) continue;
    const candidate = points.get(time) ?? { time: new Date(time).toISOString(), temperature: null, windSpeed: null };
    for (const [field, metric] of [['temperature', 'temperature'], ['wind_speed', 'windSpeed']]) {
      const source = row[index[`${field}_Source_Code`]];
      const quality = row[index[`${field}_Quality_Code`]];
      const measurement = row[index[`${field}_Measurement_Code`]];
      const raw = row[index[field]];
      if (!raw || !['223', '413'].includes(source) || row[index[`${field}_Source_Station_ID`]] !== 'ICAO-HEGN' ||
          !['FM15', 'FM16'].includes(row[index[`${field}_Report_Type`]]) ||
          !(quality === '' || (source === '223' && quality === '1')) ||
          !(measurement === '' || (field === 'wind_speed' && measurement === 'C')) ||
          !/^-?\d+(?:\.\d+)?$/.test(raw)) continue;
      const value = Number(raw);
      if (!Number.isFinite(value) || (metric === 'temperature' && (value < -90 || value > 65)) ||
          (metric === 'windSpeed' && (value < 0 || value > 150))) continue;
      if (candidate[metric] !== null && candidate[metric] !== value) {
        candidate[`${metric}Conflict`] = true;
      } else candidate[metric] = value;
    }
    points.set(time, candidate);
  }
  return [...points.values()].map(({ temperatureConflict, windSpeedConflict, ...point }) => ({
    ...point, temperature: temperatureConflict ? null : point.temperature, windSpeed: windSpeedConflict ? null : point.windSpeed
  }))
    .sort((a, b) => a.time.localeCompare(b.time));
}

async function boundedText(response) {
  const length = response.headers.get('content-length');
  if (length && (!/^\d+$/.test(length) || Number(length) > MAX_BYTES)) throw new Error('NOAA GHCNh-filen er for stor');
  if (!response.body) throw new Error('NOAA GHCNh har intet indhold');
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BYTES) throw new Error('NOAA GHCNh-filen er for stor');
      chunks.push(value);
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString('utf8');
}

export async function fetchHurghadaObservations({ fetchImpl = fetch, now = Date.now(), policy } = {}) {
  if (!Number.isFinite(now)) throw new TypeError('Invalid clock');
  const firstYear = new Date(now - WINDOW).getUTCFullYear();
  const lastYear = new Date(now).getUTCFullYear();
  const points = [];
  for (let year = firstYear; year <= lastYear; year++) {
    const url = `https://noaa-ghcnh-pds.s3.amazonaws.com/hourly/access/by-year/${year}/psv/GHCNh_${STATION}_${year}.psv`;
    const response = await fetchImpl(url, {
      headers: { 'User-Agent': 'vejr/1.0 (NOAA GHCNh observations)' },
      signal: AbortSignal.timeout(60_000), redirect: 'error'
    });
    if (response.status !== 200) {
      const error = new Error(`NOAA GHCNh svarede HTTP ${response.status}`);
      if (response.status === 429 || response.status === 503) {
        error.throttled = true;
        const retryAfter = response.headers.get('retry-after');
        if (retryAfter !== null) {
          if (/^\d+$/.test(retryAfter) && Number.isSafeInteger(Number(retryAfter))) {
            policy?.setMinimumDelay(Math.min(Number.MAX_SAFE_INTEGER, Number(retryAfter) * 1000));
          } else if (Number.isFinite(Date.parse(retryAfter))) {
            policy?.setExpiresAt(Date.parse(retryAfter));
          } else {
            policy?.setExpiresAt(Number.MAX_SAFE_INTEGER);
            error.message += '; ugyldig Retry-After kræver manuel undersøgelse';
          }
        }
      }
      throw error;
    }
    points.push(...parseHurghadaObservations(await boundedText(response), { now, year }));
  }
  if (!points.some((point) => point.temperature !== null || point.windSpeed !== null)) {
    throw new Error('NOAA GHCNh indeholder ingen gyldige HEGN-observationer i de seneste 14 dage');
  }
  return { retrievedAt: new Date(now).toISOString(), points };
}
