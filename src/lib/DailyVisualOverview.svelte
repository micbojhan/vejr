<script>
  import { onMount } from 'svelte';
  import { buildDailyVisualOverview } from './daily-visual-overview.js';

  let { city, sources, loading = false, selectedDate = null, onSelectDate, dayCount = 7 } = $props();
  let now = $state(Date.now());
  onMount(() => {
    const timer = setInterval(() => { now = Date.now(); }, 60_000);
    return () => clearInterval(timer);
  });
  let days = $derived(buildDailyVisualOverview(sources, now, city.timeZone, dayCount));
  const number = (value) => Number.isFinite(value) ? value.toFixed(1) : '–';
</script>

<section aria-labelledby="daily-visual-overview-title">
  <div class="heading">
    <h2 id="daily-visual-overview-title">Vælg en dag – {city.name}</h2>
    <span>Prognose</span>
  </div>
  <details class="explanation">
    <summary>Om dagsoversigten</summary>
    <p class="note">Ikonet viser prognosticeret skydække eller nedbør, hvis skydække mangler. Temperaturen er spændet i timer med data. Nedbør er summen af MET Norways tilgængelige næste-time-prognoser, ikke nødvendigvis hele døgnet. Vind og temperatur sammenfatter tilgængelige modeller.</p>
  </details>
  {#if loading && !sources.length}
    <p role="status">Henter dagens prognose …</p>
  {:else}
  <div class="days" role="group" aria-label="Vælg dag til enkeltmodelgrafen">
    {#each days as day, index (day.date)}
      <button type="button" class={['day', { selected: selectedDate === day.date || (!selectedDate && index === 0) }]}
        aria-pressed={selectedDate === day.date || (!selectedDate && index === 0)}
        aria-controls="single-model-meteogram" onclick={() => onSelectDate?.(day.date)}>
        <div class="date">
          <strong>{day.label}</strong>
          <span>{day.dateLabel}</span>
        </div>
        <span class="sky" role="img" aria-label={day.sky.label} title={day.sky.label}>{day.sky.symbol}</span>
        {#if day.forecastHours === 0}
          <span class="unavailable">Ingen timeprognose tilgængelig</span>
        {:else}
          <div class="metrics">
            <span class="metric temperature" aria-label={day.temperature ? `Temperatur ${number(day.temperature.minimum)} til ${number(day.temperature.maximum)} grader, ${day.temperature.hours} timer med data` : 'Temperatur ukendt'}><span aria-hidden="true">🌡</span>
              {#if day.temperature}
                {number(day.temperature.minimum)}–{number(day.temperature.maximum)} °C
                <small>{day.temperature.hours} t.</small>
              {:else}–{/if}
            </span>
            <span class="metric rain" aria-label={day.precipitation ? `Nedbør ${number(day.precipitation.total)} millimeter, ${day.precipitation.hours} timer med data fra MET Norway` : 'Nedbør ukendt'}><span aria-hidden="true">💧</span>
              {#if day.precipitation}
                {number(day.precipitation.total)} mm
                <small>{day.precipitation.hours} t.</small>
              {:else}–{/if}
            </span>
            <span class="metric" aria-label={day.wind ? `Vind ${number(day.wind.mean)} meter per sekund${Number.isFinite(day.wind.maximumGust) ? `, vindstød op til ${number(day.wind.maximumGust)} meter per sekund` : ''}` : 'Vind ukendt'}><span aria-hidden="true">💨</span>
              {#if day.wind}
                {number(day.wind.mean)} m/s
                {#if Number.isFinite(day.wind.maximumGust)}<small>stød {number(day.wind.maximumGust)} m/s</small>{/if}
              {:else}–{/if}
            </span>
          </div>
        {/if}
      </button>
    {/each}
  </div>
  {/if}
</section>

<style>
  section { margin-bottom: 1rem; padding: 1rem; border: 1px solid #253a55; border-radius: 14px; background: #101d2f; }
  .heading { display: flex; align-items: baseline; justify-content: space-between; gap: .75rem; }
  h2 { margin: 0; }
  .heading > span, .note, small { color: #b7c8dc; font-size: .85rem; }
  .explanation { color: #b7c8dc; font-size: .85rem; margin-top: .5rem; }
  .explanation summary { cursor: pointer; }
  .days { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 145px), 1fr)); gap: .6rem; margin-top: .8rem; }
  .day { display: grid; grid-template-columns: 1fr auto; gap: .45rem; padding: .75rem; border: 1px solid #36506b; border-radius: 10px; background: #15273d; color: inherit; text-align: left; cursor: pointer; font: inherit; }
  .day.selected { border-color: #82cfff; background: #203b56; }
  .day:hover, .day:focus-visible { outline: 2px solid #82cfff; outline-offset: 2px; }
  .date { display: flex; flex-direction: column; gap: .15rem; }
  .date span { color: #b7c8dc; font-size: .8rem; }
  .sky { align-self: center; font-size: 1.7rem; }
  .metrics { grid-column: 1 / -1; display: grid; gap: .3rem; }
  .unavailable { grid-column: 1 / -1; color: #b7c8dc; font-size: .85rem; }
  .metric { display: flex; align-items: baseline; gap: .4rem; font-variant-numeric: tabular-nums; }
  .metric > span { width: 1.1rem; }
  .temperature { color: #ffb6a2; }
  .rain { color: #95d7ff; }
  small { margin-left: auto; }
  @media (max-width: 600px) {
    .days { display: flex; overflow-x: auto; padding: 2px 2px .5rem; scroll-snap-type: x proximity; }
    .day { flex: 0 0 145px; scroll-snap-align: start; }
  }
</style>
