export const forecastMetrics = [
  { key: 'temperature', label: 'Temperatur', unit: '°C' },
  { key: 'apparentTemperature', label: 'Føles som', unit: '°C' },
  { key: 'precipitation', label: 'Nedbør næste time', unit: 'mm' },
  { key: 'windSpeed', label: 'Vindhastighed', unit: 'm/s' },
  { key: 'cloudCover', label: 'Skydække', unit: '%' },
  { key: 'humidity', label: 'Luftfugtighed', unit: '%' },
  { key: 'pressure', label: 'Lufttryk ved havniveau', unit: 'hPa' }
];

export const forecastSourceStyles = {
  yr: { label: 'Yr', color: '#f285a7' },
  met: { label: 'MET Norway', color: '#68c6ff' },
  'met-model': { label: 'MET Nordic', color: '#6edcb5' },
  icon: { label: 'DWD ICON', color: '#ffb861' },
  dmi: { label: 'DMI', color: '#b294ff' },
  'dmi-model': { label: 'DMI HARMONIE', color: '#e68cff' },
  knmi: { label: 'KNMI HARMONIE', color: '#f0d264' },
  ukmo: { label: 'Met Office', color: '#ff806e' },
  ecmwf: { label: 'ECMWF IFS', color: '#c4f268' },
  meteofrance: { label: 'Météo-France', color: '#51d1cf' },
  chmi: { label: 'CHMI ALADIN', color: '#f5a4ec' },
  gfs: { label: 'NOAA GFS', color: '#8bb9ff' },
  gem: { label: 'Canada GEM', color: '#ffa98f' },
  jma: { label: 'JMA GSM', color: '#d3b9f5' },
  bbc: { label: 'BBC Weather', color: '#ffe2a0' }
};

export function createForecastSources({
  yrForecast, metForecast, metModelForecast, iconForecast,
  dmiForecast, dmiModelForecast, knmiForecast, ukmoForecast, ecmwfForecast, meteoFranceForecast, chmiForecast,
  gfsForecast, gemForecast, jmaForecast, bbcForecast
} = {}) {
  return [
    ...(yrForecast?.length ? [{ id: 'yr', ...forecastSourceStyles.yr, points: yrForecast }] : []),
    ...(metForecast?.length ? [{ id: 'met', ...forecastSourceStyles.met, points: metForecast, duplicateOf: ['yr'] }] : []),
    ...(metModelForecast?.length ? [{ id: 'met-model', ...forecastSourceStyles['met-model'], points: metModelForecast, duplicateOf: ['yr', 'met'] }] : []),
    ...(iconForecast?.length ? [{ id: 'icon', ...forecastSourceStyles.icon, points: iconForecast }] : []),
    ...(dmiForecast?.length ? [{ id: 'dmi', ...forecastSourceStyles.dmi, points: dmiForecast }] : []),
    ...(dmiModelForecast?.length ? [{ id: 'dmi-model', ...forecastSourceStyles['dmi-model'], points: dmiModelForecast, duplicateOf: ['dmi'] }] : []),
    ...(knmiForecast?.length ? [{ id: 'knmi', ...forecastSourceStyles.knmi, points: knmiForecast }] : []),
    ...(ukmoForecast?.length ? [{ id: 'ukmo', ...forecastSourceStyles.ukmo, points: ukmoForecast }] : []),
    ...(ecmwfForecast?.length ? [{ id: 'ecmwf', ...forecastSourceStyles.ecmwf, points: ecmwfForecast }] : []),
    ...(meteoFranceForecast?.length ? [{ id: 'meteofrance', ...forecastSourceStyles.meteofrance, points: meteoFranceForecast }] : []),
    ...(chmiForecast?.length ? [{ id: 'chmi', ...forecastSourceStyles.chmi, points: chmiForecast }] : []),
    ...(gfsForecast?.length ? [{ id: 'gfs', ...forecastSourceStyles.gfs, points: gfsForecast }] : []),
    ...(gemForecast?.length ? [{ id: 'gem', ...forecastSourceStyles.gem, points: gemForecast }] : []),
    ...(jmaForecast?.length ? [{ id: 'jma', ...forecastSourceStyles.jma, points: jmaForecast }] : []),
    ...(bbcForecast?.length ? [{ id: 'bbc', ...forecastSourceStyles.bbc, points: bbcForecast }] : [])
  ];
}

