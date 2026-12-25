<script>
  import { onMount } from 'svelte';
  import { reportWeatherErrors } from './weather-errors.svelte.js';

  let forecast = $state(null);
  let error = $state(null);
  let loading = $state(true);
  let permission = $state('unsupported');
  let notificationError = $state(null);
  let notified = false;
  let pending = false;
  reportWeatherErrors('rain-alert', () => [
    error && `Regnvarsel: ${error}`,
    notificationError && `Regnvarsel: ${notificationError}`
  ]);

  const time = (value) => new Date(value).toLocaleTimeString('da-DK', {
    timeZone: 'Europe/Copenhagen', hour: '2-digit', minute: '2-digit'
  });

  function notify() {
    if (!forecast?.firstRain || permission !== 'granted' || notified) return;
    try {
      new Notification('Mulig regn nær Aarhus', {
        body: `DMI's radarfremskrivning viser mulig nedbør nær Aarhus kl. ${time(forecast.firstRain)}.`
      });
      notified = true;
      notificationError = null;
    } catch {
      notificationError = 'Browserbeskeden kunne ikke vises. Advarslen vises stadig her i appen.';
    }
  }

  async function enableNotifications() {
    try {
      permission = await Notification.requestPermission();
      if (permission === 'granted') notify();
    } catch {
      notificationError = 'Tilladelsen til browserbeskeder kunne ikke indhentes.';
    }
  }

  onMount(() => {
    if ('Notification' in window) permission = Notification.permission;

    async function refresh() {
      if (document.hidden || pending) return;
      pending = true;
      forecast = null;
      error = null;
      loading = true;
      try {
        const response = await fetch('/api/rain-alert');
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
        forecast = result;
        error = null;
        if (!result.firstRain) notified = false;
        notify();
      } catch (cause) {
        forecast = null;
        error = cause instanceof Error ? cause.message : 'Ukendt fejl ved regnadvarslen.';
      } finally {
        loading = false;
        pending = false;
      }
    }

    function onVisibilityChange() {
      if (!document.hidden) refresh();
    }
    refresh();
    const timer = setInterval(refresh, 5 * 60 * 1000);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  });
</script>

<section class={{ warning: !!forecast?.firstRain }} aria-labelledby="rain-alert-title">
  <h2 id="rain-alert-title">Regnadvarsel for Aarhus</h2>
  <div role="status" aria-live="polite">
    {#if loading}
      <p>Undersøger DMI’s radarfremskrivning...</p>
    {:else if error}
      <p class="attention">{error}</p>
    {:else if forecast?.firstRain}
      <p class="attention"><strong>Mulig nedbør nær Aarhus kl. {time(forecast.firstRain)}.</strong></p>
    {:else if forecast}
      <p>Ingen genkendelige nedbørsfarver fundet i området frem til kl. {time(forecast.checkedUntil)}.</p>
    {/if}
    {#if forecast?.incomplete}
      <p class="attention">DMI’s kort kunne kun undersøges frem til kl. {time(forecast.checkedUntil)}. Resten af fremskrivningen er ukendt.</p>
    {/if}
  </div>
  {#if forecast}<p class="detail">DMI’s fremskrivning er baseret på data fra kl. {time(forecast.referenceTime)}.</p>{/if}
  <p class="detail">Vejledende vurdering af DMI’s kortfarver i et område ca. 10 km fra Aarhus’ centrum i hver retning. Nedbør kan overses; dette er ikke et officielt varsel. Kontrollen kører kun, mens siden er synlig.</p>
  {#if permission === 'default'}
    <button onclick={enableNotifications}>Slå browserbeskeder til</button>
  {:else if permission === 'granted'}
    <p class="detail">Browserbeskeder er slået til, mens siden er synlig.</p>
  {:else if permission === 'denied'}
    <p class="detail">Browserbeskeder er blokeret i browserens indstillinger.</p>
  {:else}
    <p class="detail">Denne browser understøtter ikke browserbeskeder her.</p>
  {/if}
  {#if notificationError}<p class="attention" role="status">{notificationError}</p>{/if}
  <a href="https://www.dmi.dk/#radar">Se DMI’s radarkort</a>
</section>

<style>
  section { margin-bottom: 1rem; padding: 1rem; border: 1px solid #36506b; border-radius: 14px; background: #101d2f; }
  section.warning { border-color: #ffb861; }
  h2 { margin: 0 0 .5rem; font-size: 1.15rem; }
  p { margin: .4rem 0; }
  .attention { color: #ffd78c; }
  .detail { color: #b7c8dc; font-size: .85rem; }
  button { margin: .3rem .6rem .3rem 0; padding: .5rem .75rem; border: 1px solid #a9d8ff; border-radius: 6px; background: #15273d; color: #edf5ff; cursor: pointer; }
  a { color: #a9d8ff; }
</style>
