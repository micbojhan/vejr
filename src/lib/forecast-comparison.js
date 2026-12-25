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
  yr: { label: 'Yr', color: '#f285a7', averageGroup: 'met-norway' },
  met: { label: 'MET Norway', color: '#68c6ff', averageGroup: 'met-norway' },
  'met-model': { label: 'MET Nordic', color: '#6edcb5', averageGroup: 'met-norway' },
  icon: { label: 'DWD ICON Seamless', color: '#ffb861', averageGroup: 'dwd' },
  'dwd-global': { label: 'DWD ICON Global', color: '#ff9861', averageGroup: 'dwd' },
  'dwd-aicon': { label: 'DWD AICON Global', color: '#ffd166', averageGroup: 'dwd' },
  'dwd-eu': { label: 'DWD ICON Europe', color: '#e58dff', averageGroup: 'dwd' },
  'dwd-d2': { label: 'DWD ICON-D2', color: '#f08080', averageGroup: 'dwd' },
  'dwd-d2-ruc': { label: 'DWD ICON-D2 RUC', color: '#c081d8', averageGroup: 'dwd' },
  dmi: { label: 'DMI', color: '#b294ff', averageGroup: 'uwc-west' },
  'dmi-model': { label: 'DMI HARMONIE', color: '#e68cff', averageGroup: 'uwc-west' },
  knmi: { label: 'KNMI HARMONIE', color: '#f0d264', averageGroup: 'uwc-west' },
  ukmo: { label: 'Met Office', color: '#ff806e', averageGroup: 'met-office' },
  ecmwf: { label: 'ECMWF IFS HRES', color: '#c4f268', averageGroup: 'ecmwf' },
  'ecmwf-open-data': { label: 'ECMWF IFS Open Data', color: '#9bc34d', averageGroup: 'ecmwf' },
  meteofrance: { label: 'Météo-France Seamless', color: '#51d1cf', averageGroup: 'meteofrance' },
  'meteofrance-europe': { label: 'Météo-France ARPEGE Europe', color: '#42a9b5', averageGroup: 'meteofrance' },
  'meteofrance-world': { label: 'Météo-France ARPEGE World', color: '#83d7c7', averageGroup: 'meteofrance' },
  chmi: { label: 'CHMI ALADIN', color: '#f5a4ec', averageGroup: 'chmi' },
  gfs: { label: 'NOAA GFS', color: '#8bb9ff', averageGroup: 'noaa' },
  'gefs-ensemble': { label: 'NOAA GEFS ensemblegennemsnit', color: '#f5cb5c', averageGroup: 'noaa' },
  gem: { label: 'Canada GEM', color: '#ffa98f', averageGroup: 'canada' },
  jma: { label: 'JMA GSM', color: '#d3b9f5', averageGroup: 'jma' },
  cma: { label: 'CMA GRAPES Global', color: '#efb0da', averageGroup: 'cma' },
  bbc: {
    label: 'BBC Weather',
    color: '#ffe2a0',
    includeInAverage: false,
    includeInHistoricalComparison: true,
    averageExclusionReason: 'BBCs prognosemetadata angiver ikke den underliggende model eller leverandør, så uafhængighed fra andre kilder kan ikke bekræftes.'
  }
};