export function combineForecasts(sources, now = Date.now(), end = Math.floor(now / 3_600_000) * 3_600_000 + 24 * 3_600_000, start = Math.floor(now / 3_600_000) * 3_600_000) {
  const sourcePoints = sources.map((source) => ({
    id: source.id,
    duplicateOf: source.duplicateOf ?? [],
    includeInAverage: source.includeInAverage !== false,
    points: new Map(source.points.flatMap((point) => {
      const time = Date.parse(point.time);
      return Number.isFinite(time) && time % (source.includeInAverage === false ? 600_000 : 3_600_000) === 0 && time >= start && time < end
        ? [[time, point]]
        : [];
    }))
  }));
  const times = [...new Set(sourcePoints.flatMap((source) => [...source.points.keys()]))].sort((a, b) => a - b);

  return times.map((time) => {
    const values = Object.fromEntries(sourcePoints.map((source) => {
      const point = source.points.get(time);
      return [source.id, point ? { ...point } : null];
    }));
    const average = {};
    for (const { key } of forecastMetrics) {
      for (const source of sourcePoints) {
        const value = values[source.id]?.[key];
        if (!Number.isFinite(value)) continue;
        if (source.duplicateOf.some((id) => sourcePoints.find((other) => other.id === id)?.points.get(time)?.[key] === value)) {
          values[source.id][key] = null;
        }
      }
      const numbers = sourcePoints
        .filter((source) => source.includeInAverage)
        .map((source) => values[source.id]?.[key])
        .filter((value) => Number.isFinite(value));
      average[key] = numbers.length >= 2 ? numbers.reduce((sum, value) => sum + value, 0) / numbers.length : null;
    }
    return { time: new Date(time).toISOString(), values, average };
  });
}

export function compareHistoricalForecasts(rows, sources, metric, now) {
  const candidates = sources.filter((source) => source.includeInAverage !== false &&
    !(metric === 'precipitation' && ['yr', 'dmi'].includes(source.id)));

  for (const referenceId of ['dmi-observation', 'dmi-municipality']) {
    const reference = sources.find((source) => source.id === referenceId);
    if (!reference) continue;
    const comparable = rows.filter((row) => Date.parse(row.time) + 3_600_000 <= now &&
      Number.isFinite(row.values[referenceId]?.[metric]));
    const hasForecast = (row, source) => {
      const value = row.values[source.id];
      return Number.isFinite(value?.[metric]) && Number.isFinite(Date.parse(value.savedAt)) &&
        Date.parse(value.savedAt) < Date.parse(row.time);
    };
    const eligible = candidates.filter((source) => comparable.filter((row) => hasForecast(row, source)).length >= 3);
    if (eligible.length < 2) continue;
    const common = comparable.filter((row) => eligible.every((source) => hasForecast(row, source)));
    if (common.length < 3) continue;
    const scores = eligible.map((source) => ({
      source,
      error: common.reduce((sum, row) =>
        sum + Math.abs(row.values[source.id][metric] - row.values[referenceId][metric]), 0) / common.length
    }));
    const best = Math.min(...scores.map((score) => score.error));
    return {
      reference,
      count: common.length,
      times: common.map((row) => row.time),
      winners: scores.filter((score) => Math.abs(score.error - best) < 1e-9)
    };
  }
  return null;
}

