import { combineForecasts, forecastAverageContribution } from './forecast-comparison.js';

const hour = 60 * 60 * 1000;

function localDateFormatter(timeZone) {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit'
  });
}

function nextDate(date, offset) {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + offset);
  return value.toISOString().slice(0, 10);
}

function mean(values) {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
}

function skyDescription(cloudCover, precipitation) {
  if (Number.isFinite(cloudCover)) {
    if (cloudCover < 20) return { symbol: '☀', label: 'Lavt prognosticeret skydække' };
    if (cloudCover < 50) return { symbol: '🌤', label: 'Noget prognosticeret skydække' };
    if (cloudCover < 80) return { symbol: '⛅', label: 'Blandet prognosticeret skydække' };
    return { symbol: '☁', label: 'Højt prognosticeret skydække' };
  }
  if (Number.isFinite(precipitation) && precipitation > 0) {
    return { symbol: '☂', label: 'Nedbør i tilgængelige timeprognoser' };
  }
  return { symbol: '—', label: 'Ingen skyprognose tilgængelig' };
}

export function buildDailyVisualOverview(sources, now = Date.now(), timeZone = 'Europe/Copenhagen', dayCount = 5) {
  const formatter = localDateFormatter(timeZone);
  const count = Number.isInteger(dayCount) ? Math.max(1, Math.min(dayCount, 10)) : 5;
  const firstDate = formatter.format(now);
  const dates = Array.from({ length: count }, (_, index) => nextDate(firstDate, index));
  const start = Math.floor(now / hour) * hour;
  const rows = combineForecasts(sources ?? [], now, Infinity, start);
  const metPoints = new Map((sources ?? []).find((source) => source.id === 'met')?.points
    .map((point) => [Date.parse(point.time), point]) ?? []);
  const grouped = new Map(dates.map((date) => [date, []]));

  for (const row of rows) {
    const date = formatter.format(Date.parse(row.time));
    if (!grouped.has(date)) continue;
    const contribution = (key) => forecastAverageContribution(sources ?? [], row, key).value;
    grouped.get(date).push({
      temperature: contribution('temperature'),
      precipitation: metPoints.get(Date.parse(row.time))?.precipitation ?? null,
      windSpeed: contribution('windSpeed'),
      cloudCover: contribution('cloudCover'),
      windGust: metPoints.get(Date.parse(row.time))?.windGust ?? null
    });
  }

  return dates.map((date, index) => {
    const points = grouped.get(date);
    const temperatures = points.map((point) => point.temperature).filter(Number.isFinite);
    const precipitation = points.map((point) => point.precipitation)
      .filter((value) => Number.isFinite(value) && value >= 0);
    const windSpeeds = points.map((point) => point.windSpeed)
      .filter((value) => Number.isFinite(value) && value >= 0);
    const windGusts = points.map((point) => point.windGust)
      .filter((value) => Number.isFinite(value) && value >= 0);
    const cloudCovers = points.map((point) => point.cloudCover)
      .filter((value) => Number.isFinite(value) && value >= 0 && value <= 100);
    const precipitationTotal = precipitation.length
      ? precipitation.reduce((sum, value) => sum + value, 0) : null;
    const cloudCover = mean(cloudCovers);

    return {
      date,
      label: index === 0 ? 'I dag' : new Date(`${date}T12:00:00Z`).toLocaleDateString('da-DK', {
        timeZone: 'UTC', weekday: 'short'
      }),
      dateLabel: new Date(`${date}T12:00:00Z`).toLocaleDateString('da-DK', {
        timeZone: 'UTC', day: 'numeric', month: 'short'
      }),
      forecastHours: Math.max(
        temperatures.length, precipitation.length, windSpeeds.length, windGusts.length, cloudCovers.length
      ),
      temperature: temperatures.length ? {
        minimum: Math.min(...temperatures), maximum: Math.max(...temperatures), hours: temperatures.length
      } : null,
      precipitation: precipitationTotal === null ? null : {
        total: precipitationTotal, hours: precipitation.length
      },
      wind: windSpeeds.length ? {
        mean: mean(windSpeeds), hours: windSpeeds.length,
        maximumGust: windGusts.length ? Math.max(...windGusts) : null
      } : null,
      sky: skyDescription(cloudCover, precipitationTotal),
      cloudCover
    };
  });
}
