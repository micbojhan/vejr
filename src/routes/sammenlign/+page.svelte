<script>
  import { onMount } from 'svelte';
  import { cities } from '../../lib/cities.js';
  import { cityComparisonStyles, loadCityForecast, makeCityComparison } from '../../lib/city-comparison.js';
  import Navigation from '../../lib/Navigation.svelte';

  let results = $state(Object.values(cities).map((city) => ({ city, data: null, error: null, loading: true })));
  let now = $state(Date.now());
  let hours = $state(24);
  let hiddenCities = $state([]);
  let selectedTime = $state(null);
  let controller;
  let loading = $derived(results.some((result) => result.loading));
  let comparison = $derived(makeCityComparison(results, now, hours, hiddenCities));
  let selectedRow = $derived(comparison.rows.find((row) => row.time === selectedTime) ?? comparison.rows[0]);
  let selectedIndex = $derived(selectedRow ? comparison.rows.indexOf(selectedRow) : 0);
  let selectedX = $derived(selectedRow
    ? 60 + (Date.parse(selectedRow.time) - comparison.domain.start) * 900 /
      (comparison.domain.end - comparison.domain.start)
    : null);
  const number = (value) => Number.isFinite(value)
    ? new Intl.NumberFormat('da-DK', { maximumFractionDigits: 1 }).format(value) : '–';
  const dateTime = (time, zone) => Number.isFinite(Date.parse(time))
    ? new Intl.DateTimeFormat('da-DK', { timeZone: zone, dateStyle: 'short', timeStyle: 'short' }).format(new Date(time))
    : 'ukendt';
  const tickTime = (time) => new Intl.DateTimeFormat('da-DK', {
    timeZone: 'Europe/Copenhagen', hour: '2-digit', minute: '2-digit'
  }).format(new Date(time));
  const tickDate = (time) => new Intl.DateTimeFormat('da-DK', {
    timeZone: 'Europe/Copenhagen', day: 'numeric', month: 'short'
  }).format(new Date(time));

  async function refreshForecasts(signal) {
    results = results.map((result) => ({ ...result, loading: true, error: null }));
    await Promise.all(results.map(async ({ city }) => {
      try {
        const data = await loadCityForecast(city, fetch, signal);
        if (!signal.aborted) {
          results = results.map((result) => result.city.id === city.id
            ? { ...result, data, error: null, loading: false } : result);
        }
      } catch (error) {
        if (!signal.aborted) {
          results = results.map((result) => result.city.id === city.id
            ? { ...result, error: error instanceof Error ? error.message : String(error), loading: false } : result);
        }
      }
    }));
  }

  function toggleCity(id) {
    hiddenCities = hiddenCities.includes(id)
      ? hiddenCities.filter((cityId) => cityId !== id) : [...hiddenCities, id];
  }

  onMount(() => {
    controller = new AbortController();
    refreshForecasts(controller.signal);
    const timer = setInterval(() => { now = Date.now(); }, 60_000);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  });
</script>

<svelte:head>
  <title>Sammenlign vejret i fire byer</title>
</svelte:head>

<header>
  <h1>Sammenlign byernes vejr</h1>
  <p>Samme tidspunkt og samme kilde: MET Norways prognoser, ikke målte værdier.</p>
  <Navigation comparison={true} />
</header>

