<script>
  import { onMount } from 'svelte';
  import { combineForecasts, compareHistoricalForecasts, compareModelRanges, ensembleTemperatureSegments, forecastMetrics, forecastSourceStyles, largeTemperatureDifferenceThreshold, largeWindDifferenceThreshold, makeAccuracyHighlights, makeForecastGraph, nearestForecastTime } from './forecast-comparison.js';
  import { buildForecastPeriods, ensembleNoonTemperatureRanges, splitForecastDays } from './forecast-periods.js';
  import { isChartTap, nearestVisibleChartPoint } from './chart-interaction.js';

  let { city, sources: availableSources, graphHistory, graphHistoryError, graphHistoryLoading, actualHistory, actualHistoryError, actualHistoryLoading, longForecast, dailyForecasts = [], ensembleError, ensembleLoading, yrError, metError, metModelError, iconError, dmiError, dmiModelError, knmiError, ukmoError, ecmwfError, meteoFranceError, chmiError, europeanError, gfsError, gemError, jmaError, cmaError, globalError, bbcError, yrLoading, iconLoading, dmiLoading, dmiModelLoading, metModelLoading, europeanLoading, globalLoading, bbcLoading, historyErrors = [], additionalForecastErrors = [], onPeriodChange, children } = $props();

  let now = $state(Date.now());
  let selectedPeriod = $state('centered');
  let highlightedSources = $state([]);
  let hoveredSource = $state(null);
  let hoveredTime = $state(null);
  let pinnedTime = $state(null);
  let hiddenSources = $state([]);
  let chartZoom = $state(1);
  let selectedPoint = $state(null);
  let chartPointerStart = null;
  const duplicateSources = { met: ['yr'], 'met-model': ['yr', 'met'], 'dmi-model': ['dmi'] };
  onMount(() => {
    const timer = setInterval(() => { now = Date.now(); }, 60_000);
    return () => clearInterval(timer);
  });
  let graphSources = $derived.by(() => {
    const sources = availableSources.map((source) => ({ ...source, points: source.points.filter((point) =>
      Date.parse(point.time) >= now) }));
    for (const source of graphHistory?.sources ?? []) {
      const points = (graphHistory?.points ?? []).flatMap((point) => {
        const value = point.values[source.id];
        return value ? [{ time: point.time, ...value.metrics, savedAt: value.savedAt,
          retrievedAt: value.sourceRetrievedAt }] : [];
      });
      if (!points.length) continue;
      const existing = sources.find((item) => item.id === source.id);
      if (existing) existing.points = [...points, ...existing.points];
      else sources.push({ ...source, duplicateOf: duplicateSources[source.id] ?? [], points });
    }
    for (const source of actualHistory?.sources ?? []) {
      sources.push({ ...source, includeInAverage: false,
        points: source.points.filter((point) => Date.parse(point.time) <= now) });
    }
    return sources;
  });
  let futureSources = $derived(availableSources.map((source) => ({
    ...source, precipitationInterval: ['yr', 'dmi'].includes(source.id) ? undefined : 'following-hour',
    points: source.points.filter((point) => Date.parse(point.time) >= now)
  })));
  let periods = $derived(buildForecastPeriods({ sources: futureSources, now, timeZone: city.timeZone }));
  const calendarWeekValues = ['weekThis', 'weekNext', 'weekInTwo', 'weekInThree'];
  let calendarWeekIndex = $derived(calendarWeekValues.indexOf(selectedPeriod));
  let buckets = $derived(selectedPeriod === 'threeDays' ? periods.threeDays
    : ['7', '14', '21'].includes(selectedPeriod) ? periods.daily[selectedPeriod]
    : selectedPeriod === 'week2' ? periods.weeks[2] : selectedPeriod === 'week3' ? periods.weeks[3]
    : calendarWeekIndex >= 0 ? periods.calendarWeeks[calendarWeekIndex] : null);
  let graphBuckets = $derived(buckets && selectedPeriod !== 'threeDays'
    ? splitForecastDays(buckets, futureSources, city.timeZone) : buckets);
  let ensembleRanges = $derived(ensembleNoonTemperatureRanges(
    ['week2', 'week3'].includes(selectedPeriod) || calendarWeekIndex >= 0 ? buckets : periods.daily[21], city.timeZone));
  const pastPeriodValues = Array.from({ length: 29 }, (_, index) => `past${30 - index}`);
  const futurePeriodValues = Array.from({ length: 18 }, (_, index) => `day${index + 3}`);
  let hasHistory = $derived(pastPeriodValues.includes(selectedPeriod) || ['yesterday', 'today', 'centered3', 'centered', 'centered18', 'centered24'].includes(selectedPeriod));
  let hasPendingLoads = $derived(Boolean(graphHistoryLoading || (hasHistory && actualHistoryLoading) ||
    yrLoading || iconLoading || dmiLoading || dmiModelLoading || metModelLoading || europeanLoading ||
    globalLoading || ensembleLoading || bbcLoading));
  let fetchErrorCount = $derived([
    graphHistoryError, hasHistory && actualHistoryError, yrError, metError, metModelError, iconError,
    dmiError, dmiModelError, europeanError, knmiError, ukmoError, ecmwfError, meteoFranceError,
    chmiError, globalError, gfsError, ensembleError, gemError, jmaError, cmaError, bbcError
  ].filter(Boolean).length + historyErrors.length + additionalForecastErrors.length +
    (hasHistory ? actualHistory?.errors?.length ?? 0 : 0));
  let hasFetchErrors = $derived(fetchErrorCount > 0);
  let currentPeriod = $derived(pastPeriodValues.includes(selectedPeriod)
    ? periods.pastDays[Number(selectedPeriod.slice(4)) - 1]
    : futurePeriodValues.includes(selectedPeriod) ? periods.futureDays[Number(selectedPeriod.slice(3))]
    : periods[selectedPeriod] ?? periods.centered);
  let domain = $derived(buckets
    ? { start: Date.parse(buckets[0].start), end: Date.parse(buckets.at(-1).end),
      maxGap: (selectedPeriod === 'threeDays' ? 7 : 3) * 3_600_000 }
    : { start: Date.parse(currentPeriod.start), end: Date.parse(currentPeriod.end), hourlyTicks: true });
  let nowX = $derived(60 + (now - domain.start) * 900 / (domain.end - domain.start));
  let selectedSources = $derived(buckets
    ? futureSources.map((source) => ({
      ...source, duplicateOf: [],
      points: graphBuckets.map((bucket) => ({
        time: bucket.start, ...bucket.sources.find((item) => item.id === source.id)?.means,
        precipitation: bucket.sources.find((item) => item.id === source.id)?.precipitation.total,
        counts: {
          ...bucket.sources.find((item) => item.id === source.id)?.counts,
          precipitation: bucket.sources.find((item) => item.id === source.id)?.precipitation.count
        }
      }))
    }))
    : hasHistory ? graphSources : futureSources);
  let rows = $derived.by(() => {
    if (graphBuckets) return graphBuckets.map((bucket, index) => ({
      time: bucket.start,
      values: Object.fromEntries(selectedSources.map((source) => [source.id, source.points[index]])),
      average: Object.fromEntries(forecastMetrics.map(({ key }) => [key, null]))
    }));
    const combined = combineForecasts(selectedSources, now, domain.end, domain.start);
    return combined;
  });
  const bbcMetrics = [
    { key: 'windGust', label: 'BBC vindstød', unit: 'm/s', bbcOnly: true },
    { key: 'precipitationProbability', label: 'BBC nedbørsrisiko', unit: '%', bbcOnly: true }
  ];
  let bbcSources = $derived((hasHistory ? graphSources : futureSources).filter((source) => source.id === 'bbc')
    .map((source) => ({
      ...source,
      points: [...source.points, ...(availableSources.find((item) => item.id === 'bbc')?.points ?? [])
        .filter((point) => Date.parse(point.time) >= Math.floor(now / 3_600_000) * 3_600_000 && Date.parse(point.time) < now)]
    })));
  let bbcRows = $derived(combineForecasts(bbcSources, now, domain.end, domain.start));
  let sources = $derived(selectedSources.filter((source) => rows.some((row) =>
    forecastMetrics.some(({ key }) => Number.isFinite(row.values[source.id]?.[key]))
  ) || (source.id === 'bbc' && bbcRows.some((row) =>
    bbcMetrics.some(({ key }) => Number.isFinite(row.values.bbc?.[key]))))));
  let activeHighlights = $derived(highlightedSources.filter((id) => !hiddenSources.includes(id) && sources.some((source) => source.id === id)));
  let visibleHighlights = $derived(hoveredSource && !hiddenSources.includes(hoveredSource) && sources.some((source) => source.id === hoveredSource)
    ? [hoveredSource] : activeHighlights);
  let comparisonRows = $derived(!buckets ? combineForecasts(
    selectedSources.map((source) => ({ ...source, duplicateOf: [] })), now, domain.end, domain.start) : []);
  let cursorTime = $derived(hoveredTime ?? pinnedTime);
  let cursorTimeline = $derived([...new Set((buckets ? rows : [...rows, ...bbcRows]).map((row) => row.time))]
    .sort((a, b) => Date.parse(a) - Date.parse(b)));
  let cursorTimeRows = $derived(cursorTimeline.map((time) => ({ time })));
  let cursorRowIndex = $derived(cursorTimeline.indexOf(cursorTime));
  let cursorX = $derived(cursorTime
    ? 60 + (Date.parse(cursorTime) - domain.start) * 900 / (domain.end - domain.start) : null);
  let temperatureComparison = $derived(!buckets
    ? compareModelRanges(comparisonRows, selectedSources.filter((source) => !hiddenSources.includes(source.id)),
      'temperature', domain, largeTemperatureDifferenceThreshold) : null);
  let windComparison = $derived(!buckets
    ? compareModelRanges(comparisonRows, selectedSources.filter((source) => !hiddenSources.includes(source.id)),
      'windSpeed', domain, largeWindDifferenceThreshold) : null);
  const isActual = (id) => ['dmi-observation', 'dmi-municipality', 'noaa-ghcnh-hegn', 'open-meteo-reanalysis'].includes(id);
  const comparisonSourceLabel = (source) => isActual(source.id)
    ? `${source.label} (observation/reanalyse)`
    : source.id === 'bbc' ? `${source.label} (underliggende model ukendt)`
      : source.id === 'gefs-ensemble' ? `${source.label} (ensemble)`
        : source.label;
  const linePriority = (id) => id === 'average' ? 3 : isActual(id) ? 2 : (id === 'yr' || id === 'dmi' ? 1 : 0);
  function toggleSource(id) {
    highlightedSources = highlightedSources.includes(id)
      ? highlightedSources.filter((sourceId) => sourceId !== id)
      : [...highlightedSources, id];
  }
  function toggleSourceVisibility(id) {
    hiddenSources = hiddenSources.includes(id)
      ? hiddenSources.filter((sourceId) => sourceId !== id)
      : [...hiddenSources, id];
    if (hiddenSources.includes(id)) highlightedSources = highlightedSources.filter((sourceId) => sourceId !== id);
    selectedPoint = null;
  }
  function chartWidth(chart) {
    const baseWidth = !buckets ? Math.max(760, chart.graph.timeTicks.length * 32 + 80)
      : selectedPeriod !== 'threeDays' ? Math.max(980, chart.graph.timeTicks.length * 90 + 80) : 760;
    return baseWidth * chartZoom;
  }
  function selectChartPoint(event, chart) {
    const tapped = isChartTap(chartPointerStart, event);
    chartPointerStart = null;
    if (!tapped) return false;
    const bounds = event.currentTarget.getBoundingClientRect();
    const position = {
      x: (event.clientX - bounds.left) * 980 / bounds.width,
      y: (event.clientY - bounds.top) * 195 / bounds.height
    };
    const match = nearestVisibleChartPoint(chart.graph.lines, position, bounds, hiddenSources);
    if (!match) return true;
    const { line, point } = match;
    pinnedTime = point.time;
    selectedPoint = {
      key: chart.key,
      text: `${line.label}: ${chart.bbcOnly ? dateTime(point.time) : pointTime(point.time)} – ${number(point.value)} ${chart.unit}${point.detail ? ` · ${point.detail}` : ''}${point.retrievedAt ? ` · hentet ${dateTime(point.retrievedAt)}` : ''}${point.savedAt ? ` · gemt ${dateTime(point.savedAt)}` : ''}`
    };
    return point.time;
  }
  let charts = $derived([...forecastMetrics, ...bbcMetrics].map((metric) => {
    const chartSources = metric.bbcOnly ? bbcSources : sources;
    const chartRows = metric.bbcOnly ? bbcRows : rows;
    const modelRanges = metric.key === 'temperature' ? temperatureComparison
      : metric.key === 'windSpeed' ? windComparison : null;
    const spreadSegments = metric.key === 'temperature' && chartSources.some((source) => source.id === 'gefs-ensemble')
      ? ensembleTemperatureSegments(futureSources, domain, now) : [];
    const graph = makeForecastGraph(chartRows, chartSources, metric.key, domain, { spreadSegments, modelRanges });
    if (graph && buckets && selectedPeriod !== 'threeDays') {
      graph.timeTicks = buckets.map((bucket) => ({
        time: bucket.start, x: 60 + (Date.parse(bucket.start) - domain.start) * 900 / (domain.end - domain.start)
      }));
    }
    if (graph) graph.lines.sort((a, b) => linePriority(a.id) - linePriority(b.id));
    const comparison = hasHistory && !metric.bbcOnly
      ? compareHistoricalForecasts(comparisonRows, selectedSources, metric.key, now) : null;
    const highlights = makeAccuracyHighlights(graph, comparison, comparisonRows, metric.key);
    return { ...metric, label: buckets && metric.key === 'precipitation' ? 'Samlet nedbør i perioden' : metric.label,
      graph, comparison, highlights, sources: chartSources, rows: chartRows };
  }).filter((chart) => !chart.bbcOnly || chart.graph));
  let cursorRows = $derived(charts.map((chart) => chart.rows.find((row) => row.time === cursorTime)));
  let cursorRanges = $derived(charts.map((chart) => {
    const comparison = chart.key === 'temperature' ? temperatureComparison
      : chart.key === 'windSpeed' ? windComparison : null;
    return comparison?.points.find((point) => point.time === Date.parse(cursorTime));
  }));
  let hasAverage = $derived(rows.some((row) => forecastMetrics.some(({ key }) => row.average[key] !== null)));
  const periodLabels = {
    ...Object.fromEntries(pastPeriodValues.map((value) => {
      const days = Number(value.slice(4));
      return [value, days === 2 ? 'I forgårs' : `${days} dage siden`];
    })),
    yesterday: 'I går', today: 'I dag', centered3: '3 timer før og efter nu', centered: '12 timer før og efter nu',
    centered18: '18 timer før og efter nu', centered24: '24 timer før og efter nu',
    tomorrow: 'I morgen', dayAfterTomorrow: 'I overmorgen',
    ...Object.fromEntries(futurePeriodValues.map((value) => [value, `Om ${value.slice(3)} dage`])),
    threeDays: 'Tre dage i dagdele', '7': '7 dage', week2: 'Uge 2 (dag 7–14)',
    week3: 'Uge 3 (dag 14–21)', weekThis: 'Denne uge', weekNext: 'Næste uge',
    weekInTwo: 'Om to uger', weekInThree: 'Om tre uger', '14': '14 dage', '21': '21 dage'
  };
  const periodOrder = [...pastPeriodValues, 'yesterday', 'today', 'centered3', 'centered', 'centered18', 'centered24',
    'tomorrow', 'dayAfterTomorrow', ...futurePeriodValues, 'threeDays', '7', ...calendarWeekValues, 'week2', 'week3', '14', '21'];
  const partLabels = { night: 'nat', morning: 'morgen', noon: 'middag', afternoon: 'eftermiddag', evening: 'aften' };
  let showDaily = $derived(['7', '14', '21', 'week2', 'week3'].includes(selectedPeriod) || calendarWeekIndex >= 0);

  const number = (value) => Number.isFinite(value) ? value.toFixed(1) : '–';
  const calendarLabel = (date) => new Date(`${date}T12:00:00Z`).toLocaleDateString('da-DK', {
    timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short'
  });
  const optionLabel = (value) => {
    let date;
    if (value === 'yesterday') date = periods.yesterday.date;
    else if (pastPeriodValues.includes(value)) date = periods.pastDays[Number(value.slice(4)) - 1].date;
    else if (value === 'tomorrow' || value === 'dayAfterTomorrow') date = periods[value].date;
    else if (futurePeriodValues.includes(value)) date = periods.futureDays[Number(value.slice(3))].date;
    return date ? `${periodLabels[value]} (${calendarLabel(date)})` : periodLabels[value];
  };
  const dailyValue = (source, point, field, unit) =>
    source.data.dailyUnits?.[field] === unit ? number(point[field]) : '–';
  const dateTime = (time) => new Date(time).toLocaleString('da-DK', {
    timeZone: city.timeZone ?? 'Europe/Copenhagen',
    weekday: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
  const pointTime = (time) => {
    const end = graphBuckets?.find((bucket) => bucket.start === time)?.end;
    return end ? `${dateTime(time)} – ${dateTime(end)}` : dateTime(time);
  };
  const actualAge = (source, metric) => {
    const samples = source.points.filter((point) => Number.isFinite(point[metric]) &&
      Date.parse(point.time) >= domain.start && Date.parse(point.time) < domain.end)
      .map((point) => Date.parse(point.metadata?.[metric]?.observed ?? point.metadata?.[metric]?.to ?? point.time))
      .filter((time) => Number.isFinite(time) && time <= now);
    if (!samples.length) return 'Ingen målinger i perioden';
    const latest = Math.max(...samples);
    return `Seneste måling ${dateTime(latest)}${now - latest > 2 * 3_600_000 ? ' (over 2 timer gammel)' : ''}`;
  };
  const hour = (time) => new Date(time).toLocaleString('da-DK', buckets && selectedPeriod !== 'threeDays'
    ? { timeZone: city.timeZone, day: 'numeric', month: 'short' }
    : { timeZone: city.timeZone ?? 'Europe/Copenhagen', weekday: 'short', hour: '2-digit' });
  const tickHour = (time) => new Date(time).toLocaleString('da-DK', {
    timeZone: city.timeZone ?? 'Europe/Copenhagen', hour: '2-digit', hourCycle: 'h23'
  });
  const tickDay = (time) => new Date(time).toLocaleString('da-DK', {
    timeZone: city.timeZone ?? 'Europe/Copenhagen', weekday: 'short'
  });
  const tickLabel = (time) => !buckets ? tickHour(time) : selectedPeriod === 'threeDays'
    ? `${hour(time)} ${partLabels[buckets.find((bucket) => bucket.start === time)?.part] ?? ''}`
    : hour(time);

  function scrollChart(event) {
    const region = event.currentTarget;
    if (region.scrollWidth <= region.clientWidth) return;
    if (event.key === 'ArrowRight') region.scrollLeft += 120;
    else if (event.key === 'ArrowLeft') region.scrollLeft -= 120;
    else if (event.key === 'Home') region.scrollLeft = 0;
    else if (event.key === 'End') region.scrollLeft = region.scrollWidth;
    else return;
    event.preventDefault();
  }
  function moveTimeCursor(event, chart) {
    if (event.pointerType !== 'mouse') return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const x = (event.clientX - bounds.left) * 980 / bounds.width;
    const time = nearestForecastTime(cursorTimeRows, x, domain);
    if (time !== hoveredTime) {
      hoveredTime = time;
      selectedPoint = null;
    }
  }
  function pinTimeCursor(event, chart) {
    const bounds = event.currentTarget.getBoundingClientRect();
    const x = (event.clientX - bounds.left) * 980 / bounds.width;
    const time = nearestForecastTime(cursorTimeRows, x, domain);
    if (time) pinnedTime = time;
  }
</script>

{#snippet comparisonChart()}
<section aria-labelledby="comparison-title">
  <div class="heading"><h2 id="comparison-title">Sammenlign vejrudsigter</h2><span>{periodLabels[selectedPeriod]}</span></div>
  <div class="body">
    <div class="period-control">
      <label for="forecast-period">Vis periode</label>
      <select id="forecast-period" bind:value={selectedPeriod} onchange={(event) => {
        selectedPoint = null; hoveredTime = null; pinnedTime = null; onPeriodChange?.(event.currentTarget.value);
      }}>
        {#each periodOrder as value}
          <option {value}>{optionLabel(value)}</option>
        {/each}
      </select>
    </div>
    {#if selectedPeriod === 'yesterday' || pastPeriodValues.includes(selectedPeriod)}
      <p class="note">Valgt dato: {new Date(`${currentPeriod.date}T12:00:00Z`).toLocaleDateString('da-DK', { timeZone: 'UTC', dateStyle: 'full' })}.</p>
    {/if}
    {#if hasHistory && actualHistory && !actualHistoryLoading && !actualHistory.sources.some((source) => source.points.some((point) => Date.parse(point.time) >= domain.start && Date.parse(point.time) < domain.end))}
      <p class="notice" role="status">Ingen faktiske værdier eller reanalyse i den valgte periode.</p>
    {/if}
    {#if (['21', 'week2', 'week3'].includes(selectedPeriod) || calendarWeekIndex >= 0) && !ensembleLoading && !ensembleRanges.some((range) => range.mean !== null)}
      <p class="notice" role="status">NOAA GEFS-temperaturspredning er ikke tilgængelig for de viste tidspunkter.</p>
    {/if}
    {#if (rows.length === 0 && bbcRows.length === 0) || (buckets && !sources.length)}
      <p role="status">Ingen prognosepunkter til grafen endnu.</p>
      {#if buckets && selectedPeriod !== 'threeDays'}
        <p class="note">Dage i perioden: {buckets.map((bucket) => calendarLabel(bucket.date)).join(' · ')}</p>
      {/if}
    {:else}
      <p class="legend-hint">Peg på en model eller kurve for at fremhæve den. Vælg modeller for at fremhæve dem i alle grafer.</p>
      <div class="legend" role="group" aria-label="Fremhæv modeller i graferne">
        {#if hasAverage}<span class="prominent"><i class="average"></i>Gennemsnit</span>{/if}
        {#each sources as source (source.id)}
          {#if isActual(source.id)}
            <span class="prominent"><i class="actual" style={`--line-color: ${source.color}`}></i>{source.label}</span>
          {:else}
            <button type="button" data-source={source.id} class:selected={activeHighlights.includes(source.id)} class:hovered={hoveredSource === source.id} aria-pressed={activeHighlights.includes(source.id)} onpointerenter={(event) => { if (event.pointerType === 'mouse') hoveredSource = source.id; }} onpointerleave={() => { hoveredSource = null; }} onclick={() => toggleSource(source.id)}>
              <i class:highlight={source.id === 'yr' || source.id === 'dmi'} style={`--line-color: ${source.color}`}></i>{source.label}
            </button>
          {/if}
        {/each}
      </div>
      {#if highlightedSources.length}
        <button type="button" class="reset-sources" onclick={() => highlightedSources = []}>Fjern fremhævninger</button>
      {/if}
      <div class="chart-controls">
        <button type="button" aria-label="Zoom ud i graferne" disabled={chartZoom === 1} onclick={() => chartZoom = Math.max(1, chartZoom - .5)}>−</button>
        <span>Grafzoom {chartZoom}×</span>
        <button type="button" aria-label="Zoom ind i graferne" disabled={chartZoom === 3} onclick={() => chartZoom = Math.min(3, chartZoom + .5)}>+</button>
      </div>
      <details class="visibility-controls">
        <summary>Vis eller skjul modeller</summary>
        <p class="note">Gennemsnittet og tabellerne ændres ikke, når kurver skjules.</p>
        {#if hiddenSources.length}<button type="button" class="reset-sources" onclick={() => hiddenSources = []}>Vis alle kurver</button>{/if}
        <div class="visibility-list">
          {#each sources as source (source.id)}
            <label><input type="checkbox" checked={!hiddenSources.includes(source.id)} onchange={() => toggleSourceVisibility(source.id)} /> {source.label}</label>
          {/each}
        </div>
      </details>
      {#if cursorTimeline.length > 1}
        <label class="time-control" for="shared-time">Vælg tidspunkt på tværs af graferne
          <input id="shared-time" type="range" min="0" max={cursorTimeline.length - 1} value={cursorRowIndex >= 0 ? cursorRowIndex : 0}
            aria-valuetext={cursorTimeline[cursorRowIndex >= 0 ? cursorRowIndex : 0] ? pointTime(cursorTimeline[cursorRowIndex >= 0 ? cursorRowIndex : 0]) : ''}
            oninput={(event) => { pinnedTime = cursorTimeline[Number(event.currentTarget.value)] ?? null; selectedPoint = null; }} />
        </label>
      {/if}
      <p class="note">Peg på en graf for et fælles tidskryds; tryk på et punkt for at fastholde tidspunktet. Tastatur kan vælge tidspunktet med skyderen. Graferne kan rulles vandret.</p>
      {#each charts as chart, chartIndex (chart.key)}
        <figure>
          <figcaption>{chart.label} <span>({chart.unit})</span></figcaption>
          {#if chart.bbcOnly}
            <p class="note">BBC's egne prognosepunkter, uden gennemsnit på tværs af kilder{chart.key === 'precipitationProbability' ? '. Risiko er ikke en nedbørsmængde' : ''}.</p>
          {/if}
          {#if chart.graph}
            {#if chart.key === 'temperature'}
              {#if temperatureComparison?.points.length}
                <p class="note">Blåt: modelspænd · orange: forskel på mindst {largeTemperatureDifferenceThreshold} °C.</p>
                <details><summary>Om modelspændet</summary>
                  <p class="note">Båndet viser laveste–højeste timevise temperatur blandt de viste individuelle modelkilder; hvert tidspunkt kræver mindst 2 faktiske modelværdier. Det er en forskel mellem modelprognoser – ikke sandsynlighed eller GEFS-ensemblets spredning; observationer, BBC, GEFS og periodegennemsnit indgår ikke.
                    {temperatureComparison.points.some((point) => point.largeDifference) ? ` ${temperatureComparison.points.filter((point) => point.largeDifference).length} tidspunkter har stor forskel.` : ' Ingen viste tidspunkter når tærsklen.'}</p>
                </details>
              {:else if buckets}
                <p class="note">Modelinterval vises ikke for samlede perioder; båndet kræver timevise individuelle modelpunkter.</p>
              {:else}
                <p class="note">Intet sammenligneligt modelinterval: mindst to individuelle modelværdier ved samme time kræves.</p>
              {/if}
              {#if chart.graph.spreadPaths.length}
                <p class="note">Gul skygge: NOAA GEFS-ensemblets timevise gennemsnit ± Open-Meteos temperaturspredning. Open-Meteo beskriver spredningen for de fleste modeller som medlemmernes standardafvigelse. Det er ikke et sandsynlighedsinterval, minimum/maksimum eller faktiske målinger. Skyggen vises kun for sammenhængende fremtidige timepunkter.{buckets ? ' Kurverne viser derimod periodegennemsnit.' : ''}</p>
              {:else}
                <p class="note">Ingen sammenhængende fremtidige NOAA GEFS-temperaturspredninger til skyggen i denne periode.</p>
              {/if}
            {/if}
            {#if chart.key === 'windSpeed'}
              {#if windComparison?.points.length}
                <p class="note">Blåt: modelspænd · orange: forskel på mindst {largeWindDifferenceThreshold} m/s.</p>
                <details><summary>Om modelspændet</summary>
                  <p class="note">Vindbåndet viser laveste–højeste timevise vindhastighed ved 10 m i m/s blandt kilder, hvor Open-Meteos svarkontrol bekræfter både tidsstempel og enheden m/s; hvert tidspunkt kræver mindst 2 faktiske modelværdier. Yr, MET Norways API, DMI-site, observationer, BBC og GEFS-ensemble indgår ikke, da vindhøjde/enheder ikke er verificeret af samme kontrol. Modelspænd er uenighed mellem prognoser – ikke et usikkerheds- eller sandsynlighedsinterval.</p>
                </details>
              {:else if buckets}
                <p class="note">Vindspænd vises ikke for samlede perioder; sammenligningen kræver samtidige timeværdier.</p>
              {:else}
                <p class="note">Intet sammenligneligt vindspænd: mindst to verificeret normaliserede modelværdier ved samme time kræves.</p>
              {/if}
            {/if}
            {#if chart.key === 'precipitation'}
              <p class="note">Intet nedbørsspænd: kildernes intervaller og enheder kan variere.</p>
            {/if}
            {#if chart.comparison}
              <div class="accuracy-summary">
                <span class="accuracy-star" aria-hidden="true">★</span>
                <span><strong>Nærmest reference</strong> · {chart.comparison.winners.map(({ source }) => source.label).join(', ')}</span>
                <span class="accuracy-score">Afvigelse {chart.comparison.winners[0].error.toFixed(2)} {chart.unit} · {chart.comparison.count} fælles timer</span>
              </div>
            {:else if hasHistory && !chart.bbcOnly}
              <p class="note">Ikke nok sammenlignelige historiske data til at fremhæve en prognose.</p>
            {/if}
            <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions Enable keyboard scrolling in the chart region. -->
            <div class="chart-scroll" tabindex="0" role="region" onkeydown={scrollChart} aria-label={`${chart.label}: rul vandret for at se alle tidspunkter`}>
              <!-- svelte-ignore a11y_no_noninteractive_element_interactions Touch selection supplements the accessible data table. -->
              <svg viewBox="0 0 980 195" preserveAspectRatio="none" role="img" aria-label={`${chart.label}, ${periodLabels[selectedPeriod]}`} style={`min-width: ${chartWidth(chart)}px; height: 195px`} onpointerdown={(event) => chartPointerStart = { pointerId: event.pointerId, clientX: event.clientX, clientY: event.clientY }} onpointermove={(event) => moveTimeCursor(event, chart)} onpointerleave={(event) => { if (event.pointerType === 'mouse') hoveredTime = null; }} onpointercancel={() => chartPointerStart = null} onpointerup={(event) => { const selection = selectChartPoint(event, chart); if (event.pointerType === 'touch' && selection === true) pinTimeCursor(event, chart); }}>
                {#each chart.graph.ticks as tick}
                  <line x1="60" y1={tick.y} x2="960" y2={tick.y} class="gridline" />
                  <text x="50" y={tick.y + 4} text-anchor="end">{number(tick.value)}</text>
                {/each}
                {#each chart.graph.timeTicks as tick, index}
                  <line x1={tick.x} y1="15" x2={tick.x} y2="155" class="gridline vertical" />
                  <text x={tick.x} y="178" text-anchor="middle">{buckets && selectedPeriod !== 'threeDays' ? calendarLabel(buckets[index].date) : tickLabel(tick.time)}</text>
                  {#if !buckets && (index === 0 || tickHour(tick.time) === '00')}
                    <text x={tick.x} y="192" text-anchor="middle">{tickDay(tick.time)}</text>
                  {/if}
                {/each}
                {#each hiddenSources.includes('gefs-ensemble') ? [] : chart.graph.spreadPaths as path}
                  <path d={path} class={{ 'ensemble-spread': true, 'muted-spread': visibleHighlights.length > 0 && !visibleHighlights.includes('gefs-ensemble') }} />
                {/each}
                {#each chart.graph.rangePaths as path}
                  <path d={path} class="model-range" />
                {/each}
                {#each chart.graph.largeRangePaths as path}
                  <path d={path} class="large-model-range" />
                {/each}
                {#each chart.graph.rangeMarkers as marker (marker.time)}
                  <line x1={marker.x} y1={marker.lowY} x2={marker.x} y2={marker.highY}
                    class={{ 'range-marker': true, 'large-difference': marker.largeDifference }}>
                    <title>{marker.count} individuelle modelkilder: {marker.values.map((item) => `${item.label} ${number(item.value)} ${chart.unit}`).join(', ')}. Forskel {number(marker.difference)} {chart.unit}.</title>
                  </line>
                {/each}
                {#if hasHistory && now >= domain.start && now < domain.end}
                  <line x1={nowX} y1="15" x2={nowX} y2="155" class="now-line" />
                  <text x={nowX} y="12" text-anchor="middle" class="now-label">Nu</text>
                {/if}
                {#snippet graphLine(line)}
                  <g data-source={line.id} class={{ 'average-line': line.id === 'average', 'highlight-line': line.id === 'yr' || line.id === 'dmi', 'actual-line': isActual(line.id), 'selected-line': visibleHighlights.includes(line.id), 'muted-line': visibleHighlights.length > 0 && line.id !== 'average' && !isActual(line.id) && !visibleHighlights.includes(line.id) }} onpointerenter={(event) => { if (event.pointerType === 'mouse' && line.id !== 'average' && !isActual(line.id)) hoveredSource = line.id; }} onpointerleave={() => { if (hoveredSource === line.id) hoveredSource = null; }}>
                    {#if line.id === 'average'}
                      <path d={line.path} class="average-outline" />
                    {:else if !isActual(line.id)}
                      <path d={line.path} class="line-hit-area"><title>{line.label}</title></path>
                    {/if}
                    <path d={line.path} class="forecast-line" stroke={line.color} />
                    {#each line.points as point (point.time)}
                      <circle cx={point.x} cy={point.y} r={line.id === 'average' ? 3 : line.id === 'yr' || line.id === 'dmi' ? 2.5 : 1.8} fill={line.color}>
                        <title>{line.label}: {chart.bbcOnly ? dateTime(point.time) : pointTime(point.time)} – {number(point.value)} {chart.unit}{point.detail ? ` · ${point.detail}` : ''}{point.retrievedAt ? ` · hentet ${dateTime(point.retrievedAt)}` : ''}{point.savedAt ? ` · gemt ${dateTime(point.savedAt)}` : ''}</title>
                      </circle>
                    {/each}
                  </g>
                {/snippet}
                {#each chart.graph.lines.filter((line) => !isActual(line.id) && !hiddenSources.includes(line.id)) as line (line.id)}
                  {@render graphLine(line)}
                {/each}
                {#each chart.highlights.filter((highlight) => !hiddenSources.includes(highlight.id)) as highlight (highlight.id)}
                  <g class="accuracy-highlight" class:muted-line={visibleHighlights.length > 0 && !visibleHighlights.includes(highlight.id)}>
                    <path d={highlight.path} class="accuracy-outline" />
                    <path d={highlight.path} class="accuracy-line" stroke={highlight.color} />
                    {#each highlight.points as point (point.time)}
                      <circle cx={point.x} cy={point.y} r="4" fill={highlight.color} />
                    {/each}
                  </g>
                {/each}
                {#each chart.graph.lines.filter((line) => isActual(line.id) && !hiddenSources.includes(line.id)) as line (line.id)}
                  {@render graphLine(line)}
                {/each}
                {#if cursorX !== null}
                  <line x1={cursorX} y1="15" x2={cursorX} y2="155" class="shared-crosshair" />
                {/if}
              </svg>
            </div>
            {#if cursorTime && cursorRows[chartIndex]}
                <p class="point-detail" role={pinnedTime === cursorTime ? 'status' : undefined}
                  aria-live={pinnedTime === cursorTime ? 'polite' : 'off'}>{buckets ? 'Periodeværdier (samlet for det viste tidsrum)' : 'Værdier ved præcis samme tidspunkt'} {chart.bbcOnly ? dateTime(cursorRows[chartIndex].time) : pointTime(cursorRows[chartIndex].time)} · {chart.sources.filter((source) => !hiddenSources.includes(source.id)).flatMap((source) => {
                    const value = cursorRows[chartIndex].values[source.id]?.[chart.key];
                    return Number.isFinite(value) ? [`${comparisonSourceLabel(source)}: ${number(value)} ${chart.unit}`] : [];
                  }).join(' · ') || 'Ingen tilgængelige værdier'}{!chart.bbcOnly && !buckets && Number.isFinite(cursorRows[chartIndex].average[chart.key]) ? ` · Gennemsnit: ${number(cursorRows[chartIndex].average[chart.key])} ${chart.unit}` : ''}{#if cursorRanges[chartIndex]}{' · '}Modelspænd: {cursorRanges[chartIndex].count} kilder, {number(cursorRanges[chartIndex].low)}–{number(cursorRanges[chartIndex].high)} {chart.unit} (forskel {number(cursorRanges[chartIndex].difference)} {chart.unit}){cursorRanges[chartIndex].largeDifference ? ` · stor forskel (mindst ${chart.key === 'temperature' ? largeTemperatureDifferenceThreshold : largeWindDifferenceThreshold} ${chart.unit})` : ''}{:else if ['temperature', 'windSpeed'].includes(chart.key) && !buckets}{' · '}Intet fælles modelspænd ved dette tidspunkt{/if}. Ingen værdier interpoleres.</p>
            {/if}
            {#if selectedPoint?.key === chart.key}<p class="point-detail" role="status">{selectedPoint.text}</p>{/if}
            <details>
              <summary>Vis {chart.label.toLowerCase()} som tabel</summary>
              <div class="table-scroll">
                <table>
                  <thead>
                    <tr><th>Tidspunkt</th>{#each chart.sources as source (source.id)}<th>{source.label}</th>{/each}{#if !buckets && !chart.bbcOnly}<th>Gennemsnit</th>{/if}</tr>
                  </thead>
                  <tbody>
                    {#each chart.rows as row}
                      <tr>
                        <th scope="row"><time datetime={row.time}>{chart.bbcOnly ? dateTime(row.time) : pointTime(row.time)}</time>{#if selectedPeriod === 'threeDays' && !chart.bbcOnly} · {partLabels[buckets.find((bucket) => bucket.start === row.time)?.part]}{/if}</th>
                        {#each chart.sources as source (source.id)}
                          <td>{number(row.values[source.id]?.[chart.key])}{#if buckets && !chart.bbcOnly && row.values[source.id]?.counts?.[chart.key]} <small>({row.values[source.id].counts[chart.key]} punkter)</small>{/if}</td>
                        {/each}
                        {#if !buckets && !chart.bbcOnly}<td>{number(row.average[chart.key])}</td>{/if}
                      </tr>
                    {/each}
                  </tbody>
                </table>
              </div>
            </details>
          {:else}
            <p>Ingen tilgængelige værdier for {chart.label.toLowerCase()}.</p>
            {#if buckets && selectedPeriod !== 'threeDays'}
              <p class="note">Dage i perioden: {buckets.map((bucket) => calendarLabel(bucket.date)).join(' · ')}</p>
            {/if}
          {/if}
        </figure>
      {/each}
    {/if}
    {#if showDaily}
      <h3>Døgnprognoser fra kilderne</h3>
      <p class="note">Disse perioder kommer direkte fra kilderne og holdes adskilt: Open-Meteo bruger UTC-døgn, mens MET Norways 24-timers perioder kan starte på et andet tidspunkt. Døgnene er derfor ikke nødvendigvis direkte sammenlignelige. Manglende værdier og kilder forbliver tomme.</p>
      {#each dailyForecasts as source (source.id)}
        {#if source.data.dailyError}
          <p class="notice" role="status">{source.label}: døgnprognosen kunne ikke fortolkes: {source.data.dailyError}</p>
        {:else}
        <details>
          <summary>{source.label}: døgnprognose</summary>
          <div class="table-scroll">
            <table>
              <thead><tr><th>Periode, lokal tid</th><th>Min. °C</th><th>Maks. °C</th><th>Nedbør mm</th><th>Maks. vind m/s</th></tr></thead>
              <tbody>
                {#each source.data.daily.filter((day) => Date.parse(day.time) >= domain.start && Date.parse(day.time) < domain.end) as day (day.time)}
                  <tr>
                    <th scope="row">{dateTime(day.time)} – {dateTime(new Date(Date.parse(day.time) + 24 * 3_600_000).toISOString())}</th>
                    <td>{dailyValue(source, day, 'temperature_2m_min', '°C')}</td>
                    <td>{dailyValue(source, day, 'temperature_2m_max', '°C')}</td>
                    <td>{dailyValue(source, day, 'precipitation_sum', 'mm')}</td>
                    <td>{dailyValue(source, day, 'wind_speed_10m_max', 'm/s')}</td>
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
        </details>
        {/if}
      {/each}
      {#if !dailyForecasts.length}<p class="note">Ingen døgnprognoser fra Open-Meteo er tilgængelige.</p>{/if}
      {#if longForecast?.periods?.length}
        <details>
          <summary>MET Norway: 24-timers langtidsprognose</summary>
          <div class="table-scroll">
            <table>
              <thead><tr><th>Periode, lokal tid</th><th>Min. °C</th><th>Maks. °C</th><th>Nedbør mm</th><th>Nedbørsrisiko %</th></tr></thead>
              <tbody>
                {#each longForecast.periods.filter((period) => Date.parse(period.start) >= domain.start && Date.parse(period.start) < domain.end) as period (period.start)}
                  <tr><th scope="row">{dateTime(period.start)} – {dateTime(period.end)}</th><td>{number(period.minimum)}</td><td>{number(period.maximum)}</td><td>{number(period.precipitation)}</td><td>{number(period.precipitationProbability)}</td></tr>
                {/each}
              </tbody>
            </table>
          </div>
        </details>
      {:else}
        <p class="note">MET Norways langtidsprognose er ikke tilgængelig.</p>
      {/if}
    {/if}
  </div>
</section>
{/snippet}

{#snippet comparisonInfo()}
    <p class="attribution-compact">
      Prognoser: <a href="https://www.yr.no/">Yr</a>, <a href="https://api.met.no/">MET Norway</a>,
      <a href="https://www.dmi.dk/">DMI</a>, <a href="https://open-meteo.com/en/docs/dwd-api">DWD</a>,
      <a href="https://www.knmi.nl/">KNMI</a>, <a href="https://www.ecmwf.int/">ECMWF</a>,
      <a href="https://meteofrance.com/">Météo-France</a>, <a href="https://www.chmi.cz/">CHMI</a> og
      <a href="https://www.metoffice.gov.uk/">Met Office</a>; flere modeller leveres og bearbejdes af
      <a href="https://open-meteo.com/">Open-Meteo</a>. Globale modeller: <a href="https://www.weather.gov/">NOAA</a>,
      <a href="https://weather.gc.ca/">Canadas vejrtjeneste</a> og <a href="https://www.jma.go.jp/">JMA</a>.
      Licenser: <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a> (ECMWF, MET Norway,
      KNMI og Open-Meteo); Met Office-data: <a href="https://creativecommons.org/licenses/by-sa/4.0/">CC BY-SA 4.0</a>.
      Data er bearbejdet og sammenlignet.
      {#if city.id === 'hurghada'}
        Historik: <a href="https://registry.opendata.aws/noaa-ghcnh/">NOAA GHCNh, HEGN (CC0)</a> og
        <a href="https://open-meteo.com/en/docs/historical-weather-api">Open-Meteo / ECMWF IFS-reanalyse (CC BY 4.0)</a>.
      {/if}
      {#if city.bbcId}BBC: <a href={`https://www.bbc.com/weather/${city.bbcId}`}>BBC Weather</a>.{/if}
    </p>
    <details class="attribution-details">
      <summary>Kilder og licenser</summary>
      <p class="attribution">Prognoser fra <a href="https://www.yr.no/">Yr</a>, <a href="https://api.met.no/">MET Norway</a>, <a href="https://www.dmi.dk/">DMI</a>, DWD, <a href="https://www.knmi.nl/">KNMI</a>, <a href="https://www.ecmwf.int/">ECMWF</a>, <a href="https://meteofrance.com/">Météo-France</a>, <a href="https://www.chmi.cz/">CHMI</a> og <a href="https://www.metoffice.gov.uk/">Met Office</a>; modellerne fra DWD, KNMI, ECMWF, Météo-France, CHMI og Met Office leveres og bearbejdes af <a href="https://open-meteo.com/">Open-Meteo</a>. Data er bearbejdet og sammenlignet. ECMWF, MET Norway, KNMI og Open-Meteo: <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>. Powered by Met Office data: <a href="https://creativecommons.org/licenses/by-sa/4.0/">CC BY-SA 4.0</a>; beregninger baseret på Met Office-data skal deles på samme eller kompatible vilkår.</p>
      <p class="attribution">Globale prognoser fra <a href="https://www.weather.gov/">NOAA</a>, <a href="https://weather.gc.ca/">Canadas vejrtjeneste</a> og <a href="https://www.jma.go.jp/">JMA</a>, leveret og bearbejdet af <a href="https://open-meteo.com/">Open-Meteo</a> (<a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>).</p>
      {#if city.id === 'hurghada'}<p class="attribution">Historiske målinger: <a href="https://registry.opendata.aws/noaa-ghcnh/">NOAA GHCNh</a>, Hurghada lufthavn HEGN (CC0; forsinkede data).</p>{/if}
      {#if city.coverage?.dmi === false}<p class="attribution">Historisk reanalyse: <a href="https://open-meteo.com/en/docs/historical-weather-api">Open-Meteo Historical Weather API</a>, ECMWF IFS 9 km (<a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>). Reanalyse er en observationstilpasset modelanalyse, ikke en lokal målestation.</p>{/if}
      {#if city.bbcId}<p class="attribution">Prognose fra <a href={`https://www.bbc.com/weather/${city.bbcId}`}>BBC Weather</a>.</p>{/if}
    </details>
    <details class="method-details">
      <summary>Om graferne, metoden og usikkerheden</summary>
      <p>Graferne viser prognoser for {city.name}. Den stiplede hvide linje er et simpelt gennemsnit, hvor modeller fra samme leverandør først samles i én leverandørværdi. Der kræves mindst to leverandørgrupper.</p>
    {#if hasHistory}
      <p class="note">Før nu vises tidligere gemte prognoser sammen med særskilt markerede faktiske værdier, når de er tilgængelige. DMI-stationsmålinger er rå punktmålinger; kommuneværdier er arealværdier. For Hurghada vises forsinkede stationsmålinger fra lufthavnen HEGN og Open-Meteos IFS-reanalyse. Reanalysen kombinerer observationer med en vejrmodel og er ikke en lokal stationsmåling. Stationen prioriteres i sammenligningen, når der er tilstrækkeligt mange fælles tidspunkter; ellers bruges reanalysen. Referenceværdier indgår ikke i prognosegennemsnittet. Efter nu vises aktuelle prognoser. Manglende data efterlades tomme.</p>
    {:else if buckets}
      <p class="note">Hvert punkt er et simpelt gennemsnit af de tilgængelige prognosepunkter fra samme kilde i perioden. Kildernes antal og tidsafstand kan variere; det er ikke nødvendigvis et repræsentativt tidsvægtet gennemsnit. Der beregnes ikke gennemsnit på tværs af kilder for disse perioder. Nedbør summeres kun, når alle timer i perioden har en gyldig værdi. I dag vises kun fremtidige punkter.</p>
      {#if selectedPeriod !== 'threeDays'}<p class="note">Uge- og flerdøgnsvisningerne viser tolv to-timers perioder pr. lokal dag, med færre punkter hvor data mangler. Perioderne kan være kortere eller længere ved skift til og fra sommertid.</p>{/if}
      {#if calendarWeekIndex >= 0}
        <p class="note">Kalenderuge fra mandag til søndag i {city.timeZone}. Tidligere dage og dage uden tilgængelige prognoser er tomme.</p>
      {/if}
    {:else}
      <p class="note">Hele dagen i {city.timeZone}; hvert punkt er et faktisk prognosetidspunkt. Kilder med længere intervaller har huller, som ikke udfyldes. Nedbør gælder den efterfølgende time, hvor den findes.</p>
    {/if}
    {#if ['21', 'week2', 'week3'].includes(selectedPeriod) || calendarWeekIndex >= 0}
      <p class="note">NOAA GEFS er et gennemsnit af flere mulige modeludfald, ikke en sikker vejrudsigt. Især de sidste uger er meget usikre; Open-Meteo interpolerer modeldata til timer. Temperaturgrafens skygge viser spredning, hvor sammenhængende timeværdier findes.</p>
      {#if ensembleRanges.some((range) => range.mean !== null)}
        <details>
          <summary>NOAA GEFS: temperaturspredning kl. 12 lokal tid</summary>
          <p class="note">Spændet er ensemblegennemsnittet plus/minus Open-Meteos temperaturspredning for netop kl. 12. Det er hverken dagens minimum og maksimum, et sandsynlighedsinterval eller en garanti. Manglende tidspunkter vises som –.</p>
          <div class="table-scroll">
            <table>
              <thead><tr><th>Dato, lokal tid</th><th>Gennemsnit °C</th><th>Spænd °C</th></tr></thead>
              <tbody>
                {#each ensembleRanges as range (range.date)}
                  <tr><td>{new Date(range.start).toLocaleDateString('da-DK', { timeZone: city.timeZone, dateStyle: 'medium' })}</td><td>{number(range.mean)}</td><td>{range.mean === null ? '–' : `${number(range.low)} til ${number(range.high)}`}</td></tr>
                {/each}
              </tbody>
            </table>
          </div>
        </details>
      {/if}
    {/if}
    <p class="note">Præcist identiske værdier fra beslægtede kilder skjules og tælles kun én gang for samme tidspunkt og måling. DWD's modelvarianter, ECMWF's modelvarianter og Météo-France's modelvarianter vægtes samlet som én leverandør hver, så flere modeller fra samme tjeneste ikke får ekstra vægt. Værdier fra andre kilder bevares, også når de tilfældigvis er ens.</p>
    <p class="note">Modellerne er ikke nødvendigvis statistisk uafhængige. “Føles som” kan være beregnet forskelligt. Perioder og enheder for Yr og DMI's hjemmeside-data bygger på undersøgelser af brugen, ikke officiel dokumentation af disse endpoints. Yr bidrager kun med temperatur, vind og nedbør; DMI's tryk, skydække og “føles som” indgår ikke, da felterne ikke er tilstrækkeligt verificeret. DMI's stationsmålinger er observationer og indgår ikke i prognosegennemsnittet. TV 2 og AccuWeather indgår ikke som selvstændige prognoser.</p>
    <p class="note">I visninger med historik fremhæves den prognose, der i gennemsnit lå nærmest referenceværdierne på fælles, afsluttede timer. Sammenligningen er vejledende: en station, kommune eller reanalyse repræsenterer ikke nødvendigvis prognosens præcise sted eller tidsinterval. Gennemsnittets vægte ændres ikke.</p>
    </details>
    <details class="source-details">
      <summary>Hvor kommer vejrudsigterne fra?</summary>
      <ul>
        <li><strong>Yr direkte:</strong> <a href="https://hjelp.yr.no/hc/en-us/articles/206550539-Facts-about-Yr">Yr</a> er Norges meteorologiske instituts vejrtjeneste sammen med NRK.</li>
        <li><strong>MET Norway:</strong> Norges meteorologiske instituts separate punktprognose.</li>
        <li><strong>MET Nordic / Open-Meteo:</strong> En beslægtet model og fallback, men ikke nødvendigvis den samme prognose som Yr.</li>
        <li><strong>DWD ICON og AICON / Open-Meteo:</strong> Globale og europæiske ICON-prognoser, ICON-D2 og den maskinlæringsbaserede AICON fra Tysklands meteorologiske tjeneste. <a href="https://open-meteo.com/en/docs/dwd-api">Open-Meteo</a> leverer særskilte modelvarianter; de tælles samlet som én DWD-gruppe i gennemsnittet.</li>
        <li><strong>DMI byvejr:</strong> Byprognosen hentes direkte fra DMI.</li>
        <li><strong>DMI HARMONIE / Open-Meteo:</strong> En supplerende modelprognose, som også bruges, hvis byprognosen ikke kan hentes.</li>
        <li><strong>KNMI HARMONIE / Open-Meteo:</strong> Det nederlandske meteorologiske instituts europæiske HARMONIE-AROME-model. Den er beslægtet med andre HARMONIE-prognoser, men er ikke nødvendigvis den samme modelkørsel.</li>
        <li><strong>Met Office / Open-Meteo:</strong> Den britiske vejrtjenestes globale 10 km-model. Open-Meteo oplyser, at de åbne data er cirka fire timer forsinkede.</li>
        <li><strong>ECMWF IFS / Open-Meteo:</strong> Den globale IFS HRES-prognose og den separate 0,25° Open Data-variant fra <a href="https://www.ecmwf.int/">ECMWF</a>, bearbejdet af <a href="https://open-meteo.com/en/docs/ecmwf-api">Open-Meteo</a>, som interpolerer nogle tidspunkter og beregner visse felter. De tælles samlet som én ECMWF-gruppe.</li>
        <li><strong>Météo-France / Open-Meteo:</strong> <a href="https://open-meteo.com/en/docs/meteofrance-api">ARPEGE og AROME</a> kombineres efter dækning; uden for AROME-området bruges ARPEGE. Open-Meteo interpolerer nogle tidspunkter og beregner visse felter.</li>
        <li><strong>CHMI ALADIN / Open-Meteo:</strong> <a href="https://open-meteo.com/en/docs/chmi-api">CHMI's centraleuropæiske model</a> dækker de danske byer i appen. Den viser kun ALADIN-data, ikke ECMWF-fallback.</li>
        <li><strong>NOAA GFS / Open-Meteo:</strong> <a href="https://open-meteo.com/en/docs/gfs-api">USA's globale GFS-model</a>; Open-Meteo interpolerer nogle af de senere tidspunkter.</li>
        <li><strong>NOAA GEFS ensemble / Open-Meteo:</strong> <a href="https://open-meteo.com/en/docs/ensemble-mean-api">Gennemsnittet af det globale 0,5°-ensemble</a> når op til 35 dage frem og grupperes med NOAA GFS. Timeværdier er interpolerede; usikkerheden vokser med prognosens længde.</li>
        <li><strong>Canada GEM / Open-Meteo:</strong> <a href="https://open-meteo.com/en/docs/gem-api">Canadas globale GEM-model</a>; data i tretimers intervaller interpoleres til timer.</li>
        <li><strong>JMA GSM / Open-Meteo:</strong> <a href="https://open-meteo.com/en/docs/jma-api">Japans globale GSM-model</a>; sekstimers data interpoleres til timer, og nogle felter mangler.</li>
        <li><strong>CMA GRAPES / Open-Meteo:</strong> <a href="https://open-meteo.com/en/docs/cma-api">Kinas globale GRAPES-model</a>; native prognoser er i tretimers intervaller og Open-Meteo kan interpolere til timer. Tilgængeligheden kan variere.</li>
        {#if city.id === 'hurghada'}
          <li>MeteoSwiss ICON-CH, KNMI HARMONIE, DMI HARMONIE, ItaliaMeteo, GeoSphere Austria og CHMI ALADIN er regionale modeller uden dækning ved Hurghada og hentes derfor ikke. DMI's separate byprognose er stadig tilgængelig.</li>
        {/if}
        <li><strong>BBC Weather:</strong> Byprognosen hentes fra BBC's webtjeneste for Aarhus og Hurghada. Tjenesten er ikke et dokumenteret offentligt API og kan ændre sig. BBC vises separat, men indgår ikke i gennemsnittet: {forecastSourceStyles.bbc.averageExclusionReason}</li>
      </ul>
      <p><a href="https://vejr.tv2.dk/">TV 2</a> angiver også MET Norway som en kilde, men vi har ikke verificeret en selvstændig TV 2-prognose til sammenligning. Modellerne kan bruge fælles grunddata og er ikke nødvendigvis uafhængige.</p>
      {#if !city.bbcId}<p class="note">BBC Weather er endnu ikke verificeret for {city.name}.</p>{/if}
    </details>

    {#if charts.some((chart) => chart.graph && !chart.bbcOnly && (hasHistory || chart.key === 'precipitation'))}
      <details class="chart-details">
        <summary>Reference og datagrundlag</summary>
        {#each charts as chart (chart.key)}
          {#if chart.graph && !chart.bbcOnly && (hasHistory || chart.key === 'precipitation')}
            <h3>{chart.label}</h3>
            {#if hasHistory}
              {#each (actualHistory?.sources ?? []) as source (source.id)}
                <p class="note">{source.label}: {actualAge(source, chart.key)}.</p>
              {/each}
            {/if}
            {#if chart.key === 'precipitation'}
              <p class="note">Nedbør sammenlignes for afsluttede timer. Stationsmålinger kan forekomme med kortere mellemrum end de øvrige serier.</p>
            {/if}
            {#if chart.comparison}
              <p class="note">Tættest på {chart.comparison.reference.label}: {chart.comparison.winners.map(({ source }) => source.label).join(', ')}.
                Gennemsnitlig absolut afvigelse {chart.comparison.winners[0].error.toFixed(2)} {chart.unit} over {chart.comparison.count} fælles timer.
                Gul markering viser de sammenlignede punkter; overlappende kilder kan dele en linje.</p>
            {/if}
          {/if}
        {/each}
      </details>
    {/if}
{/snippet}
{#snippet comparisonErrors()}
    {#if hasPendingLoads || hasFetchErrors}
      <div class="fetch-status">
        {#if hasPendingLoads}<p role="status">Henter prognosedata…</p>{/if}
        {#if hasFetchErrors}<p class="notice" role="status">Fejl og datavarsler: {fetchErrorCount}. Åbn for detaljer.</p>{/if}
        <details id="forecast-fetch-details">
          <summary>Vis detaljer om hentestatus og fejl</summary>
          {#if graphHistoryLoading}<p role="status">Henter gemt grafhistorik...</p>{/if}
          {#if graphHistoryError}<p class="notice" role="status">Gemt grafhistorik kunne ikke hentes: {graphHistoryError}</p>{/if}
          {#if hasHistory && actualHistoryLoading}<p role="status">Henter faktisk vejrhistorik...</p>{/if}
          {#if hasHistory && actualHistoryError}<p class="notice" role="status">Faktisk vejrhistorik kunne ikke hentes: {actualHistoryError}</p>{/if}
          {#if hasHistory && actualHistory?.errors?.length}
            <p class="notice">Målehistorik: {actualHistory.errors.length} bemærkninger om tilgængelige data</p>
            <ul>{#each actualHistory.errors as actualError}<li>{actualError}</li>{/each}</ul>
          {/if}
          {#each historyErrors as historyError}
            <p class="notice" role="status">{historyError}</p>
          {/each}
          {#each additionalForecastErrors as forecastError}
            <p class="notice" role="status">{forecastError}</p>
          {/each}
          {#if yrError}<p class="notice" role="status">Yr-prognosen kunne ikke bruges: {yrError}</p>{/if}
          {#if metError}<p class="notice" role="status">MET Norway-prognosen kunne ikke hentes: {metError}</p>{/if}
          {#if metModelError}<p class="notice" role="status">MET Nordic / Open-Meteo kunne ikke hentes: {metModelError}</p>{/if}
          {#if iconError}<p class="notice" role="status">{iconError} Gennemsnit kræver mindst to kilder.</p>{/if}
          {#if dmiError}<p class="notice" role="status">DMI byvejr kunne ikke hentes: {dmiError}</p>{/if}
          {#if dmiModelError}<p class="notice" role="status">DMI HARMONIE / Open-Meteo kunne ikke hentes: {dmiModelError}</p>{/if}
          {#if europeanError}<p class="notice" role="status">Europæiske modeldata kunne ikke hentes: {europeanError}</p>{/if}
          {#if knmiError}<p class="notice" role="status">{knmiError}</p>{/if}
          {#if ukmoError}<p class="notice" role="status">{ukmoError}</p>{/if}
          {#if ecmwfError}<p class="notice" role="status">{ecmwfError}</p>{/if}
          {#if meteoFranceError}<p class="notice" role="status">{meteoFranceError}</p>{/if}
          {#if chmiError}<p class="notice" role="status">{chmiError}</p>{/if}
          {#if globalError}<p class="notice" role="status">Globale modeldata kunne ikke hentes: {globalError}</p>{/if}
          {#if gfsError}<p class="notice" role="status">{gfsError}</p>{/if}
          {#if ensembleError}<p class="notice" role="status">Langtidsprognosen fra NOAA GEFS kunne ikke hentes: {ensembleError}</p>{/if}
          {#if gemError}<p class="notice" role="status">{gemError}</p>{/if}
          {#if jmaError}<p class="notice" role="status">{jmaError}</p>{/if}
          {#if cmaError}<p class="notice" role="status">{cmaError}</p>{/if}
          {#if bbcError}<p class="notice" role="status">BBC Weather kunne ikke hentes: {bbcError}</p>{/if}
          {#if yrLoading}<p role="status">Henter Yr-prognose...</p>{/if}
          {#if iconLoading}<p role="status">Henter DWD ICON-prognose...</p>{/if}
          {#if dmiLoading}<p role="status">Henter DMI's byprognose...</p>{/if}
          {#if dmiModelLoading}<p role="status">Henter DMI HARMONIE fra Open-Meteo...</p>{/if}
          {#if metModelLoading}<p role="status">Henter MET Nordic fra Open-Meteo...</p>{/if}
          {#if europeanLoading}<p role="status">Henter modelprognoser fra Open-Meteo...</p>{/if}
          {#if globalLoading}<p role="status">Henter globale modelprognoser fra Open-Meteo...</p>{/if}
          {#if ensembleLoading}<p role="status">Henter NOAA GEFS ensemble...</p>{/if}
          {#if bbcLoading}<p role="status">Henter BBC Weather...</p>{/if}
        </details>
      </div>
    {:else}
      <p>Ingen fejl i modelsammenligningen.</p>
    {/if}
{/snippet}
{#if children}
  {@render children(comparisonChart, comparisonInfo, comparisonErrors)}
{:else}
  {@render comparisonChart()}
  {@render comparisonInfo()}
  {@render comparisonErrors()}
{/if}

<style>
  section { border: 1px solid #253a55; border-radius: 14px; background: #101d2f; overflow: hidden; }
  .heading { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: .5rem; padding: .9rem 1rem; border-bottom: 1px solid #253a55; }
  h2 { margin: 0; }
  .heading span, .note, .attribution, .attribution-compact { color: #b7c8dc; }
  .body { padding: 1rem; }
  .period-control { display: grid; grid-template-columns: max-content minmax(0, 1fr); align-items: center; gap: .5rem; max-width: 34rem; }
  select { width: 100%; min-width: 0; padding: .55rem; color: #eef6ff; background: #15273d; border: 1px solid #536d89; border-radius: 6px; }
  .note, .attribution { font-size: .85rem; }
  .attribution-compact { margin: 1rem 0 .4rem; padding-top: .75rem; border-top: 1px solid #253a55; font-size: .75rem; line-height: 1.5; }
  .accuracy-summary { display: flex; flex-wrap: wrap; align-items: center; gap: .35rem .65rem; margin-top: .65rem; color: #ffe294; font-size: .85rem; }
  .accuracy-star { display: grid; place-items: center; width: 1.8rem; height: 1.8rem; border-radius: 50%; background: #4b3b1a; }
  .accuracy-score { color: #d7c99d; font-variant-numeric: tabular-nums; }
  .source-details, .method-details, .attribution-details { color: #b7c8dc; font-size: .9rem; }
  .method-details, .source-details, .attribution-details, .fetch-status { margin-top: .75rem; }
  .source-details li + li { margin-top: .5rem; }
  .notice { color: #ffd78c; }
  .fetch-status { padding: .1rem .75rem; border-left: 3px solid #ffd78c; }
  .fetch-status p { margin: .4rem 0; }
  .legend-hint { color: #b7c8dc; font-size: .85rem; margin: 1rem 0 .4rem; }
  .chart-controls { display: flex; align-items: center; gap: .6rem; margin: .75rem 0; }
  .chart-controls button { min-width: 2.5rem; }
  .visibility-list { display: flex; flex-wrap: wrap; gap: .5rem 1rem; }
  .visibility-list label { display: inline-flex; gap: .3rem; align-items: center; }
  .point-detail { padding: .5rem; border-radius: 6px; background: #1b3552; }
  .time-control { display: grid; grid-template-columns: 1fr; gap: .3rem; max-width: 42rem; margin: .75rem 0; }
  .time-control input { width: 100%; accent-color: #a9d8ff; }
  .legend { display: flex; flex-wrap: wrap; align-items: center; gap: .4rem; margin: .4rem 0; }
  .legend span, .legend button { display: inline-flex; align-items: center; gap: .4rem; }
  .legend button, .reset-sources { color: #dceeff; background: #15273d; border: 1px solid #36506b; border-radius: 6px; padding: .35rem .55rem; cursor: pointer; font: inherit; font-size: .85rem; }
  .legend button.selected, .legend button.hovered { background: #294762; border-color: #b6dfff; }
  .reset-sources { margin: .2rem 0; }
  .legend .prominent { font-weight: 700; }
  .legend i { width: 1.5rem; border-top: 1.5px solid var(--line-color); opacity: .7; }
  .legend i.highlight { border-top-width: 3px; opacity: 1; }
  .legend i.actual { border-top-width: 3px; border-top-style: dashed; opacity: 1; }
  .legend i.average { border-top: 4px dashed #fff; opacity: 1; }
  figure { margin: 1.25rem 0; padding: .75rem; border: 1px solid #253a55; border-radius: 10px; background: #0c192a; }
  figcaption { font-size: 1.05rem; font-weight: 700; }
  figcaption span { font-weight: 400; color: #b7c8dc; }
  .chart-scroll, .table-scroll { overflow-x: auto; }
  .chart-scroll { margin-top: .5rem; }
  svg { display: block; width: 100%; min-width: 760px; }
  svg text { fill: #c1d0e0; font: 12px Segoe UI, sans-serif; }
  .gridline { stroke: #36506b; stroke-width: 1; }
  .gridline.vertical { opacity: .5; }
  .ensemble-spread { fill: #f5cb5c; fill-opacity: .18; pointer-events: none; }
  .muted-spread { fill-opacity: .03; }
  .model-range { fill: #65c9ff; fill-opacity: .15; pointer-events: none; }
  .large-model-range { fill: #ff9e62; fill-opacity: .32; pointer-events: none; }
  .range-marker { stroke: #65c9ff; stroke-width: 2; pointer-events: none; }
  .range-marker.large-difference { stroke: #ff9e62; stroke-width: 3; }
  .shared-crosshair { stroke: #f8f3b0; stroke-width: 1.5; stroke-dasharray: 3 3; pointer-events: none; }
  .now-line { stroke: #f9d776; stroke-dasharray: 4 4; stroke-width: 1.5; }
  .accuracy-highlight { pointer-events: none; }
  .accuracy-outline, .accuracy-line { fill: none; stroke-linecap: round; }
  .accuracy-outline { stroke: #ffd34e; stroke-width: 7; }
  .accuracy-line { stroke-width: 3; }
  .accuracy-highlight circle { stroke: #ffd34e; stroke-width: 2; opacity: 1; }
  svg .now-label { fill: #f9d776; }
  .forecast-line { fill: none; stroke-width: 1.25; opacity: .5; }
  .line-hit-area { fill: none; stroke: transparent; stroke-width: 8; pointer-events: stroke; }
  g:not(.highlight-line):not(.average-line) circle { opacity: .7; }
  .highlight-line .forecast-line { stroke-width: 2.75; opacity: 1; }
  .actual-line .forecast-line { stroke-width: 2.75; stroke-dasharray: 4 3; opacity: 1; }
  .selected-line .forecast-line { stroke-width: 3; opacity: 1; }
  .selected-line circle { opacity: 1 !important; }
  .muted-line { opacity: .1; }
  .average-line .forecast-line, .average-outline { fill: none; stroke-dasharray: 8 5; stroke-linecap: round; }
  .average-line .forecast-line { stroke-width: 4; opacity: 1; }
  .average-outline { stroke: #07111f; stroke-width: 7; }
  details { margin-top: .4rem; }
  summary { cursor: pointer; color: #a9d8ff; }
  summary:focus-visible, select:focus-visible, button:focus-visible, a:focus-visible, .chart-scroll:focus-visible { outline: 2px solid #a9d8ff; outline-offset: 3px; }
  table { border-collapse: collapse; width: 100%; margin-top: .5rem; text-align: left; }
  th, td { padding: .4rem .7rem; border-bottom: 1px solid #253a55; white-space: nowrap; }
  th { font-weight: 600; }
  a { color: #a9d8ff; }
  @media (max-width: 520px) {
    .body { padding: .75rem; }
    .period-control { grid-template-columns: 1fr; gap: .3rem; }
    .heading { align-items: flex-start; }
    figure { margin: .85rem 0; padding: .5rem; }
    .legend { gap: .55rem .8rem; }
  }
</style>
