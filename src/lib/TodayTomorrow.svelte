<script>
  import { tick } from 'svelte';
  import { isChartTap } from './chart-interaction.js';
  import { forecastSourceStyles } from './forecast-comparison.js';
  import { buildHourlyOverview, mergeHistoricalForecasts } from './hourly-overview.js';
  import { makeTodayTomorrowChart } from './today-tomorrow.js';

  let { city, sources, climate, climateLoading, climateError, forecastLoading, forecastErrors,
    historicalForecast = [], historicalLoading, historicalError, onchartkeydown } = $props();
  let chartRegion = $state();
  let chartHeight = $state(0);
  let chartZoom = $state(1);
  let selectedHour = $state(null);
  let chartPointerStart = null;
  let positioned = false;
  let overview = $derived(buildHourlyOverview(sources, climate, Date.now(), city.timeZone));
  let pastPoints = $derived(mergeHistoricalForecasts(overview.actual, historicalForecast));
  let points = $derived([...pastPoints, ...overview.forecast]);
  let chart = $derived(points.length ? makeTodayTomorrowChart(points, city.timeZone) : null);
  const number = (value) => Number.isFinite(value) ? value.toFixed(1) : '–';
  const dateTime = (time) => new Date(time).toLocaleString('da-DK', {
    timeZone: city.timeZone ?? 'Europe/Copenhagen', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit'
  });
  const difference = (forecast, actual) => Number.isFinite(forecast) && Number.isFinite(actual)
    ? `${forecast - actual > 0 ? '+' : ''}${(forecast - actual).toFixed(1)}` : '–';
  const averageGroupLabels = {
    'met-norway': 'MET Norway', dwd: 'DWD', 'uwc-west': 'UWC-West',
    'met-office': 'Met Office', ecmwf: 'ECMWF', meteofrance: 'Météo-France',
    chmi: 'CHMI', noaa: 'NOAA', canada: 'Canada', jma: 'JMA'
  };
  function sourceText(point, key) {
    const contribution = point.contributors?.[key];
    if (!contribution?.count) return '';
    if (contribution.count > 1) return `gns. ${contribution.count} leverandørgrupper`;
    if (contribution.modelCount > 1) {
      return `gns. ${contribution.modelCount} modeller fra ${averageGroupLabels[contribution.group] ?? contribution.group}`;
    }
    return forecastSourceStyles[contribution.source]?.label ??
      sources.find((source) => source.id === contribution.source)?.label ?? contribution.source;
  }
  function savedSources(point) {
    return (point.sourceTimes ?? []).map(({ source, savedAt }) => {
      const label = forecastSourceStyles[source]?.label ?? sources.find((item) => item.id === source)?.label ?? source;
      return `${label}: ${dateTime(savedAt)}`;
    }).join('; ');
  }
  function historicalNote(time) {
    const point = pastPoints.find((item) => item.time === time);
    if (!point?.historical) return '';
    const saved = savedSources(point.historical);
    return ` · ${sourceText(point.historical, 'temperature')} · afvigelse ${difference(point.historical.temperature, point.temperature)} °C${saved ? ` · gemt ${saved}` : ''}`;
  }
  function showCurrentHour() {
    const firstForecast = overview.forecast[0];
    if (!firstForecast || !chart || !chartRegion?.clientWidth) return;
    const first = Date.parse(points[0].time);
    const last = Date.parse(points.at(-1).time);
    const time = Date.parse(firstForecast.time);
    const x = first === last ? (chart.left + chart.right) / 2
      : chart.left + (time - first) * (chart.right - chart.left) / (last - first);
    const svg = chartRegion.querySelector('svg');
    chartRegion.scrollLeft = Math.max(0, x * svg.clientWidth / chart.width - chartRegion.clientWidth * 0.2);
  }
  function selectHour(event) {
    const tapped = isChartTap(chartPointerStart, event);
    chartPointerStart = null;
    if (!tapped || !chart || !points.length) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const x = (event.clientX - bounds.left) * chart.width / bounds.width;
    const first = Date.parse(points[0].time);
    const last = Date.parse(points.at(-1).time);
    let nearest = null;
    let distance = 24;
    for (const point of points) {
      const time = Date.parse(point.time);
      const pointX = first === last ? (chart.left + chart.right) / 2
        : chart.left + (time - first) * (chart.right - chart.left) / (last - first);
      const candidate = Math.abs(pointX - x) * bounds.width / chart.width;
      if (candidate <= distance) { nearest = point; distance = candidate; }
    }
    if (!nearest) return;
    const values = [
      Number.isFinite(nearest.temperature) && `temperatur ${number(nearest.temperature)} °C`,
      Number.isFinite(nearest.apparentTemperature) && `føles som ${number(nearest.apparentTemperature)} °C`,
      Number.isFinite(nearest.precipitation) && `nedbør ${number(nearest.precipitation)} mm`,
      Number.isFinite(nearest.windSpeed) && `vind ${number(nearest.windSpeed)} m/s`,
      Number.isFinite(nearest.windGust) && `vindstød (MET) ${number(nearest.windGust)} m/s`,
      Number.isFinite(nearest.cloudCover) && `skydække ${number(nearest.cloudCover)} %`,
      Number.isFinite(nearest.precipitationProbability) && `nedbørsrisiko (MET) ${number(nearest.precipitationProbability)} %`
    ].filter(Boolean);
    selectedHour = `${dateTime(nearest.time)} · ${nearest.actualMissing ? 'Kommuneværdi mangler' : nearest.kind === 'actual' ? 'Kommuneværdi' : 'Prognose'}: ${values.length ? values.join(' · ') : 'Ingen tilgængelige værdier'}`;
  }
  $effect(() => {
    if (!positioned && !forecastLoading && !climateLoading && !historicalLoading && overview.forecast.length) {
      positioned = true;
      tick().then(showCurrentHour);
    }
  });