export function makeAccuracyHighlights(graph, comparison, rows, metric) {
  if (!graph || !comparison) return [];
  const samples = new Set(comparison.times);
  const rowsByTime = new Map(rows.map((row) => [row.time, row]));
  return graph.lines.flatMap((line) => {
    const points = line.points.filter((point) => samples.has(point.time) &&
      comparison.winners.some(({ source }) =>
        (source.id === line.id || source.duplicateOf?.includes(line.id)) &&
        rowsByTime.get(point.time)?.values[source.id]?.[metric] === point.value));
    if (!points.length) return [];
    let previous;
    const path = points.map((point) => {
      const command = previous !== undefined && Date.parse(point.time) - previous === 3_600_000 ? 'L' : 'M';
      previous = Date.parse(point.time);
      return `${command}${point.x.toFixed(2)},${point.y.toFixed(2)}`;
    }).join(' ');
    return [{ id: line.id, color: line.color, path, points }];
  });
}

export function makeForecastGraph(rows, sources, metric, domain) {
  const series = [
    ...sources.map((source) => ({ id: source.id, label: source.label, color: source.color })),
    { id: 'average', label: 'Gennemsnit', color: '#ffffff' }
  ];
  const values = rows.flatMap((row) => series.map((source) =>
    source.id === 'average' ? row.average[metric] : row.values[source.id]?.[metric]
  )).filter((value) => Number.isFinite(value));
  if (values.length === 0) return null;

  let minimum = ['cloudCover', 'humidity', 'precipitation', 'windSpeed'].includes(metric) ? 0 : Math.min(...values);
  let maximum = ['cloudCover', 'humidity'].includes(metric) ? 100 : Math.max(...values);
  if (minimum === maximum) maximum = minimum + 1;
  if (['temperature', 'apparentTemperature', 'pressure'].includes(metric)) {
    const padding = Math.max((maximum - minimum) * 0.1, 0.5);
    minimum -= padding;
    maximum += padding;
  }

  const ticks = Array.from({ length: 5 }, (_, index) => {
    const value = maximum - (maximum - minimum) * index / 4;
    return { value, y: 15 + index * 35 };
  });
  const firstTime = domain?.start ?? Date.parse(rows[0].time);
  const lastTime = domain?.end ?? Date.parse(rows[rows.length - 1].time);
  const xForTime = (time) => lastTime === firstTime ? 60 : 60 + (Date.parse(time) - firstTime) * 900 / (lastTime - firstTime);
  const firstHour = Math.ceil(firstTime / 3_600_000) * 3_600_000;
  const tickTimes = domain?.hourlyTicks
    ? Array.from({ length: Math.max(0, Math.ceil((lastTime - firstHour) / 3_600_000)) },
      (_, index) => new Date(firstHour + index * 3_600_000).toISOString())
    : rows.filter((row, index) => index % 4 === 0 || index === rows.length - 1).map((row) => row.time);
  const timeTicks = tickTimes.map((time) => ({ time, x: xForTime(time) }));
  const lines = series.map((source) => {
    let path = '';
    let drawing = false;
    let previousTime;
    const points = [];
    rows.forEach((row) => {
      const value = source.id === 'average' ? row.average[metric] : row.values[source.id]?.[metric];
      if (!Number.isFinite(value)) {
        const hasPoint = source.id === 'average'
          ? sources.some((item) => item.includeInAverage !== false && row.values[item.id])
          : row.values[source.id];
        if (hasPoint) drawing = false;
        return;
      }
      const time = Date.parse(row.time);
      if (previousTime !== undefined && time - previousTime > (domain?.maxGap ?? 3_600_000)) drawing = false;
      const x = xForTime(row.time);
      const y = 15 + (maximum - value) * 140 / (maximum - minimum);
      path += `${drawing ? ' L' : ' M'}${x.toFixed(2)},${y.toFixed(2)}`;
      drawing = true;
      previousTime = time;
      points.push({ x, y, value, time: row.time, savedAt: row.values[source.id]?.savedAt,
        retrievedAt: row.values[source.id]?.metadata?.[metric]?.fetchedAt ?? row.values[source.id]?.retrievedAt,
        detail: row.values[source.id]?.details?.[metric] });
    });
    return { ...source, path: path.trim(), points };
  });

  return { ticks, timeTicks, lines };
}
