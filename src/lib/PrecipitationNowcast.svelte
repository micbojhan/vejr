<script module>
  export function validRadarNowcast(result, cityId) {
    if (!result || result.cityId !== cityId || result.coverage !== 'unknown' ||
        !Number.isFinite(Date.parse(result.generatedAt)) ||
        !Number.isSafeInteger(result.windowStart) || !Number.isSafeInteger(result.windowEnd) ||
        result.windowEnd - result.windowStart !== 90 * 60 * 1000 ||
        !Array.isArray(result.frames)) return false;
    return result.frames.every((frame, index) => {
      if (!frame || !Number.isSafeInteger(frame.time) || frame.time < 0 ||
          typeof frame.capturedAt !== 'string' || !Number.isFinite(Date.parse(frame.capturedAt)) ||
          !frame.url?.startsWith('/api/dmi-radar-frames/') ||
          (index > 0 && frame.time < result.frames[index - 1].time)) return false;
      if (frame.kind === 'observation') {
        return frame.time <= result.windowStart && frame.time >= result.windowStart - 90 * 60 * 1000 &&
          frame.url === `/api/dmi-radar-frames/${frame.time}`;
      }
      if (frame.kind === 'forecast') {
        return Number.isSafeInteger(frame.referenceTime) &&
          frame.referenceTime <= result.windowStart &&
          frame.referenceTime >= result.windowStart - 30 * 60 * 1000 &&
          frame.time > result.windowStart && frame.time <= result.windowEnd &&
          frame.url === `/api/dmi-radar-frames/forecast-${frame.referenceTime}-${frame.time}`;
      }
      return false;
    });
  }
</script>

<script>
  import { onMount } from 'svelte';
  import { reportWeatherErrors } from './weather-errors.svelte.js';

  let { city, endpoint = '/api/radar-nowcast', nowcast = null } = $props();
  let data = $state(nowcast);
  let error = $state(null);
  let loading = $state(!nowcast && city?.id === 'aarhus');
  let selectedIndex = $state(0);
  let imageError = $state(false);
  let controller;
  let pending = $state(false);
  let destroyed = false;
  reportWeatherErrors('precipitation-nowcast', () => [
    error && `Radarfremskrivning: ${error}`,
    imageError && 'Radarfremskrivning: Billedet kunne ikke vises.'
  ]);

  const supported = $derived(city?.id === 'aarhus');
  const observations = $derived(data?.frames?.filter((frame) => frame.kind === 'observation') ?? []);
  const forecasts = $derived(data?.frames?.filter((frame) => frame.kind === 'forecast') ?? []);
  const selected = $derived(data?.frames?.[selectedIndex] ?? null);
  const formatTime = (value) => new Date(value).toLocaleString('da-DK', {
    timeZone: 'Europe/Copenhagen', weekday: 'short', hour: '2-digit', minute: '2-digit'
  });
  const kindLabel = (frame) => frame.kind === 'observation' ? 'Observation' : 'Prognose';

  function selectFrame(index) {
    selectedIndex = index;
    imageError = false;
  }

  async function refresh() {
    if (!supported || document.hidden || pending) return;
    pending = true;
    const request = new AbortController();
    controller = request;
    const requestUrl = new URL(endpoint, window.location.origin);
    requestUrl.searchParams.set('city', city.id);
    loading = !data;
    error = null;
    try {
      const response = await fetch(requestUrl, { signal: request.signal });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
      if (!validRadarNowcast(result, city.id)) throw new Error('Ugyldig radartidslinje');
      if (destroyed || request.signal.aborted) return;
      const previousUrl = data?.frames?.[selectedIndex]?.url;
      data = result;
      const previousIndex = previousUrl ? result.frames.findIndex((frame) => frame.url === previousUrl) : -1;
      const lastObservation = result.frames.findLastIndex((frame) => frame.kind === 'observation');
      selectedIndex = previousIndex >= 0 ? previousIndex : lastObservation >= 0 ? lastObservation : 0;
      imageError = false;
    } catch (cause) {
      if (!request.signal.aborted && !destroyed) error = cause instanceof Error ? cause.message : 'Ukendt fejl';
    } finally {
      if (controller === request) controller = undefined;
      pending = false;
      if (!destroyed && !request.signal.aborted) loading = false;
    }
  }

  onMount(() => {
    function onVisibilityChange() {
      if (!document.hidden) refresh();
    }
    refresh();
    const timer = setInterval(refresh, 5 * 60 * 1000);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      destroyed = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      controller?.abort();
    };
  });
</script>

