export function selectTodayTomorrow(points, now = Date.now(), timeZone = 'Europe/Copenhagen') {
  const dateFormatter = new Intl.DateTimeFormat('sv-SE', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit'
  });
  const today = dateFormatter.format(now);
  const [year, month, day] = today.split('-').map(Number);
  const tomorrow = new Date(Date.UTC(year, month - 1, day + 1)).toISOString().slice(0, 10);
  const start = Math.floor(now / 3_600_000) * 3_600_000;
  return (points ?? [])
    .filter((point) => {
      const time = Date.parse(point.time);
      if (!Number.isFinite(time) || time < start) return false;
      const date = dateFormatter.format(time);
      return date === today || date === tomorrow;
    })
    .sort((a, b) => Date.parse(a.time) - Date.parse(b.time));
}

export function makeTodayTomorrowChart(points, timeZone = 'Europe/Copenhagen') {
  if (!points.length) return null;
  const first = Date.parse(points[0].time);
  const last = Date.parse(points.at(-1).time);
  const width = Math.max(900, Math.ceil((last - first) / 3_600_000) * 38 + 128);
  const left = 64;
  const right = width - 64;
  const x = (time) => last === first ? (left + right) / 2 : left + (time - first) * (right - left) / (last - first);
  const finiteValues = (key) => points.flatMap((point) => [
    point[key], point.historical?.[key],
    ...(point.historical?.sourceTimes ?? []).map((source) => source[key])
  ]).filter(Number.isFinite);
  const temperatures = [...finiteValues('temperature'), ...finiteValues('apparentTemperature')];
  const rain = finiteValues('precipitation').filter((value) => value >= 0);
  const winds = [...finiteValues('windSpeed'), ...finiteValues('windGust')].filter((value) => value >= 0);
  const minTemperature = temperatures.length ? Math.floor(Math.min(...temperatures) - 1) : 0;
  const maxTemperature = temperatures.length ? Math.ceil(Math.max(...temperatures) + 1) : 1;
  const maxRain = rain.length ? Math.max(1, Math.ceil(Math.max(...rain))) : 1;
  const maxWind = winds.length ? Math.max(1, Math.ceil(Math.max(...winds))) : 1;

  function line(key, top, bottom, min, max, kind, historical = false, sourceId) {
    let path = '';
    let previous;
    let drawing = false;
    const markers = [];
    for (const point of points) {
      const time = Date.parse(point.time);
      const value = sourceId
        ? point.historical?.sourceTimes?.find((source) => source.source === sourceId)?.[key]
        : historical ? point.historical?.[key] : point[key];
      if ((kind && point.kind !== kind) || !Number.isFinite(value) ||
          ((key === 'windSpeed' || key === 'windGust') && value < 0)) {
        drawing = false;
        continue;
      }
      if (previous !== undefined && time - previous !== 3_600_000) drawing = false;
      const marker = { x: x(time), y: bottom - (value - min) * (bottom - top) / (max - min), value, time: point.time };
      path += `${drawing ? ' L' : ' M'}${marker.x.toFixed(2)},${marker.y.toFixed(2)}`;
      markers.push(marker);
      previous = time;
      drawing = true;
    }
    return { path: path.trim(), markers };
  }

  const times = [];
  const days = [];
  const dateFormatter = new Intl.DateTimeFormat('sv-SE', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit'
  });
  const hourFormatter = new Intl.DateTimeFormat('da-DK', { timeZone, hour: '2-digit', hourCycle: 'h23' });
  const dayFormatter = new Intl.DateTimeFormat('da-DK', {
    timeZone, weekday: 'short', day: 'numeric', month: 'short'
  });
  let previousDate;
  let previousTick = -Infinity;
  for (const point of points) {
    const time = Date.parse(point.time);
    const position = x(time);
    const date = dateFormatter.format(time);
    if (date !== previousDate) {
      days.push({ x: position, label: dayFormatter.format(time) });
      previousDate = date;
    }
    const hour = Number(hourFormatter.format(time));
    if ((times.length === 0 || hour % 3 === 0) && position - previousTick >= 40) {
      times.push({ x: position, label: hourFormatter.format(time), time: point.time });
      previousTick = position;
    }
  }

  const historicalSources = [...new Set(points.flatMap((point) =>
    (point.historical?.sourceTimes ?? []).map((source) => source.source)
  ))].map((id) => ({
    id,
    temperature: line('temperature', 55, 195, minTemperature, maxTemperature, 'actual', true, id),
    wind: line('windSpeed', 270, 375, 0, maxWind, 'actual', true, id)
  })).filter((source) => source.temperature.markers.length || source.wind.markers.length);
  const strip = (key) => points.flatMap((point) => {
    const value = point[key];
    if (point.kind !== 'forecast' || !Number.isFinite(value)) return [];
    return [{ x: x(Date.parse(point.time)), value: Math.min(100, Math.max(0, value)), time: point.time }];
  });
  const cellWidth = points.length > 1 ? Math.max(4, Math.min(34, (right - left) / (points.length - 1) - 2)) : 34;
  const firstForecast = points.find((point) => point.kind === 'forecast');

  return {
    width, left, right, times, days, historicalSources, cellWidth,
    cloudCover: strip('cloudCover'),
    precipitationProbability: strip('precipitationProbability'),
    now: firstForecast ? x(Date.parse(firstForecast.time)) : null,
    apparentTemperature: line('apparentTemperature', 55, 195, minTemperature, maxTemperature, 'forecast'),
    temperatureTicks: [maxTemperature, (maxTemperature + minTemperature) / 2, minTemperature],
    rainTicks: rain.length ? [maxRain, maxRain / 2, 0] : [],
    windTicks: winds.length ? [maxWind, maxWind / 2, 0] : [],
    temperature: line('temperature', 55, 195, minTemperature, maxTemperature),
    actualTemperature: line('temperature', 55, 195, minTemperature, maxTemperature, 'actual'),
    historicalTemperature: line('temperature', 55, 195, minTemperature, maxTemperature, 'actual', true),
    forecastTemperature: line('temperature', 55, 195, minTemperature, maxTemperature, 'forecast'),
    wind: line('windSpeed', 270, 375, 0, maxWind),
    actualWind: line('windSpeed', 270, 375, 0, maxWind, 'actual'),
    historicalWind: line('windSpeed', 270, 375, 0, maxWind, 'actual', true),
    forecastWind: line('windSpeed', 270, 375, 0, maxWind, 'forecast'),
    gust: line('windGust', 270, 375, 0, maxWind),
    rain: points.flatMap((point) => {
      const actual = Number.isFinite(point.precipitation) && point.precipitation >= 0;
      const historical = Number.isFinite(point.historical?.precipitation) && point.historical.precipitation >= 0;
      const position = x(Date.parse(point.time));
      const bar = (value, kind, offset) => ({
        x: position + offset, y: 195 - value * 140 / maxRain,
        height: value * 140 / maxRain, value, time: point.time, kind
      });
      return [
        ...(actual ? [bar(point.precipitation, point.kind, historical ? -7 : 0)] : []),
        ...(historical ? [bar(point.historical.precipitation, 'historical', actual ? 7 : 0)] : [])
      ];
    }),
    hasTemperature: temperatures.length > 0,
    hasRain: rain.length > 0,
    hasWind: winds.length > 0
  };
}