</script>

<section aria-labelledby="hourly-title">
  <div class="heading">
    <h2 id="hourly-title">Time for time – {city.name}</h2>
    <span>I dag og i morgen</span>
  </div>
  <div class="body">
    <p>Et hurtigt overblik for i dag og i morgen. <a href="#comparison-title">Sammenlign modeller og historik</a>.</p>
    <details class="explanation">
      <summary>Sådan beregnes oversigten</summary>
    <p>Vejret tidligere i dag og prognosen resten af i dag og i morgen, i lokal tid. Prognosen er et simpelt gennemsnit af de tilgængelige kilder, efter samme regler som sammenligningen nedenfor.</p>
    {#if city.bbcId}<p class="note">BBC vises separat i sammenligningen, men indgår ikke i gennemsnittet. {forecastSourceStyles.bbc.averageExclusionReason}</p>{/if}
    {#if city.coverage?.dmi !== false}<p class="note">Tidligere vejr er DMI's beregnede kommuneværdier{climate?.municipality?.name ? ` for ${climate.municipality.name} Kommune` : ''}: temperatur og vind er timegennemsnit, og nedbøren gælder timen fra det viste tidspunkt. De er ikke punktmålinger og kan blive revideret. Prognosens nedbør gælder også den efterfølgende time.</p>{/if}
    {#if city.coverage?.dmi !== false}<p class="note">Gemt prognose er den seneste prognose pr. kilde, der var gemt før timen begyndte. Den beregnes med samme gennemsnitsregler som den aktuelle prognose. Tynde linjer viser de enkelte gemte kilder for temperatur og vind. Afvigelsen er prognose minus kommuneværdi; prognosens punktværdi og kommunens arealværdi er ikke direkte sammenlignelige.</p>{/if}
    <p class="note">Hvor kun én kilde har en værdi, vises den som enkeltkilde i stedet for et gennemsnit. Vindstød og nedbørsrisiko kommer kun fra MET Norway. Manglende værdier er ikke nul.</p>
    </details>
    {#if forecastLoading || climateLoading}
      <p role="status">Henter de resterende vejrdata...</p>
    {/if}
    {#if historicalLoading}
      <p role="status">Henter gemte prognoser...</p>
    {:else if historicalError}
      <p class="notice" role="status">Gemte prognoser kunne ikke hentes: {historicalError}</p>
    {:else if !historicalForecast.length}
      <p class="note">Ingen gemte prognoser fra før dagens afsluttede timer er tilgængelige endnu.</p>
    {/if}
    {#if forecastErrors?.length}
      <p class="notice" role="status">Nogle prognoser mangler ({forecastErrors.length}). <a href="#errors-title">Se fejl nederst på siden</a>.</p>
    {/if}
    {#if climateError || climate?.error}
      <p class="notice" role="status">Tidligere kommuneværdier er ikke tilgængelige: {climateError ?? climate.error}</p>
    {:else if climate?.mean_temp?.error || climate?.acc_precip?.error || climate?.mean_wind_speed?.error}
      <p class="notice" role="status">Nogle tidligere kommuneværdier mangler: {[climate?.mean_temp?.error, climate?.acc_precip?.error, climate?.mean_wind_speed?.error].filter(Boolean).join('; ')}.</p>
    {:else if city.coverage?.dmi !== false && !climateLoading && !overview.actual.length}
      <p class="note">Ingen afsluttede kommuneværdier for tidligere i dag er tilgængelige endnu.</p>
    {/if}
    {#if !overview.forecast.length && !forecastLoading}
      <p class="notice" role="status">Ingen timeprognose er tilgængelig.</p>
    {/if}
    {#if chart}
      <div class="combined-chart">
      <div class="legend" aria-label="Oversigtens signaturforklaring">
        <span><i class="temperature"></i>Temperatur °C</span>
        {#if chart.apparentTemperature.markers.length}<span><i class="apparent"></i>Føles som °C</span>{/if}
        {#if overview.actual.length}<span><i class="temperature actual"></i>Temperatur, kommuneværdi °C</span>{/if}
        {#if chart.historicalTemperature.markers.length}<span><i class="historical-temperature"></i>Temperatur, gemt prognose °C</span>{/if}
        <span><i class="rain"></i>Nedbør, prognose mm</span>
        {#if overview.actual.some((point) => Number.isFinite(point.precipitation))}<span><i class="rain actual-rain"></i>Nedbør, kommuneværdi mm</span>{/if}
        {#if chart.rain.some((bar) => bar.kind === 'historical')}<span><i class="historical-rain"></i>Nedbør, gemt prognose mm</span>{/if}
        <span><i class="wind"></i>Vind, prognose m/s</span>
        {#if chart.actualWind.markers.length}<span><i class="wind actual"></i>Vind, kommuneværdi m/s</span>{/if}
        {#if chart.historicalWind.markers.length}<span><i class="historical-wind"></i>Vind, gemt prognose m/s</span>{/if}
        {#if chart.gust.markers.length}<span><i class="gust"></i>Vindstød, MET Norway m/s</span>{/if}
        {#if chart.cloudCover.length}<span><i class="cell cloud-cell"></i>Skydække</span>{/if}
        {#if chart.precipitationProbability.length}<span><i class="cell risk-cell"></i>Nedbørsrisiko (MET)</span>{/if}
        {#if chart.historicalSources.length}
          <span title={chart.historicalSources.map((source) => forecastSourceStyles[source.id]?.label ?? source.id).join(', ')}><i class="historical-source-legend"></i>Enkelte kilder, gemt ({chart.historicalSources.length})</span>
        {/if}
      </div>
      <div class="chart-frame">
        <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions Enable keyboard scrolling in the chart region. -->
        <div class="chart-scroll" bind:this={chartRegion} bind:clientHeight={chartHeight} role="region" aria-label="Timegraf: rul vandret for flere timer" tabindex="0" onkeydown={onchartkeydown}>
          <!-- svelte-ignore a11y_no_noninteractive_element_interactions Touch selection supplements the accessible data table. -->
          <svg viewBox={`0 0 ${chart.width} 400`} preserveAspectRatio="none" style={`--chart-width: ${chart.width * chartZoom}px; height: 400px`} role="img" aria-label={`Tidligere kommuneværdier, gemte prognoser og timeprognose for ${city.name}`} onpointerdown={(event) => chartPointerStart = { pointerId: event.pointerId, clientX: event.clientX, clientY: event.clientY }} onpointercancel={() => chartPointerStart = null} onpointerup={selectHour}>
          {#each chart.days as day}
            <text x={day.x} y="18" class="day">{day.label}</text>
          {/each}
          {#each chart.times as tick}
            <line x1={tick.x} y1="50" x2={tick.x} y2="375" class="vertical" />
            <text x={tick.x} y="40" text-anchor="middle">{tick.label}</text>
          {/each}
          {#if chart.now !== null}
            <line x1={chart.now} y1="46" x2={chart.now} y2="380" class="now-line" />
            <text x={chart.now} y="394" text-anchor="middle" class="now-label">Nu</text>
          {/if}
          {#each [55, 125, 195] as y}
            <line x1={chart.left} y1={y} x2={chart.right} y2={y} class="gridline" />
          {/each}
          {#each chart.rain as bar}
            <rect x={bar.x - 6} y={bar.y} width="12" height={bar.height} class={{ 'rain-bar': true, 'actual-bar': bar.kind === 'actual', 'historical-bar': bar.kind === 'historical' }}>
              <title>{bar.kind === 'actual' ? 'Kommuneværdi' : bar.kind === 'historical' ? 'Gemt prognose' : 'Prognose'} {dateTime(bar.time)}: {number(bar.value)} mm næste time</title>
            </rect>
          {/each}
          {#each chart.historicalSources as source}
            <path d={source.temperature.path} class="historical-source-line" style={`stroke: ${forecastSourceStyles[source.id]?.color ?? '#dceeff'}`} />
            {#each source.temperature.markers as point}
              <circle cx={point.x} cy={point.y} r="1.5" style={`fill: ${forecastSourceStyles[source.id]?.color ?? '#dceeff'}`}>
                <title>{dateTime(point.time)}: {forecastSourceStyles[source.id]?.label ?? source.id}, gemt prognose {number(point.value)} °C</title>
              </circle>
            {/each}
          {/each}
          <path d={chart.actualTemperature.path} class="temperature-line actual-line" />
          <path d={chart.historicalTemperature.path} class="historical-temperature-line" />
          <path d={chart.forecastTemperature.path} class="temperature-line" />
          {#each chart.actualTemperature.markers as point}
            <circle cx={point.x} cy={point.y} r="2.5" class="temperature-marker">
              <title>{dateTime(point.time)}: kommuneværdi {number(point.value)} °C, middel for timen</title>
            </circle>
          {/each}
          {#each chart.historicalTemperature.markers as point}
            <circle cx={point.x} cy={point.y} r="3" class="historical-temperature-marker">
              <title>{dateTime(point.time)}: gemt prognose {number(point.value)} °C{historicalNote(point.time)}</title>
            </circle>
          {/each}
          <path d={chart.apparentTemperature.path} class="apparent-line" />
          {#each chart.apparentTemperature.markers as point}
            <circle cx={point.x} cy={point.y} r="1.8" class="apparent-marker">
              <title>{dateTime(point.time)}: føles som {number(point.value)} °C</title>
            </circle>
          {/each}
          {#each chart.forecastTemperature.markers as point}
            <circle cx={point.x} cy={point.y} r="2.5" class="temperature-marker">
              <title>{dateTime(point.time)}: prognose {number(point.value)} °C</title>
            </circle>
          {/each}
          {#if !chart.hasTemperature}<text x={chart.left} y="80">Temperatur er ikke tilgængelig</text>{/if}
          {#if !chart.hasRain}<text x={chart.right} y="80" text-anchor="end">Nedbør er ikke tilgængelig</text>{/if}
          {#if chart.cloudCover.length}<text x="4" y="212" class="strip-label">Skyer</text>{/if}
          {#each chart.cloudCover as cell}
            <rect x={cell.x - chart.cellWidth / 2} y="203" width={chart.cellWidth} height="12" rx="2" class="cloud-cell" style={`opacity: ${0.12 + cell.value / 100 * 0.88}`}>
              <title>{dateTime(cell.time)}: skydække {number(cell.value)} %</title>
            </rect>
          {/each}
          {#if chart.precipitationProbability.length}<text x="4" y="229" class="strip-label">Risiko</text>{/if}
          {#each chart.precipitationProbability as cell}
            <rect x={cell.x - chart.cellWidth / 2} y="220" width={chart.cellWidth} height="12" rx="2" class="risk-cell" style={`opacity: ${0.08 + cell.value / 100 * 0.92}`}>
              <title>{dateTime(cell.time)}: nedbørsrisiko (MET) {number(cell.value)} %</title>
            </rect>
          {/each}
          <text x={chart.left} y="255" class="axis-title">Vind (m/s)</text>
          {#each [270, 322.5, 375] as y}
            <line x1={chart.left} y1={y} x2={chart.right} y2={y} class="gridline" />
          {/each}
          {#each chart.historicalSources as source}
            <path d={source.wind.path} class="historical-source-line" style={`stroke: ${forecastSourceStyles[source.id]?.color ?? '#dceeff'}`} />
            {#each source.wind.markers as point}
              <circle cx={point.x} cy={point.y} r="1.5" style={`fill: ${forecastSourceStyles[source.id]?.color ?? '#dceeff'}`}>
                <title>{dateTime(point.time)}: {forecastSourceStyles[source.id]?.label ?? source.id}, gemt prognose vind {number(point.value)} m/s</title>
              </circle>
            {/each}
          {/each}
          <path d={chart.actualWind.path} class="wind-line actual-line" />
          <path d={chart.historicalWind.path} class="historical-wind-line" />
          <path d={chart.forecastWind.path} class="wind-line" />
          <path d={chart.gust.path} class="gust-line" />
          {#each chart.actualWind.markers as point}
            <circle cx={point.x} cy={point.y} r="2.5" class="wind-marker">
              <title>{dateTime(point.time)}: kommuneværdi {number(point.value)} m/s, middel for timen</title>
            </circle>
          {/each}
          {#each chart.historicalWind.markers as point}
            <circle cx={point.x} cy={point.y} r="3" class="historical-wind-marker">
              <title>{dateTime(point.time)}: gemt prognose vind {number(point.value)} m/s</title>
            </circle>
          {/each}
          {#each chart.forecastWind.markers as point}
            <circle cx={point.x} cy={point.y} r="2.5" class="wind-marker">
              <title>{dateTime(point.time)}: prognose vind {number(point.value)} m/s</title>
            </circle>
          {/each}
          {#each chart.gust.markers as point}
            <circle cx={point.x} cy={point.y} r="2" class="gust-marker">
              <title>{dateTime(point.time)}: vindstød fra MET Norway {number(point.value)} m/s</title>
            </circle>
          {/each}
          {#if !chart.hasWind}<text x={chart.left} y="300">Vind er ikke tilgængelig</text>{/if}
          </svg>
        </div>
        <div class="axis-labels" style:height={`${chartHeight}px`} aria-hidden="true">
          {#each [55, 125, 195] as y, index}
            {#if chart.hasTemperature}<span class="axis-left" style={`top:${y / 400 * 100}%`}>{number(chart.temperatureTicks[index])}°</span>{/if}
            {#if chart.hasRain}<span class="axis-right" style={`top:${y / 400 * 100}%`}>{number(chart.rainTicks[index])}</span>{/if}
          {/each}
          {#each [270, 322.5, 375] as y, index}
            {#if chart.hasWind}<span class="axis-left" style={`top:${y / 400 * 100}%`}>{number(chart.windTicks[index])}</span>{/if}
          {/each}
        </div>
      </div>
      </div>
      {#if selectedHour}<p class="point-detail" role="status">{selectedHour}</p>{/if}
      <div class="hourly-controls">
        <p>Rul vandret for flere timer · tryk på en time for detaljer.</p>
        <button type="button" aria-label="Zoom ud i timegrafen" disabled={chartZoom === 1} onclick={() => chartZoom = Math.max(1, chartZoom - .5)}>−</button>
        <span>Grafzoom {chartZoom}×</span>
        <button type="button" aria-label="Zoom ind i timegrafen" disabled={chartZoom === 3} onclick={() => chartZoom = Math.min(3, chartZoom + .5)}>+</button>
        <button type="button" onclick={showCurrentHour} disabled={!overview.forecast.length}>Gå til nu</button>
      </div>
      <details>
        <summary>Vis oversigten som tabel</summary>
        <div class="table-scroll">
          <table>
            <thead><tr><th>Tidspunkt</th><th>Type</th><th>Temperatur °C</th><th>Nedbør mm</th><th>Vind m/s</th><th>Vindstød, MET m/s</th></tr></thead>
            <tbody>
              {#each points as point (`${point.kind}-${point.time}`)}
                <tr>
                  <th scope="row"><time datetime={point.time}>{dateTime(point.time)}</time></th>
                  <td>{point.actualMissing ? 'Kommuneværdi mangler' : point.kind === 'actual' ? 'Kommuneværdi' : 'Prognose'}</td>
                  <td>{number(point.temperature)} {point.kind === 'forecast' ? sourceText(point, 'temperature') : ''}</td>
                  <td>{number(point.precipitation)} {point.kind === 'forecast' ? sourceText(point, 'precipitation') : ''}</td>
                  <td>{number(point.windSpeed)} {point.kind === 'forecast' ? sourceText(point, 'windSpeed') : ''}</td>
                  <td>{number(point.windGust)}</td>
                </tr>
                {#if point.historical}
                  <tr>
                    <th scope="row"><time datetime={point.time}>{dateTime(point.time)}</time></th>
                    <td>Gemt prognose</td>
                    <td>{number(point.historical.temperature)} {sourceText(point.historical, 'temperature')}</td>
                    <td>{number(point.historical.precipitation)} {sourceText(point.historical, 'precipitation')}</td>
                    <td>{number(point.historical.windSpeed)} {sourceText(point.historical, 'windSpeed')}</td>
                    <td>–</td>
                  </tr>
                {/if}
              {/each}
            </tbody>
          </table>
        </div>
      </details>
    {/if}
    <p class="note">Kommuneværdier: <a href="https://www.dmi.dk/friedata/dokumentation/climate-data">DMI klimadata</a>. Prognoser: <a href="https://www.yr.no/">Yr</a>, <a href="https://api.met.no/">MET Norway</a>, <a href="https://www.dmi.dk/">DMI</a>, DWD, <a href="https://www.knmi.nl/">KNMI</a> og <a href="https://www.metoffice.gov.uk/">Met Office</a>; modeller leveres af <a href="https://open-meteo.com/">Open-Meteo</a>. Data er bearbejdet. MET Norway, KNMI og Open-Meteo: <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>. Powered by Met Office data: <a href="https://creativecommons.org/licenses/by-sa/4.0/">CC BY-SA 4.0</a>; bearbejdelser baseret på Met Office-data skal deles på samme eller kompatible vilkår.</p>
    {#if city.bbcId}<p class="note">Prognose fra <a href={`https://www.bbc.com/weather/${city.bbcId}`}>BBC Weather</a>.</p>{/if}
  </div>
</section>

<style>
  section { border: 1px solid #253a55; border-radius: 14px; background: #101d2f; overflow: hidden; }
  .heading { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: .5rem; padding: .9rem 1rem; border-bottom: 1px solid #253a55; }
  h2 { margin: 0; }
  .heading span, .note { color: #b7c8dc; }
  .body { padding: 1rem; }
  .explanation, .combined-chart { margin: .75rem 0; }
  .combined-chart { border: 1px solid #36506b; border-radius: 8px; padding: .7rem; }
  .note { font-size: .85rem; }
  .notice { color: #ffd78c; }
  .legend { display: flex; flex-wrap: wrap; gap: 1rem; margin: 1rem 0; }
  .legend span { display: inline-flex; align-items: center; gap: .4rem; }
  .legend i { width: 1.5rem; border-top: 3px solid; }
  .legend .temperature { border-color: #ff847b; }
  .legend .actual { border-top-style: dashed; }
  .legend .historical-temperature { border-color: #ffde8a; border-top-style: dotted; }
  .legend .rain { border-color: #51b8ff; }
  .legend .actual-rain { border-color: #a6d9fc; }
  .legend .historical-rain { border-color: #77f2cf; }
  .legend .wind { border-color: #b99aff; }
  .legend .historical-wind { border-color: #f0c2ff; border-top-style: dotted; }
  .legend .historical-source-legend { border-top-width: 1px; border-image: linear-gradient(90deg, #ff847b, #ffde8a, #77f2cf, #b99aff) 1; }
  .legend .gust { border-color: #e6a1ff; border-top-style: dashed; }
  .chart-frame { position: relative; }
  .chart-scroll, .table-scroll { overflow-x: auto; }
  .axis-labels { position: absolute; top: 0; left: 0; right: 0; pointer-events: none; font-size: 12px; color: #c1d0e0; }
  .axis-labels span { position: absolute; transform: translateY(-50%); background: #0c192a; padding: 2px 4px; }
  .axis-left { left: 0; }
  .axis-right { right: 0; }
  svg { display: block; width: 100%; min-width: var(--chart-width); border-radius: 10px; background: #0c192a; }
  svg text { fill: #c1d0e0; font: 12px Segoe UI, sans-serif; }
  svg .day, svg .axis-title { fill: #edf5ff; font-weight: 700; }
  .gridline, .vertical { stroke: #36506b; stroke-width: 1; }
  .vertical { opacity: .45; }
  .rain-bar { fill: #51b8ff; opacity: .55; }
  .actual-bar { fill: #a6d9fc; opacity: .85; }
  .historical-bar { fill: #77f2cf; opacity: .9; }
  .temperature-line, .wind-line, .gust-line { fill: none; stroke-width: 2.5; stroke-linejoin: round; }
  .temperature-line { stroke: #ff847b; }
  .actual-line { stroke-dasharray: 6 4; }
  .temperature-marker { fill: #ff847b; }
  .historical-temperature-line, .historical-wind-line { fill: none; stroke-width: 2.5; stroke-dasharray: 2 4; stroke-linejoin: round; }
  .historical-source-line { fill: none; stroke-width: 1; opacity: .8; }
  .historical-temperature-line { stroke: #ffde8a; }
  .historical-temperature-marker { fill: #ffde8a; }
  .wind-line { stroke: #b99aff; }
  .wind-marker { fill: #b99aff; }
  .historical-wind-line { stroke: #f0c2ff; }
  .historical-wind-marker { fill: #f0c2ff; }
  .gust-line { stroke: #e6a1ff; stroke-dasharray: 6 4; }
  .gust-marker { fill: #e6a1ff; }
  .apparent-line { fill: none; stroke: #ffb38a; stroke-width: 1.5; stroke-dasharray: 3 3; }
  .apparent-marker { fill: #ffb38a; }
  .legend .apparent { border-color: #ffb38a; border-top-style: dashed; border-top-width: 2px; }
  .legend .cell { width: 1rem; height: .8rem; border: 0; border-radius: 2px; }
  .cloud-cell, .legend .cloud-cell { fill: #c9d6e3; background: #c9d6e3; }
  .risk-cell, .legend .risk-cell { fill: #2f9bff; background: #2f9bff; }
  svg .strip-label { font-size: 10px; fill: #9fb3c8; }
  .now-line { stroke: #ffe066; stroke-width: 1.5; stroke-dasharray: 4 3; }
  svg .now-label { fill: #ffe066; font-weight: 700; }
  .hourly-controls { display: flex; justify-content: space-between; align-items: center; gap: .5rem; flex-wrap: wrap; }
  .hourly-controls p { color: #b7c8dc; font-size: .85rem; margin: .4rem 0; }
  .point-detail { padding: .5rem; border-radius: 6px; background: #1b3552; }
  button { color: #dceeff; background: #1b3552; border: 1px solid #36506b; border-radius: 6px; padding: .4rem .7rem; cursor: pointer; }
  summary { cursor: pointer; color: #a9d8ff; }
  table { border-collapse: collapse; width: 100%; margin-top: .5rem; text-align: left; }
  th, td { padding: .4rem .7rem; border-bottom: 1px solid #253a55; white-space: nowrap; }
  th { font-weight: 600; }
  a { color: #a9d8ff; }
</style>