export function createForecastSources({
  yrForecast, metForecast, metModelForecast, iconForecast,
  dmiForecast, dmiModelForecast, knmiForecast, ukmoForecast, ecmwfForecast, meteoFranceForecast, chmiForecast,
  dwdGlobalForecast, dwdAiconForecast, dwdEuForecast, dwdD2Forecast, dwdD2RucForecast,
  ecmwfOpenDataForecast, meteoFranceEuropeForecast, meteoFranceWorldForecast,
  gfsForecast, gefsEnsembleForecast, gemForecast, jmaForecast, cmaForecast, bbcForecast
} = {}) {
  return [
    ...(yrForecast?.length ? [{ id: 'yr', ...forecastSourceStyles.yr, points: yrForecast }] : []),
    ...(metForecast?.length ? [{ id: 'met', ...forecastSourceStyles.met, points: metForecast, duplicateOf: ['yr'] }] : []),
    ...(metModelForecast?.length ? [{ id: 'met-model', ...forecastSourceStyles['met-model'], points: metModelForecast, duplicateOf: ['yr', 'met'] }] : []),
    ...(iconForecast?.length ? [{ id: 'icon', ...forecastSourceStyles.icon, points: iconForecast }] : []),
    ...(dwdGlobalForecast?.length ? [{ id: 'dwd-global', ...forecastSourceStyles['dwd-global'], points: dwdGlobalForecast }] : []),
    ...(dwdAiconForecast?.length ? [{ id: 'dwd-aicon', ...forecastSourceStyles['dwd-aicon'], points: dwdAiconForecast }] : []),
    ...(dwdEuForecast?.length ? [{ id: 'dwd-eu', ...forecastSourceStyles['dwd-eu'], points: dwdEuForecast }] : []),
    ...(dwdD2Forecast?.length ? [{ id: 'dwd-d2', ...forecastSourceStyles['dwd-d2'], points: dwdD2Forecast }] : []),
    ...(dwdD2RucForecast?.length ? [{ id: 'dwd-d2-ruc', ...forecastSourceStyles['dwd-d2-ruc'], points: dwdD2RucForecast, duplicateOf: ['dwd-d2'] }] : []),
    ...(dmiForecast?.length ? [{ id: 'dmi', ...forecastSourceStyles.dmi, points: dmiForecast }] : []),
    ...(dmiModelForecast?.length ? [{ id: 'dmi-model', ...forecastSourceStyles['dmi-model'], points: dmiModelForecast, duplicateOf: ['dmi'] }] : []),
    ...(knmiForecast?.length ? [{ id: 'knmi', ...forecastSourceStyles.knmi, points: knmiForecast }] : []),
    ...(ukmoForecast?.length ? [{ id: 'ukmo', ...forecastSourceStyles.ukmo, points: ukmoForecast }] : []),
    ...(ecmwfForecast?.length ? [{ id: 'ecmwf', ...forecastSourceStyles.ecmwf, points: ecmwfForecast }] : []),
    ...(ecmwfOpenDataForecast?.length ? [{ id: 'ecmwf-open-data', ...forecastSourceStyles['ecmwf-open-data'], points: ecmwfOpenDataForecast }] : []),
    ...(meteoFranceForecast?.length ? [{ id: 'meteofrance', ...forecastSourceStyles.meteofrance, points: meteoFranceForecast }] : []),
    ...(meteoFranceEuropeForecast?.length ? [{ id: 'meteofrance-europe', ...forecastSourceStyles['meteofrance-europe'], points: meteoFranceEuropeForecast }] : []),
    ...(meteoFranceWorldForecast?.length ? [{ id: 'meteofrance-world', ...forecastSourceStyles['meteofrance-world'], points: meteoFranceWorldForecast }] : []),
    ...(chmiForecast?.length ? [{ id: 'chmi', ...forecastSourceStyles.chmi, points: chmiForecast }] : []),
    ...(gfsForecast?.length ? [{ id: 'gfs', ...forecastSourceStyles.gfs, points: gfsForecast }] : []),
    ...(gefsEnsembleForecast?.length ? [{ id: 'gefs-ensemble', ...forecastSourceStyles['gefs-ensemble'], points: gefsEnsembleForecast }] : []),
    ...(gemForecast?.length ? [{ id: 'gem', ...forecastSourceStyles.gem, points: gemForecast }] : []),
    ...(jmaForecast?.length ? [{ id: 'jma', ...forecastSourceStyles.jma, points: jmaForecast }] : []),
    ...(cmaForecast?.length ? [{ id: 'cma', ...forecastSourceStyles.cma, points: cmaForecast }] : []),
    ...(bbcForecast?.length ? [{ id: 'bbc', ...forecastSourceStyles.bbc, points: bbcForecast }] : [])
  ];
}

