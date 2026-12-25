<script>
  let { city, site, loading, error, today } = $props();

  let sun = $derived(site?.location?.data?.sun?.find((day) => day.date === today));
  let seaLevel = $derived(site?.seaLevel?.data);

  function latestObservation(values) {
    let latest;
    for (const item of values ?? []) {
      if (Date.parse(item.time) <= Date.now() && (!latest || Date.parse(item.time) > Date.parse(latest.time))) latest = item;
    }
    return latest;
  }

  function nextForecast(values) {
    let next;
    for (const item of values ?? []) {
      if (Date.parse(item.time) >= Date.now() && (!next || Date.parse(item.time) < Date.parse(next.time))) next = item;
    }
    return next;
  }

  let observation = $derived(latestObservation(seaLevel?.observations?.data?.values));
  let forecast = $derived(nextForecast(seaLevel?.forecast?.data?.values));

  function dateTime(value) {
    return new Date(value).toLocaleString('da-DK', {
      timeZone: city.timeZone, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit'
    });
  }

  function time(value) {
    return new Date(value).toLocaleTimeString('da-DK', {
      timeZone: city.timeZone, hour: '2-digit', minute: '2-digit'
    });
  }
</script>

<section aria-labelledby="dmi-overview-title">
  <h2 id="dmi-overview-title">DMI for {city.name}</h2>
  {#if loading}
    <p role="status">Henter DMI-data...</p>
  {:else if error}
    <p class="notice" role="status">DMI-data er ikke tilgængelige: {error}</p>
  {:else if site}
    <div class="cards">
      <article>
        <h3>Regionaludsigt</h3>
        {#if site.location.error}
          <p class="notice" role="status">Regionaludsigten er ikke tilgængelig: {site.location.error}</p>
        {:else}
          {#if site.location.data.regionalForecast}
            <p><strong>{site.location.data.regionalForecast.headline}</strong> · {site.location.data.regionalForecast.area}</p>
            <p>{site.location.data.regionalForecast.weatherForecast}</p>
            <p class="note">{site.location.data.regionalForecast.valid}</p>
          {:else}
            <p class="note">DMI har ingen regionaludsigt for dette sted.</p>
          {/if}
          {#if sun}
            <p>Solopgang {time(sun.localSunUp)} · Solnedgang {time(sun.localSunDown)} <span class="note">({sun.date})</span></p>
          {:else}
            <p class="note">Soltider for {today} er ikke tilgængelige.</p>
          {/if}
          <p class="note">Hentet {dateTime(site.location.retrievedAt)}</p>
        {/if}
      </article>
      <article>
        <h3>Varsler fra DMI</h3>
        {#if site.warnings.error}
          <p class="notice" role="status">Varsler kunne ikke hentes: {site.warnings.error}</p>
        {:else if site.warnings.data.warnings.length}
          <p>DMI-svaret indeholder {site.warnings.data.warnings.length} melding(er) for området.</p>
          <p class="note">Hentet {dateTime(site.warnings.retrievedAt)}</p>
        {:else}
          <p>DMI-svaret indeholder ingen varsler for området.</p>
          <p class="note">Hentet {dateTime(site.warnings.retrievedAt)}</p>
        {/if}
        <p><a href="https://www.dmi.dk/varsler">Se aktuelle varsler og detaljer hos DMI</a></p>
        <p class="note">Data opdateres ikke automatisk og erstatter ikke DMI's aktuelle varsler.</p>
      </article>
      {#if city.id === 'aarhus'}
        <article>
          <h3>Vandstand ved Aarhus Havn</h3>
          {#if site.seaLevel.error}
            <p class="notice" role="status">Vandstand er ikke tilgængelig: {site.seaLevel.error}</p>
          {:else}
            {#if seaLevel.observations.error}
              <p class="notice" role="status">Målinger kunne ikke hentes: {seaLevel.observations.error}</p>
            {:else if observation}
              <p>Seneste måling: <strong>{observation.value.toFixed(0)} cm</strong> · {dateTime(observation.time)}</p>
              <p class="note">Hentet {dateTime(seaLevel.observations.retrievedAt)}</p>
            {:else}
              <p class="notice" role="status">Ingen vandstandsmåling tilgængelig.</p>
            {/if}
            {#if seaLevel.forecast.error}
              <p class="notice" role="status">Prognosen kunne ikke hentes: {seaLevel.forecast.error}</p>
            {:else if forecast}
              <p>Næste prognose: <strong>{forecast.value.toFixed(0)} cm</strong> · {dateTime(forecast.time)}</p>
              <p class="note">Hentet {dateTime(seaLevel.forecast.retrievedAt)}</p>
            {:else}
              <p class="notice" role="status">Ingen kommende vandstandsprognose tilgængelig.</p>
            {/if}
            <p class="note">Centimeter i forhold til DVR90. Prognosen er ikke et officielt varsel.</p>
          {/if}
          <p><a href="https://www.dmi.dk/vandstand">Se vandstanden hos DMI</a></p>
        </article>
      {/if}
    </div>
  {/if}
</section>

<style>
  section { padding: 1rem; border: 1px solid #253a55; border-radius: 14px; background: #101d2f; }
  h2 { margin: 0 0 1rem; }
  h3 { margin: 0 0 .75rem; }
  p { margin: .5rem 0; }
  .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 300px), 1fr)); gap: .75rem; }
  article { padding: .9rem; border-radius: 10px; background: #15273d; min-width: 0; }
  .note { color: #b7c8dc; font-size: .85rem; }
  .notice { color: #ffd78c; }
  a { color: #a9d8ff; }
</style>
