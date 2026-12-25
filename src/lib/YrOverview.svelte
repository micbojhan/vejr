<script>
  import { onMount } from 'svelte';

  let { city, site, loading, error } = $props();
  let now = $state(Date.now());
  onMount(() => {
    const timer = setInterval(() => { now = Date.now(); }, 60_000);
    return () => clearInterval(timer);
  });

  let timeZone = $derived((() => {
    const candidate = city.timeZone ?? 'UTC';
    try {
      new Intl.DateTimeFormat('da-DK', { timeZone: candidate });
      return candidate;
    } catch {
      return 'UTC';
    }
  })());
  let celestialDays = $derived((site?.celestial?.data?.days ?? [])
    .filter((day) => typeof day?.date === 'string' && day.date.slice(0, 10) >= localDateKey())
    .slice(0, 7));

  function localDateKey() {
    const parts = new Intl.DateTimeFormat('en', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit'
    }).formatToParts(new Date(now));
    const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
    return `${values.year}-${values.month}-${values.day}`;
  }

  function dateTime(value) {
    return new Date(value).toLocaleString('da-DK', {
      timeZone, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit'
    });
  }

  function dayLabel(value) {
    return new Date(`${value.slice(0, 10)}T00:00:00Z`).toLocaleDateString('da-DK', {
      timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long'
    });
  }

  function eventTime(value) {
    return value ? new Date(value).toLocaleTimeString('da-DK', {
      timeZone, hour: '2-digit', minute: '2-digit'
    }) : '—';
  }

  function retrievedLabel(event) {
    const source = event.source === 'celestial-single-day' ? 'endagssvar' : 'flerdagssvar';
    const time = new Date(event.retrievedAt).toLocaleString('da-DK', {
      timeZone, year: 'numeric', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit'
    });
    return `${source}, hentet ${time}`;
  }
</script>

{#snippet eventValue(event)}
  {#if event}
    <span>{eventTime(event.time)}<small>{retrievedLabel(event)}</small></span>
  {:else}—{/if}
{/snippet}

{#snippet celestialDay(day)}
  <article class="celestial-day">
    <h4>{dayLabel(day.date)}</h4>
    <dl>
      <div><dt>Sol op</dt><dd>{@render eventValue(day.sun?.sunrise)}</dd></div>
      <div><dt>Sol ned</dt><dd>{@render eventValue(day.sun?.sunset)}</dd></div>
      <div><dt>Måne op</dt><dd>{@render eventValue(day.moon?.moonrise)}</dd></div>
      <div><dt>Måne ned</dt><dd>{@render eventValue(day.moon?.moonset)}</dd></div>
    </dl>
  </article>
{/snippet}

<section aria-labelledby="yr-overview-title">
  <h2 id="yr-overview-title">Yr for {city.name}</h2>
  {#if loading}
    <p role="status">Henter Yr-data...</p>
  {:else if error}
    <p class="notice" role="status">Yr-data er ikke tilgængelige: {error}</p>
  {:else if site}
    {#if site.forecast?.retrievedAt}
      <p class="note">Prognose hentet {dateTime(site.forecast.retrievedAt)}</p>
    {/if}
    <h3>Varsler fra Yr</h3>
    {#if site.warnings?.error}
      <p class="notice" role="status">Varsler kunne ikke fortolkes eller hentes: {site.warnings.error}</p>
    {:else if Array.isArray(site.warnings?.data?.warnings) && site.warnings.data.warnings.length === 0 && site.warnings.retrievedAt}
      <p>Yr-svaret indeholder ingen varsler for området.</p>
      <p class="note">Hentet {dateTime(site.warnings.retrievedAt)}</p>
    {:else}
      <p class="notice" role="status">Varsler kunne ikke fortolkes. Se de aktuelle varsler hos Yr.</p>
    {/if}
    <p><a href="https://www.yr.no/">Se aktuelle varsler og detaljer hos Yr</a></p>
    <p class="note">Data opdateres ikke automatisk og erstatter ikke Yr's aktuelle varsler.</p>
    <h3>Sol og måne</h3>
    {#if site.celestial?.error}
      <p class="notice" role="status">Sol- og månetider kunne ikke læses fra Yr-arkivet.</p>
    {:else if celestialDays.length}
      <p class="note">Arkiverede Yr-data · tider i {timeZone}</p>
      <div class="celestial-days">
        {@render celestialDay(celestialDays[0])}
      </div>
      {#if celestialDays.length > 1}
        <details>
          <summary>Vis sol og måne de næste dage</summary>
          <div class="celestial-days">
            {#each celestialDays.slice(1) as day (day.date)}
              {@render celestialDay(day)}
            {/each}
          </div>
        </details>
      {/if}
    {:else}
      <p class="note" role="status">Ingen kommende sol- eller månetider er gemt i Yr-arkivet.</p>
    {/if}
  {/if}
</section>

<style>
  section { padding: 1rem; border: 1px solid #253a55; border-radius: 14px; background: #101d2f; }
  h2 { margin: 0 0 1rem; }
  h3 { margin: 0 0 .75rem; }
  h4 { margin: 0 0 .5rem; text-transform: capitalize; }
  p { margin: .5rem 0; }
  .note { color: #b7c8dc; font-size: .85rem; }
  .notice { color: #ffd78c; }
  a { color: #a9d8ff; }
  details { margin-top: .75rem; }
  summary { color: #a9d8ff; cursor: pointer; margin-bottom: .65rem; }
  .celestial-days { display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: .65rem; }
  .celestial-day { padding: .7rem; border: 1px solid #253a55; border-radius: 10px; }
  dl { display: grid; gap: .3rem; margin: 0; }
  dl div { display: flex; justify-content: space-between; gap: .75rem; }
  dt { color: #b7c8dc; }
  dd { margin: 0; font-variant-numeric: tabular-nums; text-align: right; }
  dd small { display: block; color: #b7c8dc; font-size: .72rem; }
</style>