export function combineForecasts(sources, now = Date.now(), end = Math.floor(now / 3_600_000) * 3_600_000 + 24 * 3_600_000, start = Math.floor(now / 3_600_000) * 3_600_000) {
  const sourcePoints = sources.map((source) => ({
    id: source.id,
    duplicateOf: source.duplicateOf ?? [],
    averageGroup: source.averageGroup ?? source.id,
    includeInAverage: source.includeInAverage !== false,
    points: new Map(source.points.flatMap((point) => {
      const time = Date.parse(point.time);
      return Number.isFinite(time) &&
        (source.id === 'noaa-ghcnh-hegn' || time % (source.includeInAverage === false ? 600_000 : 3_600_000) === 0) &&
        time >= start && time < end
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
      const groups = new Map();
      for (const source of sourcePoints) {
        const value = values[source.id]?.[key];
        if (!source.includeInAverage || !Number.isFinite(value)) continue;
        const group = groups.get(source.averageGroup) ?? [];
        group.push(value);
        groups.set(source.averageGroup, group);
      }
      const groupMeans = [...groups.values()].map((numbers) =>
        numbers.reduce((sum, value) => sum + value, 0) / numbers.length);
      average[key] = groupMeans.length >= 2
        ? groupMeans.reduce((sum, value) => sum + value, 0) / groupMeans.length
        : null;
    }
    return { time: new Date(time).toISOString(), values, average };
  });
}

export function forecastAverageContribution(sources, row, metric) {
  const groups = new Map();
  for (const source of sources) {
    const value = row.values[source.id]?.[metric];
    if (source.includeInAverage === false || !Number.isFinite(value)) continue;
    const group = source.averageGroup ?? source.id;
    const models = groups.get(group) ?? [];
    models.push({ id: source.id, value });
    groups.set(group, models);
  }
  const entries = [...groups.entries()];
  if (!entries.length) return { count: 0, modelCount: 0, source: null, value: null, group: null };
  if (entries.length > 1) return {
    count: entries.length,
    modelCount: entries.reduce((sum, [, models]) => sum + models.length, 0),
    source: null,
    value: row.average[metric],
    group: null
  };
  const [group, models] = entries[0];
  return {
    count: 1,
    modelCount: models.length,
    source: models[0].id,
    value: models.reduce((sum, model) => sum + model.value, 0) / models.length,
    group
  };
}

export function compareHistoricalForecasts(rows, sources, metric, now) {
  const candidates = sources.filter((source) =>
    (source.includeInAverage !== false || source.includeInHistoricalComparison === true) &&
    !(metric === 'precipitation' && ['yr', 'dmi'].includes(source.id)));

  for (const referenceId of ['dmi-observation', 'dmi-municipality', 'noaa-ghcnh-hegn', 'open-meteo-reanalysis']) {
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

const nonModelRangeSources = new Set([
  'bbc', 'gefs-ensemble', 'dmi-observation', 'dmi-municipality',
  'noaa-ghcnh-hegn', 'open-meteo-reanalysis'
]);

export const largeTemperatureDifferenceThreshold = 3;
export const largeWindDifferenceThreshold = 5;

const normalizedWindSources = new Set([
  'icon', 'met-model', 'dmi-model', 'knmi', 'ukmo', 'ecmwf', 'ecmwf-open-data',
  'dwd-global', 'dwd-aicon', 'dwd-eu', 'dwd-d2', 'dwd-d2-ruc',
  'meteofrance', 'meteofrance-europe', 'meteofrance-world', 'chmi',
  'gfs', 'gem', 'jma', 'cma'
]);

export function compareModelRanges(rows, sources, metric, domain,
  threshold = metric === 'windSpeed' ? largeWindDifferenceThreshold : largeTemperatureDifferenceThreshold) {
  if (!['temperature', 'windSpeed'].includes(metric)) {
    return { points: [], segments: [], largeDifferenceSegments: [], threshold };
  }
  const models = sources.filter((source) =>
    source.includeInAverage !== false && !nonModelRangeSources.has(source.id) &&
    (metric !== 'windSpeed' || normalizedWindSources.has(source.id)));
  const points = [];
  for (const row of rows) {
    const time = Date.parse(row.time);
    if (!Number.isFinite(time) || time % 3_600_000 !== 0 ||
        time < domain.start || time >= domain.end) continue;
    const values = [];
    for (const source of models) {
      const value = row.values[source.id]?.[metric];
      const duplicate = source.duplicateOf?.some((id) => models.some((other) =>
        other.id === id && row.values[id]?.[metric] === value));
      if (!Number.isFinite(value) || duplicate) continue;
      values.push({ id: source.id, label: source.label, value });
    }
    if (values.length < 2) continue;
    const temperatures = values.map(({ value }) => value);
    const low = Math.min(...temperatures);
    const high = Math.max(...temperatures);
    points.push({
      time,
      low,
      high,
      count: values.length,
      values,
      difference: high - low,
      largeDifference: high - low >= threshold
    });
  }

  const segments = [];
  let segment = [];
  const flush = () => {
    if (segment.length >= 2) segments.push(segment);
    segment = [];
  };
  for (const point of points) {
    if (segment.length && point.time - segment[segment.length - 1].time !== 3_600_000) flush();
    segment.push(point);
  }
  flush();

  const largeDifferenceSegments = [];
  segment = [];
  const flushLarge = () => {
    if (segment.length >= 2) largeDifferenceSegments.push(segment);
    segment = [];
  };
  for (const point of points) {
    if (!point.largeDifference) {
      flushLarge();
      continue;
    }
    if (segment.length && point.time - segment[segment.length - 1].time !== 3_600_000) flushLarge();
    segment.push(point);
  }
  flushLarge();
  return { points, segments, largeDifferenceSegments, threshold };
}

export function compareModelTemperatures(rows, sources, domain, threshold = largeTemperatureDifferenceThreshold) {
  return compareModelRanges(rows, sources, 'temperature', domain, threshold);
}

export function nearestForecastTime(rows, positionX, domain) {
  if (!Number.isFinite(positionX) || !domain || !Number.isFinite(domain.start) ||
      !Number.isFinite(domain.end) || domain.end <= domain.start) return null;
  const firstTime = domain.start;
  const lastTime = domain.end;
  let nearest = null;
  let distance = Infinity;
  for (const row of rows) {
    const time = Date.parse(row.time);
    if (!Number.isFinite(time) || time < firstTime || time >= lastTime) continue;
    const x = 60 + (time - firstTime) * 900 / (lastTime - firstTime);
    if (Math.abs(x - positionX) < distance) {
      nearest = row.time;
      distance = Math.abs(x - positionX);
    }
  }
  return nearest;
}

export function ensembleTemperatureSegments(sources, domain, now) {
  const points = sources.find((source) => source.id === 'gefs-ensemble')?.points ?? [];
  const byTime = new Map();
  for (const point of points) {
    if (typeof point?.time !== 'string' || !/(?:Z|[+-]\d\d:\d\d)$/i.test(point.time)) continue;
    const time = Date.parse(point.time);
    if (!Number.isFinite(time) || time % 3_600_000 !== 0 ||
        time < now || time < domain.start || time >= domain.end) continue;
    const matches = byTime.get(time) ?? [];
    matches.push(point);
    byTime.set(time, matches);
  }
  const segments = [];
  let segment = [];
  let previous;
  for (const [time, matches] of [...byTime].sort(([a], [b]) => a - b)) {
    const point = matches[0];
    const low = point.temperature - point.temperatureSpread;
    const high = point.temperature + point.temperatureSpread;
    const valid = matches.length === 1 && Number.isFinite(point.temperature) &&
      Number.isFinite(point.temperatureSpread) && point.temperatureSpread >= 0 &&
      Number.isFinite(low) && Number.isFinite(high);
    if (!valid || (previous !== undefined && time - previous !== 3_600_000)) {
      if (segment.length >= 2) segments.push(segment);
      segment = [];
    }
    if (valid) segment.push({ time, low, high });
    previous = time;
  }
  if (segment.length >= 2) segments.push(segment);
  return segments;
}

export function makeForecastGraph(rows, sources, metric, domain, { spreadSegments = [], modelRanges = null } = {}) {
  const series = [
    ...sources.map((source) => ({ id: source.id, label: source.label, color: source.color })),
    { id: 'average', label: 'Gennemsnit', color: '#ffffff' }
  ];
  const values = rows.flatMap((row) => series.map((source) =>
    source.id === 'average' ? row.average[metric] : row.values[source.id]?.[metric]
  )).filter((value) => Number.isFinite(value));
  if (values.length === 0) return null;
  if (metric === 'temperature') {
    values.push(...spreadSegments.flatMap((segment) => segment.flatMap((point) => [point.low, point.high])));
  }

  let minimum = ['cloudCover', 'humidity', 'precipitation', 'windSpeed', 'windGust', 'precipitationProbability'].includes(metric) ? 0 : Math.min(...values);
  let maximum = ['cloudCover', 'humidity', 'precipitationProbability'].includes(metric) ? 100 : Math.max(...values);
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

  const spreadPaths = metric === 'temperature' ? spreadSegments.map((segment) => {
    const coordinate = (point, value) =>
      `${(lastTime === firstTime ? 60 : 60 + (point.time - firstTime) * 900 / (lastTime - firstTime)).toFixed(2)},${(15 + (maximum - value) * 140 / (maximum - minimum)).toFixed(2)}`;
    return `M${segment.map((point) => coordinate(point, point.high)).join(' L')} L${[...segment].reverse()
      .map((point) => coordinate(point, point.low)).join(' L')} Z`;
  }) : [];
  const rangePaths = ['temperature', 'windSpeed'].includes(metric) && modelRanges ? modelRanges.segments.map((segment) => {
    const coordinate = (point, value) =>
      `${(lastTime === firstTime ? 60 : 60 + (point.time - firstTime) * 900 / (lastTime - firstTime)).toFixed(2)},${(15 + (maximum - value) * 140 / (maximum - minimum)).toFixed(2)}`;
    return `M${segment.map((point) => coordinate(point, point.high)).join(' L')} L${[...segment].reverse()
      .map((point) => coordinate(point, point.low)).join(' L')} Z`;
  }) : [];
  const largeRangePaths = ['temperature', 'windSpeed'].includes(metric) && modelRanges ? modelRanges.largeDifferenceSegments.map((segment) => {
    const coordinate = (point, value) =>
      `${(lastTime === firstTime ? 60 : 60 + (point.time - firstTime) * 900 / (lastTime - firstTime)).toFixed(2)},${(15 + (maximum - value) * 140 / (maximum - minimum)).toFixed(2)}`;
    return `M${segment.map((point) => coordinate(point, point.high)).join(' L')} L${[...segment].reverse()
      .map((point) => coordinate(point, point.low)).join(' L')} Z`;
  }) : [];
  const rangeMarkers = ['temperature', 'windSpeed'].includes(metric) && modelRanges ? modelRanges.points.map((point) => ({
    ...point,
    x: lastTime === firstTime ? 60 : 60 + (point.time - firstTime) * 900 / (lastTime - firstTime),
    lowY: 15 + (maximum - point.low) * 140 / (maximum - minimum),
    highY: 15 + (maximum - point.high) * 140 / (maximum - minimum)
  })) : [];
  return { ticks, timeTicks, lines, spreadPaths, rangePaths, largeRangePaths, rangeMarkers };
}
