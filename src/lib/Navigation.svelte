<script>
  import { cities } from './cities.js';
  import { stations } from './stations.js';
  let { city, station, selectedStation = false, comparison = false } = $props();
</script>

<nav aria-label="Vejrsider" data-sveltekit-reload>
  <span>Byer:</span>
  {#each Object.values(cities) as place (place.id)}
    <a href={place.id === 'aarhus' ? '/' : `/?city=${place.id}`} aria-current={!comparison && !selectedStation && city?.id === place.id ? 'page' : undefined}>{place.name}</a>
  {/each}
  <a href="/sammenlign" aria-current={comparison ? 'page' : undefined}>Sammenlign byer</a>
</nav>
{#if city && !comparison && city.coverage?.dmi !== false}
  <details class="stations" open={selectedStation}>
    <summary>Vejrstationer</summary>
    <nav aria-label="Vejrstationer" data-sveltekit-reload>
      {#each Object.values(stations) as item (item.id)}
        <a href={`/?station=${item.id}`} aria-current={selectedStation && station?.id === item.id ? 'page' : undefined}>{item.name} <small>{item.id}</small></a>
      {/each}
    </nav>
  </details>
{/if}

<style>
  nav { display: flex; flex-wrap: wrap; gap: .5rem; margin-top: 1rem; }
  nav span { align-self: center; }
  .stations { margin-top: 1rem; }
  summary { color: #a9d8ff; cursor: pointer; }
  a { color: #edf5ff; background: #15273d; border: 1px solid #253a55; border-radius: 8px; padding: .5rem .8rem; text-decoration: none; }
  a:hover, a:focus-visible { background: #253a55; text-decoration: underline; }
  a[aria-current="page"] { background: #36506b; }
</style>
