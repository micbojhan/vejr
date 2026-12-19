<script>
  let { city, site, loading, error } = $props();

  function dateTime(value) {
    return new Date(value).toLocaleString('da-DK', {
      timeZone: 'Europe/Copenhagen', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit'
    });
  }
</script>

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
  {/if}
</section>

<style>
  section { padding: 1rem; border: 1px solid #253a55; border-radius: 14px; background: #101d2f; }
  h2 { margin: 0 0 1rem; }
  h3 { margin: 0 0 .75rem; }
  p { margin: .5rem 0; }
  .note { color: #b7c8dc; font-size: .85rem; }
  .notice { color: #ffd78c; }
  a { color: #a9d8ff; }
</style>