<main>
  <div class="controls">
    <fieldset>
      <legend>Vælg periode</legend>
      <button type="button" aria-pressed={hours === 24} onclick={() => { hours = 24; selectedTime = null; }}>24 timer</button>
      <button type="button" aria-pressed={hours === 48} onclick={() => { hours = 48; selectedTime = null; }}>48 timer</button>
    </fieldset>
    <button type="button" class="refresh" disabled={loading} onclick={() => refreshForecasts(controller.signal)}>
      {loading ? 'Henter prognoser …' : 'Opdater prognoser'}
    </button>
  </div>
  <p class="note">Indeværende time er med. Tidsaksen viser dansk tid; byernes lokale tid vises ved det valgte tidspunkt. Nedbør gælder den efterfølgende time.</p>

  <div class="cities" aria-label="Vælg byer i graferne">
    {#each results as result (result.city.id)}
      <div class="city">
        <button type="button" class={['city-toggle', { hidden: hiddenCities.includes(result.city.id) }]}
          style={`--city-color: ${cityComparisonStyles[result.city.id].color}`}
          aria-pressed={!hiddenCities.includes(result.city.id)} onclick={() => toggleCity(result.city.id)}>
          <svg class="swatch" viewBox="0 0 32 12" aria-hidden="true">
            <path d="M1 6 H31" stroke={cityComparisonStyles[result.city.id].color}
              stroke-dasharray={cityComparisonStyles[result.city.id].dash} stroke-width="3" />
          </svg>{result.city.name}
        </button>
        {#if result.loading}
          <small role="status">Henter …</small>
        {:else if result.error}
          <small class="error" role="status">{result.error}{result.data ? ' Sidste viste prognose er bevaret.' : ''}</small>
        {:else if result.data}
          <small>Hentet {dateTime(result.data.retrievedAt, result.city.timeZone)} · lokal tid</small>
          {#if result.data.historyError}<small class="error">{result.data.historyError}</small>{/if}
        {/if}
      </div>
    {/each}
  </div>

  {#if selectedRow}
    <div class="time-picker">
      <label for="comparison-time">Sammenlign tidspunkt: <strong>{dateTime(selectedRow.time, 'Europe/Copenhagen')} dansk tid</strong></label>
      <input id="comparison-time" type="range" min="0" max={comparison.rows.length - 1} step="1"
        value={selectedIndex} aria-valuetext={`${dateTime(selectedRow.time, 'Europe/Copenhagen')} dansk tid`}
        oninput={(event) => { selectedTime = comparison.rows[Number(event.currentTarget.value)]?.time ?? null; }} />
      <div class="local-times">
        {#each comparison.sources as source (source.id)}
          <div>
            <strong style={`color: ${source.color}`}>{source.label}</strong>
            <span>{dateTime(selectedRow.time, cities[source.id].timeZone)} · lokal tid</span>
            <span>{selectedRow.values[source.id] ? `${number(selectedRow.values[source.id].temperature)} °C · ${number(selectedRow.values[source.id].precipitation)} mm · ${number(selectedRow.values[source.id].windSpeed)} m/s · ${number(selectedRow.values[source.id].cloudCover)} % sky` : 'Ingen prognose ved dette tidspunkt'}</span>
          </div>
        {/each}
      </div>
    </div>
  {:else if loading}
    <p role="status">Henter sammenlignelige prognoser …</p>
  {:else}
    <p role="status">Ingen prognosepunkter tilgængelige for de valgte byer og tidsrum.</p>
  {/if}

  <div class="charts">
    {#each comparison.charts as chart (chart.key)}
      <section aria-labelledby={`${chart.key}-heading`}>
        <h2 id={`${chart.key}-heading`}>{chart.label} <small>{chart.unit}</small></h2>
        {#if chart.graph}
          <!-- svelte-ignore a11y_no_noninteractive_tabindex Enable keyboard scrolling in the chart region. -->
          <div class="chart-scroll" role="region" tabindex="0" aria-label={`${chart.label}: rul vandret for at se grafen`}>
            <svg viewBox="0 0 980 195" role="img" aria-label={`${chart.label} i de valgte byer, ${hours} timer`}>
              {#each chart.graph.ticks as tick}
                <line x1="60" y1={tick.y} x2="960" y2={tick.y} class="gridline" />
                <text x="50" y={tick.y + 4} text-anchor="end">{number(tick.value)}</text>
              {/each}
              {#each chart.graph.timeTicks as tick}
                <line x1={tick.x} y1="15" x2={tick.x} y2="155" class="gridline vertical" />
                <text x={tick.x} y="176" text-anchor="middle">{tickTime(tick.time)}</text>
                <text x={tick.x} y="191" text-anchor="middle">{tickDate(tick.time)}</text>
              {/each}
              {#each chart.graph.lines.filter((line) => line.id !== 'average') as line, index (line.id)}
                {#if chart.key !== 'precipitation'}
                  <path d={line.path} class="forecast-line" stroke={line.color} stroke-dasharray={cityComparisonStyles[line.id].dash} />
                {/if}
                {#each line.points as point (point.time)}
                  {#if chart.key === 'precipitation' && point.value > 0}
                    <rect x={point.x + (index - (comparison.sources.length - 1) / 2) * 4 - 1.5} y={point.y}
                      width="3" height={Math.max(1, 155 - point.y)} fill={line.color}>
                      <title>{line.label}: {dateTime(point.time, 'Europe/Copenhagen')} dansk tid · {number(point.value)} mm næste time</title>
                    </rect>
                  {:else}
                    <circle cx={point.x} cy={point.y} r="2.4" fill={line.color}>
                      <title>{line.label}: {dateTime(point.time, 'Europe/Copenhagen')} dansk tid · {number(point.value)} {chart.unit}</title>
                    </circle>
                  {/if}
                {/each}
              {/each}
              {#if selectedX !== null}<line x1={selectedX} x2={selectedX} y1="15" y2="155" class="cursor" />{/if}
            </svg>
          </div>
          <details>
            <summary>Vis {chart.label.toLowerCase()} som tabel</summary>
            <div class="table-scroll">
              <table>
                <thead><tr><th>Tidspunkt · dansk tid</th>{#each comparison.sources as source (source.id)}<th>{source.label}</th>{/each}</tr></thead>
                <tbody>
                  {#each comparison.rows as row (row.time)}
                    <tr><th>{dateTime(row.time, 'Europe/Copenhagen')}</th>
                      {#each comparison.sources as source (source.id)}<td>{number(row.values[source.id]?.[chart.key])} {chart.unit}</td>{/each}
                    </tr>
                  {/each}
                </tbody>
              </table>
            </div>
          </details>
        {:else}
          <p>Ingen tilgængelige værdier for de valgte byer.</p>
        {/if}
      </section>
    {/each}
  </div>
  <p class="note">Manglende værdier vises som – og forbindes ikke. Hentetidspunktet kan være ukendt eller gammelt; opdatering respekterer MET Norways cachefrister.</p>
  <p class="note">Prognoser fra <a href="https://api.met.no/">MET Norway</a>, bearbejdet og sammenlignet · <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>.</p>
</main>

<style>
  :global(:root) { color-scheme: dark; }
  :global(*) { box-sizing: border-box; }
  :global(body) { margin: 0; min-height: 100vh; font: 16px/1.45 Segoe UI, Arial, sans-serif; color: #edf5ff; background: linear-gradient(145deg, #07111f, #0c2540); }
  header, main { max-width: 1160px; margin: 0 auto; padding: 1.25rem; }
  main { padding-top: 0; padding-bottom: 3rem; }
  h1, h2, p { margin: 0 0 .65rem; }
  header p, .note, small { color: #b6c8dd; }
  .note, small { font-size: .85rem; }
  button { font: inherit; color: #edf5ff; background: #15273d; border: 1px solid #53677a; border-radius: .5rem; padding: .5rem .75rem; cursor: pointer; }
  button:hover, button:focus-visible { background: #253a55; }
  button:disabled { opacity: .6; cursor: wait; }
  button[aria-pressed="true"] { border-color: #9acdf5; background: #304d68; }
  .controls { display: flex; flex-wrap: wrap; align-items: end; justify-content: space-between; gap: .75rem; margin-bottom: .8rem; }
  fieldset { display: flex; gap: .4rem; border: 0; margin: 0; padding: 0; }
  legend { color: #b6c8dd; font-size: .85rem; margin-bottom: .3rem; }
  .cities { display: flex; flex-wrap: wrap; gap: .7rem 1rem; margin: 1rem 0; }
  .city { flex: 1 1 210px; min-width: 0; }
  .city-toggle { width: 100%; text-align: left; border-color: var(--city-color); }
  .city-toggle[aria-pressed="true"] { border-color: var(--city-color); }
  .city-toggle.hidden { opacity: .55; }
  .swatch { display: inline-block; width: 2rem; min-width: 0; height: .75rem; margin-right: .55rem; vertical-align: middle; }
  .city small { display: block; margin-top: .25rem; }
  .error { color: #ffd18c; }
  .time-picker, section { background: #101d2f; border: 1px solid #253a55; border-radius: .75rem; padding: 1rem; }
  .time-picker label, input { display: block; width: 100%; }
  input { margin: .6rem 0; accent-color: #80caff; }
  .local-times { display: flex; flex-wrap: wrap; gap: .5rem 1.5rem; }
  .local-times div { flex: 1 1 200px; }
  .local-times span { display: block; font-size: .82rem; }
  .charts { display: grid; grid-template-columns: minmax(0, 1fr); gap: 1rem; margin: 1rem 0; }
  h2 { font-size: 1.1rem; }
  h2 small { font-weight: normal; }
  .chart-scroll, .table-scroll { overflow-x: auto; }
  svg { display: block; width: 100%; min-width: 650px; height: auto; }
  svg text { fill: #d3e2ef; font-size: 12px; }
  .gridline { stroke: #53677a; stroke-width: .8; }
  .vertical { opacity: .5; }
  .forecast-line { fill: none; stroke-width: 2.5; }
  .cursor { stroke: #fff; stroke-width: 1.5; stroke-dasharray: 4 4; }
  details { margin-top: .5rem; }
  summary { color: #a9d8ff; cursor: pointer; }
  table { border-collapse: collapse; font-size: .85rem; white-space: nowrap; }
  th, td { padding: .4rem .6rem; text-align: left; border-bottom: 1px solid #253a55; }
  a { color: #a9d8ff; }
  @media (max-width: 600px) {
    h1 { font-size: 1.65rem; }
    .cities, .local-times { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: .75rem; }
    .city-toggle { font-size: .85rem; padding: .5rem; }
    .city small, .local-times span { font-size: .75rem; }
    .swatch { width: 1.4rem; margin-right: .35rem; }
  }
</style>
