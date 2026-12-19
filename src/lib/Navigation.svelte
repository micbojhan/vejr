<script>
  import { cities } from './cities.js';
  let { city } = $props();
</script>

<nav aria-label="Vejrsider" data-sveltekit-reload>
  {#each Object.values(cities) as place (place.id)}
    <a href={place.id === 'aarhus' ? '/' : `/?city=${place.id}`} aria-current={city.id === place.id ? 'page' : undefined}>{place.name}</a>
  {/each}
</nav>

<style>
  nav { display: flex; flex-wrap: wrap; gap: .5rem; margin-top: 1rem; }
  a { color: #edf5ff; background: #15273d; border: 1px solid #253a55; border-radius: 8px; padding: .5rem .8rem; text-decoration: none; }
  a:hover, a:focus-visible { background: #253a55; text-decoration: underline; }
  a[aria-current="page"] { background: #36506b; }
</style>
