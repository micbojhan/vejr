<script>
  import { combineForecasts, forecastMetrics, makeForecastGraph } from './forecast-comparison.js';

  let { city, sources: availableSources, yrError, metError, metModelError, iconError, dmiError, dmiModelError, knmiError, ukmoError, europeanError, yrLoading, iconLoading, dmiLoading, dmiModelLoading, metModelLoading, europeanLoading, historyErrors = [] } = $props();

  let rows = $derived(combineForecasts(availableSources));
  let sources = $derived(availableSources.filter((source) => rows.some((row) =>
    forecastMetrics.some(({ key }) => Number.isFinite(row.values[source.id]?.[key]))
  )));
  const linePriority = (id) => id === 'average' ? 2 : (id === 'yr' || id === 'dmi' ? 1 : 0);
  let charts = $derived(forecastMetrics.map((metric) => {
    const graph = makeForecastGraph(rows, sources, metric.key);
    if (graph) graph.lines.sort((a, b) => linePriority(a.id) - linePriority(b.id));
    return { ...metric, graph };
  }));
  let hasAverage = $derived(rows.some((row) => forecastMetrics.some(({ key }) => row.average[key] !== null)));

  const number = (value) => Number.isFinite(value) ? value.toFixed(1) : '–';
  const dateTime = (time) => new Date(time).toLocaleString('da-DK', {
    timeZone: city.timeZone ?? 'Europe/Copenhagen',
    weekday: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
  const hour = (time) => new Date(time).toLocaleString('da-DK', {
    timeZone: city.timeZone ?? 'Europe/Copenhagen',
    weekday: 'short',
    hour: '2-digit'
  });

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
</script>

<section aria-labelledby="comparison-title">
  <div class="heading"><h2 id="comparison-title">Sammenlign vejrudsigter</h2><span>Næste 24 timer</span></div>
  <div class="body">
    <p>Kurverne viser prognoser for {city.name}. Den stiplede linje er et simpelt gennemsnit, kun hvor mindst to kilder har en værdi. Nedbør gælder den efterfølgende time.</p>
    <p class="note">Præcist identiske værdier fra beslægtede kilder skjules og tælles kun én gang for samme tidspunkt og måling. Værdier fra andre kilder bevares, også når de tilfældigvis er ens.</p>
    <p class="note">Modellerne er ikke nødvendigvis statistisk uafhængige. “Føles som” kan være beregnet forskelligt. Perioder og enheder for Yr og DMI's hjemmeside-data bygger på undersøgelser af brugen, ikke officiel dokumentation af disse endpoints. Yr bidrager kun med temperatur, vind og nedbør; DMI's tryk, skydække og “føles som” indgår ikke, da felterne ikke er tilstrækkeligt verificeret. DMI's stationsmålinger er observationer og indgår ikke i prognosegennemsnittet. TV 2 og AccuWeather indgår ikke som selvstændige prognoser.</p>
    <p class="note">Når siden henter data, gemmes prognoser og tilgængelige målinger til senere sammenligning. Der gives endnu ikke point eller ændres vægte: målingernes sted og tidsinterval skal først kunne sammenlignes retvisende med prognoserne.</p>
    {#each historyErrors as historyError}
      <p class="notice" role="status">{historyError}</p>
    {/each}
    <details class="source-details">
      <summary>Hvor kommer vejrudsigterne fra?</summary>
      <ul>
        <li><strong>Yr direkte:</strong> <a href="https://hjelp.yr.no/hc/en-us/articles/206550539-Facts-about-Yr">Yr</a> er Norges meteorologiske instituts vejrtjeneste sammen med NRK.</li>
        <li><strong>MET Norway:</strong> Norges meteorologiske instituts separate punktprognose.</li>
        <li><strong>MET Nordic / Open-Meteo:</strong> En beslægtet model og fallback, men ikke nødvendigvis den samme prognose som Yr.</li>
        <li><strong>DWD ICON / Open-Meteo:</strong> En vejrmodel fra Tysklands meteorologiske tjeneste, DWD. <a href="https://open-meteo.com/en/docs/dwd-api">Open-Meteo</a> henter og bearbejder modeldata og stiller dem til rådighed via sit API.</li>
        <li><strong>DMI byvejr:</strong> Byprognosen hentes direkte fra DMI.</li>
        <li><strong>DMI HARMONIE / Open-Meteo:</strong> En supplerende modelprognose, som også bruges, hvis byprognosen ikke kan hentes.</li>
        <li><strong>KNMI HARMONIE / Open-Meteo:</strong> Det nederlandske meteorologiske instituts europæiske HARMONIE-AROME-model. Den er beslægtet med andre HARMONIE-prognoser, men er ikke nødvendigvis den samme modelkørsel.</li>
        <li><strong>Met Office / Open-Meteo:</strong> Den britiske vejrtjenestes globale 10 km-model. Open-Meteo oplyser, at de åbne data er cirka fire timer forsinkede.</li>
      </ul>
      <p><a href="https://vejr.tv2.dk/">TV 2</a> angiver også MET Norway som en kilde, men vi har ikke verificeret en selvstændig TV 2-prognose til sammenligning. Modellerne kan bruge fælles grunddata og er ikke nødvendigvis uafhængige.</p>
    </details>
    {#if yrError}<p class="notice" role="status">Yr-prognosen kunne ikke bruges: {yrError}</p>{/if}
    {#if metError}<p class="notice" role="status">MET Norway-prognosen kunne ikke hentes: {metError}</p>{/if}
    {#if metModelError}<p class="notice" role="status">MET Nordic / Open-Meteo kunne ikke hentes: {metModelError}</p>{/if}
    {#if iconError}<p class="notice" role="status">{iconError} Gennemsnit kræver mindst to kilder.</p>{/if}
    {#if dmiError}<p class="notice" role="status">DMI byvejr kunne ikke hentes: {dmiError}</p>{/if}
    {#if dmiModelError}<p class="notice" role="status">DMI HARMONIE / Open-Meteo kunne ikke hentes: {dmiModelError}</p>{/if}
    {#if europeanError}<p class="notice" role="status">Europæiske modeldata kunne ikke hentes: {europeanError}</p>{/if}
    {#if knmiError}<p class="notice" role="status">{knmiError}</p>{/if}
    {#if ukmoError}<p class="notice" role="status">{ukmoError}</p>{/if}
    {#if yrLoading}<p role="status">Henter Yr-prognose...</p>{/if}
    {#if iconLoading}<p role="status">Henter DWD ICON-prognose...</p>{/if}
    {#if dmiLoading}<p role="status">Henter DMI's byprognose...</p>{/if}
    {#if dmiModelLoading}<p role="status">Henter DMI HARMONIE fra Open-Meteo...</p>{/if}
    {#if metModelLoading}<p role="status">Henter MET Nordic fra Open-Meteo...</p>{/if}
    {#if europeanLoading}<p role="status">Henter KNMI og Met Office fra Open-Meteo...</p>{/if}

    {#if rows.length === 0}
      <p role="status">Ingen prognosepunkter til grafen endnu.</p>
    {:else}
      <div class="legend" aria-label="Grafens signaturforklaring">
        {#if hasAverage}<span class="prominent"><i class="average"></i>Gennemsnit</span>{/if}
        {#each sources as source (source.id)}
          <span class={{ prominent: source.id === 'yr' || source.id === 'dmi' }}><i class={{ highlight: source.id === 'yr' || source.id === 'dmi' }} style={`--line-color: ${source.color}`}></i>{source.label}</span>
        {/each}
      </div>
      {#each charts as chart (chart.key)}
        <figure>
          <figcaption>{chart.label} <span>({chart.unit})</span></figcaption>
          {#if chart.graph}
            <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions Enable keyboard scrolling in the chart region. -->
            <div class="chart-scroll" tabindex="0" role="region" onkeydown={scrollChart} aria-label={`${chart.label}: rul vandret for at se alle tidspunkter`}>
              <svg viewBox="0 0 980 195" role="img" aria-label={`${chart.label}, prognoser for de næste 24 timer`}>
                {#each chart.graph.ticks as tick}
                  <line x1="60" y1={tick.y} x2="960" y2={tick.y} class="gridline" />
                  <text x="50" y={tick.y + 4} text-anchor="end">{number(tick.value)}</text>
                {/each}
                {#each chart.graph.timeTicks as tick}
                  <line x1={tick.x} y1="15" x2={tick.x} y2="155" class="gridline vertical" />
                  <text x={tick.x} y="178" text-anchor="middle">{hour(tick.time)}</text>
                {/each}
                {#each chart.graph.lines as line (line.id)}
                  <g class={{ 'average-line': line.id === 'average', 'highlight-line': line.id === 'yr' || line.id === 'dmi' }}>
                    {#if line.id === 'average'}
                      <path d={line.path} class="average-outline" />
                    {/if}
                    <path d={line.path} class="forecast-line" stroke={line.color} />
                    {#each line.points as point (point.time)}
                      <circle cx={point.x} cy={point.y} r={line.id === 'average' ? 3 : line.id === 'yr' || line.id === 'dmi' ? 2.5 : 1.8} fill={line.color}>
                        <title>{line.label}: {dateTime(point.time)} – {number(point.value)} {chart.unit}</title>
                      </circle>
                    {/each}
                  </g>
                {/each}
              </svg>
            </div>
            <details>
              <summary>Vis {chart.label.toLowerCase()} som tabel</summary>
              <div class="table-scroll">
                <table>
                  <thead>
                    <tr><th>Tidspunkt</th>{#each sources as source (source.id)}<th>{source.label}</th>{/each}<th>Gennemsnit</th></tr>
                  </thead>
                  <tbody>
                    {#each rows as row (row.time)}
                      <tr>
                        <th scope="row"><time datetime={row.time}>{dateTime(row.time)}</time></th>
                        {#each sources as source (source.id)}<td>{number(row.values[source.id]?.[chart.key])}</td>{/each}
                        <td>{number(row.average[chart.key])}</td>
                      </tr>
                    {/each}
                  </tbody>
                </table>
              </div>
            </details>
          {:else}
            <p>Ingen tilgængelige værdier for {chart.label.toLowerCase()}.</p>
          {/if}
        </figure>
      {/each}
    {/if}
    <p class="attribution">Prognoser fra <a href="https://www.yr.no/">Yr</a>, <a href="https://api.met.no/">MET Norway</a>, <a href="https://www.dmi.dk/">DMI</a>, DWD, <a href="https://www.knmi.nl/">KNMI</a> og <a href="https://www.metoffice.gov.uk/">Met Office</a>; modellerne fra DWD, KNMI og Met Office leveres og bearbejdes af <a href="https://open-meteo.com/">Open-Meteo</a>. Data er bearbejdet og sammenlignet. MET Norway, KNMI og Open-Meteo: <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>. Powered by Met Office data: <a href="https://creativecommons.org/licenses/by-sa/4.0/">CC BY-SA 4.0</a>; beregninger baseret på Met Office-data skal deles på samme eller kompatible vilkår.</p>
  </div>
</section>

<style>
  section { border: 1px solid #253a55; border-radius: 14px; background: #101d2f; overflow: hidden; }
  .heading { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: .5rem; padding: .9rem 1rem; border-bottom: 1px solid #253a55; }
  h2 { margin: 0; }
  .heading span, .note, .attribution { color: #b7c8dc; }
  .body { padding: 1rem; }
  .note, .attribution { font-size: .85rem; }
  .source-details { color: #b7c8dc; font-size: .9rem; }
  .source-details li + li { margin-top: .5rem; }
  .notice { color: #ffd78c; }
  .legend { display: flex; flex-wrap: wrap; gap: 1rem; margin: 1rem 0; }
  .legend span { display: inline-flex; align-items: center; gap: .4rem; }
  .legend .prominent { font-weight: 700; }
  .legend i { width: 1.5rem; border-top: 1.5px solid var(--line-color); opacity: .7; }
  .legend i.highlight { border-top-width: 3px; opacity: 1; }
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
  .forecast-line { fill: none; stroke-width: 1.25; opacity: .7; }
  g:not(.highlight-line):not(.average-line) circle { opacity: .7; }
  .highlight-line .forecast-line { stroke-width: 2.75; opacity: 1; }
  .average-line .forecast-line, .average-outline { fill: none; stroke-dasharray: 8 5; stroke-linecap: round; }
  .average-line .forecast-line { stroke-width: 4; opacity: 1; }
  .average-outline { stroke: #07111f; stroke-width: 7; }
  details { margin-top: .4rem; }
  summary { cursor: pointer; color: #a9d8ff; }
  table { border-collapse: collapse; width: 100%; margin-top: .5rem; text-align: left; }
  th, td { padding: .4rem .7rem; border-bottom: 1px solid #253a55; white-space: nowrap; }
  th { font-weight: 600; }
  a { color: #a9d8ff; }
</style>
