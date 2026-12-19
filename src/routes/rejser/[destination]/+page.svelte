<script>
  import { dev } from '$app/environment';
  import Navigation from '../../../lib/Navigation.svelte';

  let { data } = $props();
  let failedImages = $state([]);
</script>

<svelte:head>
  <title>{data.destination.name} – Vejr</title>
</svelte:head>

<header>
  <h1>Vejr: {data.destination.name}</h1>
  <p>Sammenlign vejrudsigter fra Yr / Norsk Meteorologisk Institutt.</p>
  <Navigation city={{ id: '' }} />
</header>

<main>
  <div class="places">
    {#each data.destination.places as place (place.id)}
      <article>
        <h2>{place.name}</h2>
        {#if dev}
          <p role="status">Yrs meteogram er ikke tilgængeligt i udviklingstilstand.</p>
        {:else if failedImages.includes(place.id)}
          <p role="status">Meteogrammet kunne ikke hentes fra Yr.</p>
        {:else}
          <img
            src={`https://www.yr.no/nb/innhold/2-${place.id}/meteogram.svg`}
            alt={`Meteogram for ${place.name}`}
            onerror={() => failedImages = [...failedImages, place.id]}
          />
        {/if}
        <a href={`https://www.yr.no/nb/v%C3%A6rvarsel/daglig-tabell/2-${place.id}`}>Se hele vejrudsigten for {place.name} hos Yr</a>
        {#if place.pdf}
          <a href={place.pdf}>Udskriv prognosen for {place.name} (PDF)</a>
        {/if}
      </article>
    {/each}
  </div>
</main>

<style>
  :global(:root) { color-scheme: dark; }
  :global(*) { box-sizing: border-box; }
  :global(body) { margin: 0; min-height: 100vh; font: 16px/1.45 Segoe UI, Arial, sans-serif; color: #edf5ff; background: linear-gradient(145deg, #07111f, #0c2540); }
  header, main { max-width: 1160px; margin: 0 auto; padding: 1.25rem; }
  h1, h2, p { margin-top: 0; }
  header p { color: #9fb0c7; }
  .places { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 450px), 1fr)); gap: 1rem; }
  article { min-width: 0; overflow: hidden; border: 1px solid #253a55; border-radius: 14px; background: #101d2f; }
  h2 { margin: 0; padding: .9rem 1rem; }
  img { display: block; width: 100%; background: #edf4f7; }
  article p { padding: 1rem; }
  article a { display: block; color: #a9d8ff; padding: 1rem; }
</style>
