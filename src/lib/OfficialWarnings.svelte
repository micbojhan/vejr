<script>
  import { onMount } from 'svelte';
  import { getOfficialWarningStatus } from './official-warning-status.js';

  let {
    city, dmiWarnings = null, yrWarnings = null, dmiError = null, yrError = null,
    dmiLoading = false, yrLoading = false
  } = $props();

  let now = $state(Date.now());
  onMount(() => {
    const timer = setInterval(() => { now = Date.now(); }, 60_000);
    return () => clearInterval(timer);
  });
  let sources = $derived([
    {
      id: 'dmi', name: 'DMI', url: 'https://www.dmi.dk/varsler',
      resource: dmiError ? { error: dmiError } : dmiWarnings, loading: dmiLoading
    },
    {
      id: 'yr', name: 'Yr', url: 'https://www.yr.no/',
      resource: yrError ? { error: yrError } : yrWarnings, loading: yrLoading
    }
  ].map((source) => ({ ...source, status: getOfficialWarningStatus(source.resource, source.id, now) })));

  function retrievedLabel(value) {
    if (!value) return 'Hentetidspunkt ikke angivet';
    return `Hentet ${new Date(value).toLocaleString('da-DK', {
      timeZone: city.timeZone ?? 'Europe/Copenhagen', day: 'numeric', month: 'short',
      year: 'numeric', hour: '2-digit', minute: '2-digit'
    })}`;
  }

  let hasVerifiedSource = $derived(sources.some(({ status }) =>
    status.state === 'none' || status.state === 'active'));
  let hasWarning = $derived(sources.some(({ status }) => status.state === 'active'));
</script>

<section class:active={hasWarning} aria-labelledby="official-warnings-title">
  <h2 id="official-warnings-title">Officielle vejradvarsler – {city.name}</h2>
  <p class="note">Svar gælder den lokalitet eller det område, som kilden knytter til stedet; det er ikke nødvendigvis identisk med kommunegrænser eller alle nærområder. Kontrollér altid kildens aktuelle varselkort.</p>
  <div class="sources">
    {#each sources as source (source.id)}
      <article>
        <h3><a href={source.url} target="_blank" rel="noreferrer">{source.name} ↗</a></h3>
        {#if source.loading}
          <p role="status">Henter {source.name}-svar…</p>
        {:else if source.status.state === 'none'}
          <p>{source.name}-svaret indeholder ingen varsler for den leverede lokalitet.</p>
          <p class="note">{retrievedLabel(source.status.retrievedAt)} · Kildesvar, ikke garanti for et større geografisk område.</p>
        {:else if source.status.state === 'active'}
          <p>{source.name}-svaret indeholder {source.status.count} varselpost(er) for den leverede lokalitet. Alvor og gyldighed vises ikke, da de ikke kan verificeres i de tilgængelige data.</p>
          <p class="note">{retrievedLabel(source.status.retrievedAt)} · Kontrollér detaljer hos kilden.</p>
        {:else}
          <p class="notice" role="status">
            {#if source.status.state === 'error'}
              {source.name}-varsler kunne ikke hentes eller fortolkes. Aktuel varselstatus er ukendt.
            {:else if source.status.count !== null}
              {source.name}-svaret indeholder {source.status.count} post(er), men format eller aktuelt hentetidspunkt kan ikke bekræftes. Aktuel varselstatus er ukendt.
            {:else}
              Intet verificeret {source.name}-svar er tilgængeligt. Aktuel varselstatus er ukendt.
            {/if}
          </p>
          {#if source.status.error}<p class="note">{source.status.error}</p>{/if}
          <p class="note">{retrievedLabel(source.resource?.retrievedAt)}</p>
        {/if}
      </article>
    {/each}
  </div>
  {#if !hasVerifiedSource}
    <p class="notice" role="status">Ingen af de tilgængelige kilder giver et verificeret aktuelt svar. Brug de officielle links ovenfor.</p>
  {/if}
  <p class="note">Svar over 30 minutter gamle eller med ugyldigt hentetidspunkt vises som ukendte. Et manglende, gammelt eller ufortolkeligt svar betyder ikke, at der ikke er varsler.</p>
</section>

<style>
  section { margin-bottom: 1rem; padding: 1rem; border: 1px solid #253a55; border-radius: 14px; background: #101d2f; }
  section.active { border: 2px solid #ffb34e; background: #33220f; }
  h2 { margin: 0 0 .6rem; }
  h3 { margin: 0 0 .5rem; }
  p { margin: .45rem 0; }
  a { color: #a9d8ff; }
  .sources { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 260px), 1fr)); gap: .7rem; }
  article { padding: .8rem; border-radius: 10px; background: #15273d; }
  .note { color: #b7c8dc; font-size: .85rem; }
  .notice { color: #ffd78c; }
</style>