<section aria-labelledby="precipitation-nowcast-title">
  <h2 id="precipitation-nowcast-title">Nedbør nu og de næste 90 minutter</h2>
  {#if !supported}
    <p role="status">Denne visning er ikke understøttet for {city?.name ?? 'den valgte by'}. Den understøtter foreløbig kun Aarhus; dækning og tilgængelige billeder kan variere.</p>
  {:else}
    <button onclick={refresh} disabled={pending}>Opdater radardata</button>
    {#if loading && !data}
    <p role="status">Henter DMI’s radarobservationer og fremskrivninger …</p>
    {:else if data && !validRadarNowcast(data, city.id)}
    <p role="status">Radartidslinjen er ugyldig. Nedbørsforholdene er ukendte.</p>
    {:else if data}
    {#if loading}<p class="note" role="status">Opdaterer radardata …</p>{/if}
    {#if error}<p class="notice" role="status">Opdateringen mislykkedes; tidligere data vises stadig ({error}).</p>{/if}
    {:else if error}
    <p role="status">Radartidslinjen er ikke tilgængelig ({error}). Nedbørsforholdene er ukendte.</p>
    {:else}
    <p role="status">Afventer radardata.</p>
    {/if}
  {/if}
  {#if supported && data && validRadarNowcast(data, city.id) && data.frames.length === 0}
    <p role="status">Der er ingen tilgængelige DMI-radarbilleder for tidsrummet. Nedbørsforholdene er ukendte.</p>
  {:else if supported && data && validRadarNowcast(data, city.id)}
    <p class="note">Hvert tidspunkt er mærket som <strong>observation</strong> eller <strong>prognose</strong>. Der vises kun indsamlede billeder; manglende tidspunkter udfyldes ikke.</p>
    <div class="timeline" aria-label="DMI-radartidslinje">
      {#each data.frames as frame, index}
        <button type="button" class:active={index === selectedIndex} aria-pressed={index === selectedIndex} onclick={() => selectFrame(index)}>
          <span>{kindLabel(frame)}</span>
          <time datetime={new Date(frame.time).toISOString()}>{formatTime(frame.time)}</time>
        </button>
      {/each}
    </div>
    {#if selected}
      <p class="selected-time"><strong>{kindLabel(selected)} – {formatTime(selected.time)}</strong></p>
      <p class="note">Billeddata hentet: {selected.capturedAt
        ? formatTime(Date.parse(selected.capturedAt))
        : 'ukendt'}.</p>
      {#if imageError}
        <p class="notice" role="status">Dette radarbillede kunne ikke hentes. Det er ikke tegn på tørvejr.</p>
      {:else}
        <img src={selected.url} alt={`DMI-radarkort, ${kindLabel(selected).toLowerCase()} ${formatTime(selected.time)}`} onerror={() => imageError = true} />
      {/if}
      {#if selected.kind === 'forecast'}
        <p class="note">Prognosens referencetid: {formatTime(selected.referenceTime)}.</p>
      {/if}
    {/if}
    {#if !observations.length}
      <p class="notice" role="status">Der er ingen observationer fra de seneste 90 minutter; de aktuelle forhold er ukendte.</p>
    {/if}
    {#if !forecasts.length}
      <p class="notice" role="status">Ingen prognosebilleder er tilgængelige for de næste 90 minutter; fremtidige forhold er ukendte.</p>
    {/if}
  {/if}
  {#if supported && !selected}<p class="note">Billeddata hentet: ukendt.</p>{/if}
  <p class="note">DMI’s farver vises direkte; de omsættes ikke til nedbørsmængder her. Radardækning er ukendt for hvert enkelt billede, og fravær af farver eller billeder må ikke læses som tørvejr. Billedet er et landsdækkende DMI-radarudsnit, ikke et lokalt 10 km-kort. <a href="https://www.dmi.dk/#radar">Åbn DMI’s radarkort</a>.</p>
</section>

<style>
  section { margin-bottom: 1rem; padding: 1rem; border: 1px solid #36506b; border-radius: 14px; background: #101d2f; }
  h2 { margin: 0 0 .5rem; font-size: 1.15rem; }
  p { margin: .5rem 0; }
  .note { color: #b7c8dc; font-size: .85rem; }
  .notice { color: #ffd78c; }
  .timeline { display: flex; gap: .4rem; overflow-x: auto; padding: .5rem 0; }
  button { display: grid; gap: .2rem; flex: 0 0 auto; padding: .5rem; border: 1px solid #71839a; border-radius: 6px; background: #15273d; color: #edf5ff; cursor: pointer; }
  button.active { border-color: #ffb861; }
  button span { font-size: .8rem; font-weight: 700; }
  time { font-size: .8rem; }
  img { display: block; width: min(100%, 560px); height: auto; background: #edf4f7; }
  a { color: #a9d8ff; }
</style>
