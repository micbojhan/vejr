<script>
  import { buildDailyVisualOverview } from './daily-visual-overview.js';

  let { city, sources, loading = false, detailHref = '#hourly-title', dayCount = 1 } = $props();
  let days = $derived(buildDailyVisualOverview(sources, Date.now(), city.timeZone, dayCount));
  const number = (value) => Number.isFinite(value) ? value.toFixed(1) : '–';
</script>

<section aria-labelledby="daily-visual-overview-title">
  <div class="heading">
    <h2 id="daily-visual-overview-title">Dagsoversigt – {city.name}</h2>
    <span>Prognose</span>
  </div>
  <p class="note">Ikonet viser prognosticeret skydække eller nedbør, hvis skydække mangler. Temperaturen er spændet i timer med data. Nedbør er summen af MET Norways tilgængelige timeprognoser, ikke nødvendigvis hele døgnet.</p>
  {#if loading && !sources.length}
    <p role="status">Henter dagens prognose …</p>
  {:else}
  <div class="days">
    {#each days as day (day.date)}
      <a class="day" href={detailHref} aria-label={`Se detaljeret timeprognose for ${day.label} ${day.dateLabel}`}>
        <div class="date">
          <strong>{day.label}</strong>
          <span>{day.dateLabel}</span>
        </div>
        <span class="sky" role="img" aria-label={day.sky.label} title={day.sky.label}>{day.sky.symbol}</span>
        {#if day.forecastHours === 0}
          <span class="unavailable">Ingen timeprognose tilgængelig</span>
        {:else}
          <div class="metrics">
            <span class="metric"><span aria-hidden="true">🌡</span>
              {#if day.temperature}
                {number(day.temperature.minimum)}–{number(day.temperature.maximum)} °C
                <small>{day.temperature.hours} t.</small>
              {:else}–{/if}
            </span>
            <span class="metric"><span aria-hidden="true">💧</span>
              {#if day.precipitation}
                {number(day.precipitation.total)} mm
                <small>{day.precipitation.hours} t.</small>
              {:else}–{/if}
            </span>
            <span class="metric"><span aria-hidden="true">💨</span>
              {#if day.wind}
                {number(day.wind.mean)} m/s
                {#if Number.isFinite(day.wind.maximumGust)}<small>stød {number(day.wind.maximumGust)} m/s</small>{/if}
              {:else}–{/if}
            </span>
          </div>
        {/if}
      </a>
    {/each}
  </div>
  {/if}
</section>

<style>
  section { margin-bottom: 1rem; padding: 1rem; border: 1px solid #253a55; border-radius: 14px; background: #101d2f; }
  .heading { display: flex; align-items: baseline; justify-content: space-between; gap: .75rem; }
  h2 { margin: 0; }
  .heading > span, .note, small { color: #b7c8dc; font-size: .85rem; }
  .days { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 155px), 1fr)); gap: .6rem; margin-top: .8rem; }
  .day { display: grid; grid-template-columns: 1fr auto; gap: .45rem; padding: .75rem; border-radius: 10px; background: #15273d; color: inherit; text-decoration: none; }
  .day:hover, .day:focus-visible { outline: 2px solid #82cfff; outline-offset: 2px; }
  .date { display: flex; flex-direction: column; gap: .15rem; }
  .date span { color: #b7c8dc; font-size: .8rem; }
  .sky { align-self: center; font-size: 1.7rem; }
  .metrics { grid-column: 1 / -1; display: grid; gap: .3rem; }
  .unavailable { grid-column: 1 / -1; color: #b7c8dc; font-size: .85rem; }
  .metric { display: flex; align-items: baseline; gap: .4rem; font-variant-numeric: tabular-nums; }
  .metric > span { width: 1.1rem; }
  small { margin-left: auto; }
</style>
