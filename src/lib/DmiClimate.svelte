<script>
  let { city, climate, loading, error } = $props();

  function latest(result) {
    const points = result?.data?.points ?? [];
    return [...points].sort((a, b) => Date.parse(b.to) - Date.parse(a.to) ||
      (Date.parse(b.created) || 0) - (Date.parse(a.created) || 0))[0];
  }

  function time(value) {
    return new Date(value).toLocaleString('da-DK', {
      timeZone: 'Europe/Copenhagen', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit'
    });
  }

  let temperature = $derived(latest(climate?.mean_temp));
  let precipitation = $derived(latest(climate?.acc_precip));
  let wind = $derived(latest(climate?.mean_wind_speed));
</script>

<section aria-labelledby="climate-title">
  <div class="heading"><h2 id="climate-title">Faktisk vejr fra DMI</h2><span>Kommuneværdier</span></div>
  <div class="body">
    <p>DMI's kommuneværdier{climate?.municipality?.name ? ` for ${climate.municipality.name} Kommune` : ''} er beregnet over et område, ikke målinger på {city.name}s præcise placering. Tallene kan ændres efter kvalitetskontrol.</p>
    {#if loading}
      <p role="status">Henter DMI's klimadata...</p>
    {:else if error || climate?.error}
      <p role="status">Klimadata er ikke tilgængelige: {error ?? climate.error}</p>
    {:else}
      {#each [
        { label: 'Middeltemperatur', unit: '°C', point: temperature, result: climate?.mean_temp },
        { label: 'Nedbør', unit: 'mm', point: precipitation, result: climate?.acc_precip },
        { label: 'Middelvind', unit: 'm/s', point: wind, result: climate?.mean_wind_speed }
      ] as item}
        <p>
          <strong>{item.label}:</strong>
          {#if item.point}
            {item.point.value.toFixed(1)} {item.unit} · {time(item.point.from)}–{time(item.point.to)}
          {:else if item.result?.error}
            Ikke tilgængelig ({item.result.error})
          {:else}
            Ingen værdier endnu.
          {/if}
        </p>
      {/each}
    {/if}
    <p class="note">Kilde: <a href="https://www.dmi.dk/friedata/dokumentation/climate-data">DMI klimadata</a>. Temperatur og vind er timegennemsnit, og nedbør er akkumuleret i det viste interval.</p>
  </div>
</section>

<style>
  section { border: 1px solid #253a55; border-radius: 14px; background: #101d2f; overflow: hidden; }
  .heading { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: .5rem; padding: .9rem 1rem; border-bottom: 1px solid #253a55; }
  h2 { margin: 0; }
  .heading span, .note { color: #b7c8dc; }
  .body { padding: 1rem; }
  .note { font-size: .85rem; }
  a { color: #a9d8ff; }
</style>
