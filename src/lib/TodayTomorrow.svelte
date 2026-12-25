<script>
  import { tick } from 'svelte';
  import { forecastSourceStyles } from './forecast-comparison.js';
  import { buildHourlyOverview, mergeHistoricalForecasts } from './hourly-overview.js';
  import { makeTodayTomorrowChart } from './today-tomorrow.js';

  let { city, sources, climate, climateLoading, climateError, forecastLoading, forecastErrors,
    historicalForecast = [], historicalLoading, historicalError, onchartkeydown } = $props();
  let showDetails = $state(false);
  let chartRegion = $state();
  let chartHeight = $state(0);
  let cardsRegion = $state();
  let positioned = false;
  let overview = $derived(buildHourlyOverview(sources, climate, Date.now(), city.timeZone));
  let pastPoints = $derived(mergeHistoricalForecasts(overview.actual, historicalForecast));
  let points = $derived([...pastPoints, ...overview.forecast]);
  let chart = $derived(points.length ? makeTodayTomorrowChart(points, city.timeZone) : null);
  const number = (value) => Number.isFinite(value) ? value.toFixed(1) : '–';
  const dateTime = (time) => new Date(time).toLocaleString('da-DK', {
    timeZone: city.timeZone ?? 'Europe/Copenhagen', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit'
  });
  const hour = (time) => new Date(time).toLocaleString('da-DK', {
    timeZone: city.timeZone ?? 'Europe/Copenhagen', weekday: 'short', hour: '2-digit', minute: '2-digit'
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
  function showCurrentHour() {
    const firstForecast = overview.forecast[0];
    if (!firstForecast || !cardsRegion) return;
    if (chart && chartRegion?.clientWidth) {
      const first = Date.parse(points[0].time);
      const last = Date.parse(points.at(-1).time);
      const time = Date.parse(firstForecast.time);
      const x = first === last ? (chart.left + chart.right) / 2
        : chart.left + (time - first) * (chart.right - chart.left) / (last - first);
      const svg = chartRegion.querySelector('svg');
      chartRegion.scrollLeft = Math.max(0, x * svg.clientWidth / chart.width - chartRegion.clientWidth * 0.2);
    }
    const card = cardsRegion.querySelector('.forecast-item:not(.observed)');
    if (card) cardsRegion.scrollLeft += card.getBoundingClientRect().left - cardsRegion.getBoundingClientRect().left;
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
      <details class="notice">
        <summary><span role="status">Nogle prognoser mangler ({forecastErrors.length})</span></summary>
        <ul>{#each forecastErrors as forecastError}<li>{forecastError}</li>{/each}</ul>
      </details>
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
      <details class="combined-chart" ontoggle={(event) => { if (event.currentTarget.open) tick().then(showCurrentHour); }}>
        <summary>Vis samlet graf for temperatur, nedbør og vind</summary>
      <div class="legend" aria-label="Oversigtens signaturforklaring">
        <span><i class="temperature"></i>Temperatur, prognose °C</span>
        {#if overview.actual.length}<span><i class="temperature actual"></i>Temperatur, kommuneværdi °C</span>{/if}
        {#if chart.historicalTemperature.markers.length}<span><i class="historical-temperature"></i>Temperatur, gemt prognose °C</span>{/if}
        <span><i class="rain"></i>Nedbør, prognose mm</span>
        {#if overview.actual.some((point) => Number.isFinite(point.precipitation))}<span><i class="rain actual-rain"></i>Nedbør, kommuneværdi mm</span>{/if}
        {#if chart.rain.some((bar) => bar.kind === 'historical')}<span><i class="historical-rain"></i>Nedbør, gemt prognose mm</span>{/if}
        <span><i class="wind"></i>Vind, prognose m/s</span>
        {#if chart.actualWind.markers.length}<span><i class="wind actual"></i>Vind, kommuneværdi m/s</span>{/if}
        {#if chart.historicalWind.markers.length}<span><i class="historical-wind"></i>Vind, gemt prognose m/s</span>{/if}
        {#if chart.gust.markers.length}<span><i class="gust"></i>Vindstød, MET Norway m/s</span>{/if}
        {#each chart.historicalSources as source}
          <span><i class="historical-source-legend" style={`border-color: ${forecastSourceStyles[source.id]?.color ?? '#dceeff'}`}></i>{forecastSourceStyles[source.id]?.label ?? source.id}, gemt</span>
        {/each}
      </div>
      <div class="chart-frame">
        <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions Enable keyboard scrolling in the chart region. -->
        <div class="chart-scroll" bind:this={chartRegion} bind:clientHeight={chartHeight} role="region" aria-label="Timegraf: rul vandret for flere timer" tabindex="0" onkeydown={onchartkeydown}>
          <svg viewBox={`0 0 ${chart.width} 370`} style={`--chart-width: ${chart.width}px`} role="img" aria-label={`Tidligere kommuneværdier, gemte prognoser og timeprognose for ${city.name}`}>
          {#each chart.days as day}
            <text x={day.x} y="18" class="day">{day.label}</text>
          {/each}
          {#each chart.times as tick}
            <line x1={tick.x} y1="50" x2={tick.x} y2="345" class="vertical" />
            <text x={tick.x} y="40" text-anchor="middle">{tick.label}</text>
          {/each}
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
              <title>{dateTime(point.time)}: gemt prognose {number(point.value)} °C</title>
            </circle>
          {/each}
          {#each chart.forecastTemperature.markers as point}
            <circle cx={point.x} cy={point.y} r="2.5" class="temperature-marker">
              <title>{dateTime(point.time)}: prognose {number(point.value)} °C</title>
            </circle>
          {/each}
          {#if !chart.hasTemperature}<text x={chart.left} y="80">Temperatur er ikke tilgængelig</text>{/if}
          {#if !chart.hasRain}<text x={chart.right} y="80" text-anchor="end">Nedbør er ikke tilgængelig</text>{/if}
          <text x={chart.left} y="225" class="axis-title">Vind (m/s)</text>
          {#each [240, 292.5, 345] as y}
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
          {#if !chart.hasWind}<text x={chart.left} y="270">Vind er ikke tilgængelig</text>{/if}
          </svg>
        </div>
        <div class="axis-labels" style:height={`${chartHeight}px`} aria-hidden="true">
          {#each [55, 125, 195] as y, index}
            {#if chart.hasTemperature}<span class="axis-left" style={`top:${y / 370 * 100}%`}>{number(chart.temperatureTicks[index])}°</span>{/if}
            {#if chart.hasRain}<span class="axis-right" style={`top:${y / 370 * 100}%`}>{number(chart.rainTicks[index])}</span>{/if}
          {/each}
          {#each [240, 292.5, 345] as y, index}
            {#if chart.hasWind}<span class="axis-left" style={`top:${y / 370 * 100}%`}>{number(chart.windTicks[index])}</span>{/if}
          {/each}
        </div>
      </div>
      </details>
      <div class="hourly-controls">
        <p>Rul vandret for at se alle tidspunkter.</p>
        <button type="button" onclick={showCurrentHour} disabled={!overview.forecast.length}>Gå til nu</button>
        <button type="button" aria-expanded={showDetails} aria-controls="hourly-cards" onclick={() => showDetails = !showDetails}>
          {showDetails ? 'Skjul detaljer' : 'Vis flere detaljer'}
        </button>
      </div>
      <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions Enable keyboard scrolling in the forecast region. -->
      <div class="forecast" id="hourly-cards" bind:this={cardsRegion} role="region" aria-label="Timeværdier: rul vandret for flere tidspunkter" tabindex="0" onkeydown={onchartkeydown}>
        {#each points as item (`${item.kind}-${item.time}`)}
          <article class={{ 'forecast-item': true, observed: item.kind === 'actual' }}>
            <time datetime={item.time}>{hour(item.time)}</time>
            <span class="kind">{item.actualMissing ? 'Kommuneværdi mangler' : item.kind === 'actual' ? 'Kommuneværdi' : 'Prognose'}</span>
            <strong>{number(item.temperature)} °C</strong>
            {#if item.kind === 'forecast' && item.contributors?.temperature?.count}<small>{sourceText(item, 'temperature')}</small>{/if}
            <span>Nedbør {number(item.precipitation)} mm</span>
            {#if item.kind === 'actual'}<span>Vind {number(item.windSpeed)} m/s</span>{/if}
            {#if item.kind === 'forecast'}
              {#if item.contributors?.precipitation?.count}<small>{sourceText(item, 'precipitation')}</small>{/if}
              <span>Vind {number(item.windSpeed)} m/s</span>
              {#if item.contributors?.windSpeed?.count}<small>{sourceText(item, 'windSpeed')}</small>{/if}
              <span>Nedbørsrisiko (MET) {number(item.precipitationProbability)} %</span>
              {#if showDetails}
                <span>Føles som {number(item.apparentTemperature)} °C {sourceText(item, 'apparentTemperature')}</span>
                <span>Vindstød (MET) {number(item.windGust)} m/s</span>
                <span>Skydække {number(item.cloudCover)} % {sourceText(item, 'cloudCover')}</span>
              {/if}
            {:else}
              {#if !item.actualMissing}<small>Timeværdi for kommunen</small>{/if}
              {#if item.historical}
                <div class="historical-details">
                  <strong title={savedSources(item.historical)}>Gemt prognose</strong>
                  <span>Temperatur {number(item.historical.temperature)} °C</span>
                  <small>{sourceText(item.historical, 'temperature')} · afvigelse {difference(item.historical.temperature, item.temperature)} °C</small>
                  <span>Nedbør {number(item.historical.precipitation)} mm</span>
                  <small>{sourceText(item.historical, 'precipitation')} · afvigelse {difference(item.historical.precipitation, item.precipitation)} mm</small>
                  <span>Vind {number(item.historical.windSpeed)} m/s</span>
                  <small>{sourceText(item.historical, 'windSpeed')} · afvigelse {difference(item.historical.windSpeed, item.windSpeed)} m/s</small>
                  {#if showDetails}
                    {#if item.historical.sourceTimes?.length}<small>Gemt: {savedSources(item.historical)}</small>{/if}
                    {#each item.historical.sourceTimes ?? [] as source}
                      {#if [source.temperature, source.precipitation, source.windSpeed].some(Number.isFinite)}
                        <small>{forecastSourceStyles[source.source]?.label ?? source.source}: {number(source.temperature)} °C · {number(source.precipitation)} mm · {number(source.windSpeed)} m/s</small>
                      {/if}
                    {/each}
                  {/if}
                </div>
              {/if}
            {/if}
          </article>
        {/each}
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
  .legend .historical-source-legend { border-top-width: 1px; }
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
  .hourly-controls { display: flex; justify-content: space-between; align-items: center; gap: .5rem; flex-wrap: wrap; }
  .hourly-controls p, .forecast-item small { color: #b7c8dc; }
  button { color: #dceeff; background: #1b3552; border: 1px solid #36506b; border-radius: 6px; padding: .4rem .7rem; cursor: pointer; }
  .forecast { display: flex; gap: .5rem; overflow-x: auto; padding-bottom: .5rem; }
  .forecast-item { display: flex; flex-direction: column; gap: .3rem; flex: 0 0 9rem; padding: .7rem; border-radius: 8px; background: #192d44; }
  .forecast-item.observed { background: #25364b; border: 1px solid #6c8499; }
  .historical-details { display: flex; flex-direction: column; gap: .3rem; padding-top: .5rem; border-top: 1px solid #6c8499; }
  .historical-details strong { color: #ffde8a; font-size: .85rem; }
  .forecast-item time, .forecast-item .kind, .forecast-item small { font-size: .75rem; }
  .forecast-item span { font-size: .85rem; }
  .forecast-item .kind { color: #d3e6f5; }
  summary { cursor: pointer; color: #a9d8ff; }
  table { border-collapse: collapse; width: 100%; margin-top: .5rem; text-align: left; }
  th, td { padding: .4rem .7rem; border-bottom: 1px solid #253a55; white-space: nowrap; }
  th { font-weight: 600; }
  a { color: #a9d8ff; }
</style>
