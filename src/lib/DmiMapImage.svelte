<script module>
  export function preservesFramesAfterFailedRefresh(previousFrames, loadedFrames) {
    return previousFrames.length > 0 && loadedFrames.length === 0;
  }
</script>

<script>
  import { onMount } from 'svelte';
  import { DMI_ANIMATION_INTERVAL_MS, preloadSatelliteFrames } from './satellite-player.js';
  import { reportWeatherErrors } from './weather-errors.svelte.js';
  import { nearestMapFrameIndex } from './map-timeline.js';

  let { type, alt, requestedTime = null, onTimelineChange } = $props();
  let frames = $state([]);
  let index = $state(0);
  let loading = $state(true);
  let error = $state(null);
  let playing = $state(false);
  let autoplay = !Number.isFinite(requestedTime);
  let images = [];
  let controller;
  let failed = $state(0);
  let frameError = $state(false);
  let pending = false;
  let destroyed = false;
  let animationTimer;
  const frame = $derived(frames[index]);
  reportWeatherErrors(`dmi-image-${type}`, () => [
    error && `${alt}: ${error}`,
    frameError && `${alt}: Billedet kunne ikke vises.`,
    failed && `${alt}: ${failed} billeder kunne ikke indlæses.`
  ]);
  $effect(() => {
    onTimelineChange?.({
      times: frames.map((item) => item.time), index, playing, loading: loading || frameError,
      source: alt, dataRetrievedAt: Number.isSafeInteger(frame?.time) ? frame.time : null,
      select: selectTimelineIndex, toggle, refresh: loadFrames
    });
  });

  function selectTimelineIndex(nextIndex) {
    autoplay = false;
    stop();
    index = nextIndex;
    frameError = false;
  }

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
      autoplay = false;
      stop();
      return;
    }
    autoplay = true;
    start();
  }

  function start() {
    if (!autoplay || playing || loading || frameError || frames.length < 2 || document.hidden) return;
    playing = true;
    animationTimer = setInterval(() => {
      index = (index + 1) % frames.length;
      frameError = false;
    }, DMI_ANIMATION_INTERVAL_MS);
  }

  async function loadFrames() {
    if (pending || document.hidden) return;
    pending = true;
    loading = true;
    stop();
    const request = new AbortController();
    controller = request;
    const previousUrl = frame?.url;
    const desiredTime = frame?.time ?? requestedTime;
    try {
      const response = await fetch(`/api/dmi-map-images/${type}/frames`, { signal: request.signal });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
      if (!Array.isArray(result.frames) || result.frames.some((item) =>
        !Number.isSafeInteger(item?.id) || !Number.isSafeInteger(item?.time) ||
        item?.url !== `/api/dmi-map-images/${type}/frame-${item.id}`
      )) throw new Error('DMI returnerede en ugyldig billedtidslinje');
      if (destroyed || document.hidden) return;
      const loaded = await preloadSatelliteFrames(result.frames, {
        signal: request.signal,
        onFrame: ({ frame: loadedFrame, image }) => {
          if (destroyed || request.signal.aborted) return;
          if (previousUrl) return;
          images.push(image);
          frames = [...frames.filter((item) => item.id !== loadedFrame.id), loadedFrame]
            .sort((a, b) => a.time - b.time);
          index = frames.length - 1;
        }
      });
      if (destroyed || request.signal.aborted) return;
      if (preservesFramesAfterFailedRefresh(frames, loaded.loaded)) {
        throw new Error('DMI-billederne kunne ikke opdateres');
      }
      images = loaded.loaded.map((item) => item.image);
      frames = loaded.loaded.map((item) => item.frame);
      failed = loaded.failed;
      const previousIndex = frames.findIndex((item) => item.url === previousUrl);
      index = previousIndex >= 0 ? previousIndex : Math.max(0, nearestMapFrameIndex(frames.map((item) => item.time), desiredTime));
      error = null;
      frameError = false;
      if (frames.length < 2) stop();
    } catch (cause) {
      if (!destroyed && !request.signal.aborted) {
        stop();
        error = cause instanceof Error ? cause.message : 'Ukendt fejl ved DMI-kortbilledet.';
      }
    } finally {
      loading = false;
      pending = false;
      controller = undefined;
      if (!destroyed) start();
    }
  }

  onMount(() => {
    loadFrames();
    const timer = setInterval(loadFrames, 60 * 1000);
    function onVisibilityChange() {
      if (document.hidden) {
        stop();
        controller?.abort();
      }
      else loadFrames();
    }
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      destroyed = true;
      controller?.abort();
      stop();
      images = [];
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  });
</script>

{#if frame}
  <img class="weather-image" src={frame.url} alt={`${alt} · ${displayTime(frame.time)}`} onerror={() => { stop(); frameError = true; }} />
  {#if !onTimelineChange}<div class="controls">
    <button onclick={loadFrames} disabled={loading}>Opdater dette kort</button>
    <button onclick={toggle} disabled={loading || frameError || frames.length < 2}>{playing ? 'Pause' : 'Afspil'}</button>
    <label for={`${type}-image-time`}>Tidspunkt</label>
    <input id={`${type}-image-time`} type="range" min="0" max={frames.length - 1} step="1" value={index} disabled={loading || frames.length < 2} oninput={(event) => selectTimelineIndex(Number(event.currentTarget.value))} />
    <output for={`${type}-image-time`}>{displayTime(frame.time)}</output>
  </div>{/if}
  {#if loading}<p class="note" role="status">Opdaterer DMI-billeder …</p>{/if}
  {#if !onTimelineChange}<p class="note">Billeddata hentet: {Number.isSafeInteger(frame.time) ? displayTime(frame.time) : 'ukendt'}.</p>{/if}
  {#if frameError}<p class="notice" role="status">Billedet kunne ikke vises.</p>{/if}
{:else if loading}
  <p class="note" role="status">Henter arkiverede DMI-billeder …</p>
{:else if !error}
  <p class="note" role="status">Der er endnu ikke arkiveret DMI-billeder. Indsamlingen gemmer ét nyt billede cirka hvert 15. minut i 24 timer.</p>
{/if}
{#if error}<p class="notice" role="status">DMI-billedet kunne ikke {frame ? 'opdateres; tidligere billeder vises stadig' : 'hentes fra det lokale arkiv'}: {error}.</p>{/if}
{#if failed}<p class="notice" role="status">{failed} kortbillede(r) kunne ikke indlæses og er udeladt.</p>{/if}
{#if !onTimelineChange && !frame}<p class="note">Billeddata hentet: ukendt.</p>{/if}

<style>
  .weather-image { display: block; width: 100%; max-height: 420px; object-fit: contain; background: #edf4f7; margin: .5rem 0; }
  .controls { display: flex; flex-wrap: wrap; align-items: center; gap: .75rem; margin-top: .75rem; }
  .controls input { flex: 1 1 180px; }
  .note { color: #b7c8dc; font-size: .85rem; }
  .notice { color: #ffd78c; }
  button { padding: .5rem .75rem; border: 1px solid #a9d8ff; border-radius: 6px; background: #15273d; color: #edf5ff; cursor: pointer; }
  button:disabled { opacity: .5; cursor: default; }
</style>
