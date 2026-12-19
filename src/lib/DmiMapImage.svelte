<script>
  import { onMount } from 'svelte';

  let { type, alt } = $props();
  let frames = $state([]);
  let index = $state(0);
  let loading = $state(true);
  let error = $state(null);
  let playing = $state(false);
  let frameError = $state(false);
  let pending = false;
  let destroyed = false;
  let animationTimer;
  const frame = $derived(frames[index]);

  function displayTime(value) {
    return new Date(value).toLocaleString('da-DK', {
      timeZone: 'Europe/Copenhagen', weekday: 'short', day: 'numeric', month: 'short',
      hour: '2-digit', minute: '2-digit'
    });
  }

  function stop() {
    clearInterval(animationTimer);
    animationTimer = undefined;
    playing = false;
  }

  function toggle() {
    if (playing) {
      stop();
      return;
    }
    if (frames.length < 2) return;
    playing = true;
    animationTimer = setInterval(() => {
      index = (index + 1) % frames.length;
      frameError = false;
    }, 1500);
  }

  async function loadFrames() {
    if (pending || document.hidden) return;
    pending = true;
    loading = true;
    try {
      const response = await fetch(`/api/dmi-map-images/${type}/frames`);
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
      if (!Array.isArray(result.frames) || result.frames.some((item) =>
        !Number.isSafeInteger(item?.id) || !Number.isSafeInteger(item?.time) ||
        item?.url !== `/api/dmi-map-images/${type}/frame-${item.id}`
      )) throw new Error('DMI returnerede en ugyldig billedtidslinje');
      if (destroyed || document.hidden) return;
      frames = result.frames;
      index = Math.max(0, frames.length - 1);
      error = null;
      frameError = false;
      if (frames.length < 2) stop();
    } catch (cause) {
      if (!destroyed) {
        stop();
        frames = [];
        error = cause instanceof Error ? cause.message : 'Ukendt fejl ved DMI-kortbilledet.';
      }
    } finally {
      loading = false;
      pending = false;
    }
  }

  onMount(() => {
    loadFrames();
    const timer = setInterval(loadFrames, 10 * 60 * 1000);
    function onVisibilityChange() {
      if (document.hidden) stop();
      else loadFrames();
    }
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      destroyed = true;
      stop();
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  });
</script>

{#if error}
  <p class="notice" role="status">DMI-billedet kunne ikke hentes fra det lokale arkiv.</p>
{:else if frame}
  <img class="weather-image" src={frame.url} alt={`${alt} · ${displayTime(frame.time)}`} loading="lazy" onerror={() => frameError = true} />
  <div class="controls">
    <button onclick={toggle} disabled={frames.length < 2}>{playing ? 'Pause' : 'Afspil'}</button>
    <label for={`${type}-image-time`}>Tidspunkt</label>
    <input id={`${type}-image-time`} type="range" min="0" max={frames.length - 1} step="1" value={index} disabled={frames.length < 2} oninput={(event) => { stop(); index = Number(event.currentTarget.value); frameError = false; }} />
    <output for={`${type}-image-time`}>{displayTime(frame.time)}</output>
  </div>
  {#if frameError}<p class="notice" role="status">Billedet kunne ikke vises.</p>{/if}
{:else if loading}
  <p class="note" role="status">Henter arkiverede DMI-billeder …</p>
{:else}
  <p class="note" role="status">Der er endnu ikke arkiveret DMI-billeder. Indsamlingen gemmer ét nyt billede cirka hvert 15. minut i 24 timer.</p>
{/if}

<style>
  .weather-image { display: block; width: 100%; max-height: 420px; object-fit: contain; background: #edf4f7; margin: .5rem 0; }
  .controls { display: flex; flex-wrap: wrap; align-items: center; gap: .75rem; margin-top: .75rem; }
  .controls input { flex: 1 1 180px; }
  .note { color: #b7c8dc; font-size: .85rem; }
  .notice { color: #ffd78c; }
  button { padding: .5rem .75rem; border: 1px solid #a9d8ff; border-radius: 6px; background: #15273d; color: #edf5ff; cursor: pointer; }
  button:disabled { opacity: .5; cursor: default; }
</style>
