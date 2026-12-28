// All intervals are [start, end). The three-day and daily views start with
// today in the supplied city time zone, including the part of today already past.
export const DAY_PARTS = Object.freeze([
  Object.freeze({ id: 'night', startHour: 0 }),
  Object.freeze({ id: 'morning', startHour: 6 }),
  Object.freeze({ id: 'noon', startHour: 10 }),
  Object.freeze({ id: 'afternoon', startHour: 13 }),
  Object.freeze({ id: 'evening', startHour: 18 })
]);

// Only instantaneous, scalar quantities with comparable units are averaged.
// Precipitation is handled separately, never as a mean.
export const MEAN_METRICS = Object.freeze([
  'temperature', 'apparentTemperature', 'windSpeed', 'windGust',
  'humidity', 'pressure', 'cloudCover'
]);

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

function instant(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
  if (value instanceof Date) return value.getTime();
  if (typeof value !== 'string' || !/(?:Z|[+-]\d\d:\d\d)$/i.test(value)) return NaN;
  return Date.parse(value);
}

function calendar(timeZone) {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
  });
  const parts = (time) => Object.fromEntries(formatter.formatToParts(time)
    .filter(({ type }) => type !== 'literal').map(({ type, value }) => [type, Number(value)]));
  const wall = (time) => {
    const p = parts(time);
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  };
  const offset = (time) => wall(time) - time;

  // Find all nearby offsets. Exact matches choose the earlier occurrence in a
  // fold; a nonexistent wall time resolves to the transition after the gap.
  function boundary(date, hour = 0) {
    const [year, month, day] = date.split('-').map(Number);
    const target = Date.UTC(year, month - 1, day, hour);
    const samples = [];
    for (let t = target - 3 * DAY; t <= target + 3 * DAY; t += 6 * HOUR) {
      samples.push({ time: t, offset: offset(t) });
    }
    const candidates = [...new Set(samples.map((sample) => sample.offset))]
      .map((value) => target - value)
      .filter((time) => wall(time) === target);
    if (candidates.length) return Math.min(...candidates);

    for (let i = 1; i < samples.length; i++) {
      const previous = samples[i - 1];
      if (previous.offset === samples[i].offset) continue;
      let low = previous.time;
      let high = samples[i].time;
      while (high - low > 1000) {
        const mid = Math.floor((low + high) / 2000) * 1000;
        if (offset(mid) === previous.offset) low = mid;
        else high = mid;
      }
      if (target >= high + previous.offset && target < high + offset(high)) return high;
    }
    throw new RangeError(`Cannot resolve local boundary ${date} ${hour}:00 in ${timeZone}`);
  }

  function dateAt(time) {
    const p = parts(time);
    return `${String(p.year).padStart(4, '0')}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
  }
  return { boundary, dateAt };
}

function addDays(date, count) {
  const [year, month, day] = date.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day + count)).toISOString().slice(0, 10);
}

function sourceData(sources) {
  const ids = new Set();
  return sources.map((source) => {
    if (typeof source?.id !== 'string' || !source.id || ids.has(source.id) || !Array.isArray(source.points)) {
      throw new TypeError('Each source must have a unique nonempty id and a points array');
    }
    ids.add(source.id);
    const hourlyPrecipitation = source.precipitationInterval === 'following-hour' &&
      source.points.every((point) =>
        (!Object.hasOwn(point ?? {}, 'precipitationHours') || point.precipitationHours === 1) &&
        (!Object.hasOwn(point ?? {}, 'precipitationInterval') || point.precipitationInterval === 'following-hour')
      );
    return {
      id: source.id, hourlyPrecipitation,
      points: source.points.map((point) => ({ point, time: instant(point?.time) }))
        .filter(({ time }) => Number.isFinite(time))
        .sort((a, b) => a.time - b.time)
    };
  });
}

function precipitationSummary(start, end, selected, hourlyPrecipitation) {
  const duration = end - start;
  const expectedCount = duration > 0 && duration % HOUR === 0 ? duration / HOUR : null;
  const byTime = new Map();
  let ambiguous = false;
  for (const { time, point } of selected) {
    if ((time - start) % HOUR !== 0) {
      if (point.precipitation != null) ambiguous = true;
      continue;
    }
    if (!byTime.has(time)) byTime.set(time, []);
    byTime.get(time).push(point);
  }
  let count = 0;
  let sum = 0;
  if (hourlyPrecipitation && expectedCount !== null) {
    for (let time = start; time < end; time += HOUR) {
      const points = byTime.get(time) ?? [];
      if (points.length !== 1 || !Number.isFinite(points[0].precipitation)) continue;
      count++;
      sum += points[0].precipitation;
    }
  }
  return {
    total: !ambiguous && expectedCount !== null && count === expectedCount && Number.isFinite(sum) ? sum : null,
    count, expectedCount
  };
}

function makeBucket(start, end, sources, metadata = {}, aggregate = false) {
  return {
    ...metadata, start: new Date(start).toISOString(), end: new Date(end).toISOString(),
    sources: sources.map((source) => {
      const selected = source.points.filter(({ time }) => time >= start && time < end);
      const result = { id: source.id, points: selected.map(({ point }) => point) };
      if (aggregate) {
        result.precipitation = precipitationSummary(start, end, selected, source.hourlyPrecipitation);
        result.means = {};
        result.counts = {};
        for (const metric of MEAN_METRICS) {
          const byTime = new Map();
          for (const { time, point } of selected) {
            if (!Number.isFinite(point[metric])) continue;
            if (!byTime.has(time)) byTime.set(time, new Set());
            byTime.get(time).add(point[metric]);
          }
          // Duplicate identical readings count once; conflicting readings at
          // the same instant are ambiguous and excluded for this metric.
          const values = [...byTime.values()].filter((set) => set.size === 1)
            .map((set) => set.values().next().value);
          result.counts[metric] = values.length;
          result.means[metric] = values.length
            ? values.reduce((mean, value, index) => mean + (value - mean) / (index + 1), 0)
            : null;
        }
      }
      return result;
    })
  };
}

/**
 * Build independent views from [{id, points:[{time, ...metrics}]}].
 * `now` is an instant (Date, epoch milliseconds, or timestamp with offset);
 * `timeZone` is a required IANA zone, e.g. city.timeZone.
 *
 * centered is exactly 12 elapsed hours either side of now. pastDays contains
 * the previous thirty whole local dates, newest first. tomorrow and
 * dayAfterTomorrow and futureDays[3..20] contain unmodified source points for
 * whole local days, indexed by calendar-day offset from today.
 * threeDays contains five local day-part buckets per day, starting today.
 * daily[7|14|21] contains whole local days starting today. weeks[2|3] contains
 * offsets 7..13 and 14..20 respectively. calendarWeeks[0..3] are four
 * Monday-to-Sunday weeks in the city's local calendar. Bucket sources
 * retain original points and, for aggregated views, per-metric means/counts.
 * Means are unweighted sample means, not time-weighted; missing data is null.
 * Caller must ensure units and metric definitions match within each source.
 * No cadence is inferred from clock alignment or neighbouring points: a point
 * at a whole hour can still be part of a 3/6-hour series. All points keep their
 * timestamps; callers need trustworthy source cadence/interval metadata before
 * presenting any value as hourly. Sparse means are not full-period summaries.
 * Aggregated bucket sources also expose precipitation: {total, count,
 * expectedCount}. Opt in per source with precipitationInterval:
 * 'following-hour', asserting every precipitation value represents [time,
 * time + 1 hour), as in the normalized MET next_1_hours model. A supplied
 * point.precipitationHours other than 1 or point.precipitationInterval other
 * than 'following-hour' invalidates that assertion for the entire source.
 * Do not opt in when the input contains six-hour or uncertain amounts.
 * expectedCount is the elapsed duration in whole hours, or null for an empty
 * or non-whole-hour interval. count is the number of expected instants having
 * exactly one finite precipitation value from an opted-in source; otherwise 0.
 * total is null unless the entire interval is covered, without duplicates or
 * off-grid precipitation. Raw points remain available even when total is null.
 * This is a sample-coverage check, not an inference of interval from cadence.
 */
export function buildForecastPeriods({ sources = [], now = Date.now(), timeZone } = {}) {
  if (typeof timeZone !== 'string' || !timeZone) throw new TypeError('timeZone is required');
  const current = instant(now);
  if (!Number.isFinite(current)) throw new TypeError('now must be a valid instant');
  const cal = calendar(timeZone);
  const today = cal.dateAt(current);
  const data = sourceData(sources);
  const boundaries = new Map();
  const boundary = (date, hour = 0) => {
    const key = `${date}/${hour}`;
    if (!boundaries.has(key)) boundaries.set(key, cal.boundary(date, hour));
    return boundaries.get(key);
  };
  const day = (offset, aggregate = false) => {
    const date = addDays(today, offset);
    return makeBucket(boundary(date), boundary(addDays(date, 1)), data, { date }, aggregate);
  };
  const pastDays = Array.from({ length: 30 }, (_, index) => day(-index - 1));
  const daily = Array.from({ length: 21 }, (_, index) => day(index, true));
  const mondayOffset = -((new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7);
  const calendarWeeks = Array.from({ length: 4 }, (_, week) =>
    Array.from({ length: 7 }, (_, index) => {
      const offset = mondayOffset + week * 7 + index;
      return daily[offset] ?? day(offset, true);
    }));
  const threeDays = Array.from({ length: 3 }, (_, index) => {
    const date = addDays(today, index);
    return DAY_PARTS.map((part, partIndex) => {
      const end = partIndex + 1 < DAY_PARTS.length
        ? boundary(date, DAY_PARTS[partIndex + 1].startHour)
        : boundary(addDays(date, 1));
      return makeBucket(boundary(date, part.startHour), end, data, { date, part: part.id }, true);
    });
  }).flat();

  return {
    timeZone, now: new Date(current).toISOString(),
    centered3: makeBucket(current - 3 * HOUR, current + 3 * HOUR, data),
    centered: makeBucket(current - 12 * HOUR, current + 12 * HOUR, data),
    centered18: makeBucket(current - 18 * HOUR, current + 18 * HOUR, data),
    centered24: makeBucket(current - 24 * HOUR, current + 24 * HOUR, data),
    pastDays, yesterday: pastDays[0], today: day(0), tomorrow: day(1), dayAfterTomorrow: day(2),
    futureDays: Object.fromEntries(Array.from({ length: 18 }, (_, index) => [index + 3, day(index + 3)])),
    threeDays, daily: { 7: daily.slice(0, 7), 14: daily.slice(0, 14), 21: daily },
    weeks: { 2: daily.slice(7, 14), 3: daily.slice(14, 21) }, calendarWeeks
  };
}

export function splitForecastDays(buckets, sources, timeZone) {
  const cal = calendar(timeZone);
  const data = sourceData(sources);
  return buckets.flatMap((day) => {
    const boundaries = [Date.parse(day.start),
      ...Array.from({ length: 11 }, (_, index) => cal.boundary(day.date, (index + 1) * 2)),
      Date.parse(day.end)];
    return boundaries.slice(0, -1).map((start, index) =>
      makeBucket(start, boundaries[index + 1], data, { date: day.date }, true));
  });
}

export function ensembleNoonTemperatureRanges(buckets, timeZone) {
  const clock = new Intl.DateTimeFormat('en-GB', {
    timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  });
  return buckets.map((bucket) => {
    const points = (bucket.sources.find((source) => source.id === 'gefs-ensemble')?.points ?? [])
      .filter((point) => Number.isFinite(instant(point.time)) && clock.format(instant(point.time)) === '12:00');
    const point = points.length === 1 ? points[0] : null;
    const available = Number.isFinite(point?.temperature) && Number.isFinite(point?.temperatureSpread) &&
      point.temperatureSpread >= 0;
    return {
      date: bucket.date, start: bucket.start, time: point?.time ?? null,
      mean: available ? point.temperature : null,
      low: available ? point.temperature - point.temperatureSpread : null,
      high: available ? point.temperature + point.temperatureSpread : null
    };
  });
}
