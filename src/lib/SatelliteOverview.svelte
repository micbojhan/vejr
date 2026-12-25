<script>
  import { onMount } from 'svelte';
  import { cities } from './cities.js';
  import { DMI_ANIMATION_INTERVAL_MS, preloadSatelliteFrames, satellitePosition, validSatelliteFrames } from './satellite-player.js';
  import { reportWeatherErrors } from './weather-errors.svelte.js';
  import { nearestMapFrameIndex } from './map-timeline.js';

  let { city, requestedTime = null, onTimelineChange } = $props();
  const layers = [
    { id: 'sattest', name: 'Satellit' },
    { id: 'msg_hrv', name: 'Synligt lys (HRV)' },
    { id: 'msg_ir', name: 'Infrarød' },
    { id: 'cloud_top', name: 'Skyernes top' },
    { id: 'hr_overview', name: 'Højopløselig oversigt' }
  ];
  const markers = Object.values(cities).filter((item) => item.coverage?.dmi !== false)
    .map((item) => ({ ...item, position: satellitePosition(item) }));
  const zoomLevels = [1, 1.5, 2, 3];
  let layer = $state('sattest');
  let frames = $state([]);
  let images = [];
  let index = $state(0);
  let zoomIndex = $state(0);
  let playing = $state(false);
  let autoplay = !Number.isFinite(requestedTime);
  let loading = $state(true);
  let progress = $state('');
  let error = $state(null);
  let failed = $state(0);
  let imageError = $state(false);
  let timer;
  let controller;
  let destroyed = false;
  let frame = $derived(frames[index]);
  let selectedPosition = $derived(satellitePosition(city));
  reportWeatherErrors('satellite', () => [
    error && `DMI satellit: ${error}`,
    imageError && 'DMI satellit: Billedet kunne ikke vises.',
    failed && `DMI satellit: ${failed} billeder kunne ikke indlæses.`
  ]);
  $effect(() => {
    onTimelineChange?.({
      times: frames.map((item) => item.time), index, playing, loading: loading || imageError,
      source: 'DMI satellit · observation',
      dataRetrievedAt: Number.isSafeInteger(frame?.capturedAt) ? frame.capturedAt : null,
      select: selectTimelineIndex, toggle, refresh: loadFrames
    });
  });

  function selectTimelineIndex(nextIndex) {
    autoplay = false;
    stop();
    index = nextIndex;
    imageError = false;
  }

  function displayTime(value) {
    return new Date(value).toLocaleString('da-DK', {
      timeZone: 'Europe/Copenhagen', weekday: 'short', day: 'numeric', month: 'short',
      hour: '2-digit', minute: '2-digit'
    });
  }

  function stop() {
    clearInterval(timer);
    timer = undefined;
    playing = false;
  }

  function toggle() {
    if (playing) {
      autoplay = false;
      stop();
    } else {
      autoplay = true;
      start();
    }
  }

  function start() {
    if (autoplay && !playing && !loading && !imageError && frames.length > 1 && !document.hidden) {
      playing = true;
      timer = setInterval(() => { index = (index + 1) % frames.length; }, DMI_ANIMATION_INTERVAL_MS);
    }
  }

  async function loadFrames() {
    if (document.hidden || destroyed) return;
    controller?.abort();
    const request = new AbortController();
    controller = request;
    const requestedLayer = layer;
    const desiredTime = frame?.time ?? requestedTime;
    const previousUrl = frame?.url.startsWith(`/api/dmi-satellite-frames/${requestedLayer}/`) ? frame.url : undefined;
    stop();
    loading = true;
    error = null;
    failed = 0;
    imageError = false;
    progress = '';
    if (!previousUrl) {
      frames = [];
      images = [];
    }
    try {
      const response = await fetch(`/api/dmi-satellite-frames/${requestedLayer}`, { signal: request.signal });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
      if (!validSatelliteFrames(requestedLayer, result?.frames)) throw new Error('Ugyldig satellittidslinje');
      const preloaded = await preloadSatelliteFrames(result.frames, {
        signal: request.signal,
        onProgress: (done, total) => { if (!request.signal.aborted) progress = `${done} af ${total}`; },
        onFrame: ({ frame: loadedFrame, image }) => {
          if (request.signal.aborted || destroyed) return;
          if (previousUrl) return;
          images.push(image);
          frames = [...frames, loadedFrame].sort((a, b) => a.time - b.time);
          index = frames.length - 1;
        }
      });
      if (request.signal.aborted || destroyed) return;
      if (frames.length && !preloaded.loaded.length) throw new Error('Ingen satellitbilleder kunne opdateres');
      images = preloaded.loaded.map((item) => item.image);
      frames = preloaded.loaded.map((item) => item.frame);
      failed = preloaded.failed;
      const previousIndex = frames.findIndex((item) => item.url === previousUrl);
      index = previousIndex >= 0 ? previousIndex : Math.max(0, nearestMapFrameIndex(frames.map((item) => item.time), desiredTime));
    } catch (cause) {
      if (!request.signal.aborted && !destroyed) {
        error = cause instanceof Error ? cause.message : 'Ukendt fejl ved satellitkortet';
      }
    } finally {
      if (controller === request) {
        loading = false;
        controller = undefined;
        start();
      }
    }
  }

  onMount(() => {
    loadFrames();
    const refresh = setInterval(loadFrames, 60 * 1000);
    function onVisibilityChange() {
      if (document.hidden) {
        stop();
        controller?.abort();
      } else loadFrames();
    }
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      destroyed = true;
      controller?.abort();
      stop();
      clearInterval(refresh);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      images = [];
    };
  });
</script>

<div class="satellite">
  <div class="controls">
    <label for="satellite-layer">Billedtype</label>
    <select id="satellite-layer" value={layer} onchange={(event) => { layer = event.currentTarget.value; loadFrames(); }}>
      {#each layers as option}<option value={option.id}>{option.name}</option>{/each}
    </select>
    <span>Zoom</span>
    <button aria-label="Zoom ud" disabled={zoomIndex === 0} onclick={() => zoomIndex--}>−</button>
    <output aria-label="Zoomniveau">{zoomLevels[zoomIndex]}×</output>
    <button aria-label="Zoom ind" disabled={zoomIndex === zoomLevels.length - 1} onclick={() => zoomIndex++}>+</button>
  </div>
  {#if frame}
    <p class="note" aria-label="Antal satellitbilleder">Billede {index + 1} af {frames.length}</p>
    <div class="viewport" role="region" aria-label={`DMI-satellitkort med ${city.name} markeret`}>
      <div class="map" style:transform={`scale(${zoomLevels[zoomIndex]})`} style:transform-origin={`${selectedPosition.x}% ${selectedPosition.y}%`}>
        <img src={frame.url} alt={`DMI satellit, ${displayTime(frame.time)}`} onerror={() => { stop(); imageError = true; }} />
        {#each markers as marker (marker.id)}
          <div class={['marker', { selected: marker.id === city.id }]} style:left={`${marker.position.x}%`} style:top={`${marker.position.y}%`} style:transform={`translate(-50%, -50%) scale(${1 / zoomLevels[zoomIndex]})`} title={marker.name} aria-label={marker.name}>
            {#if marker.id === city.id}<span>{marker.name}</span>{/if}
          </div>
        {/each}
      </div>
    </div>
    {#if !onTimelineChange}<div class="controls">
      <button onclick={loadFrames} disabled={loading}>Opdater dette kort</button>
      <button onclick={toggle} disabled={loading || frames.length < 2 || imageError}>{playing ? 'Pause' : 'Afspil'}</button>
      <label for="satellite-time">Tidspunkt</label>
      <input id="satellite-time" type="range" min="0" max={frames.length - 1} step="1" value={index} disabled={loading || frames.length < 2} oninput={(event) => selectTimelineIndex(Number(event.currentTarget.value))} />
      <output for="satellite-time" aria-live="polite">{displayTime(frame.time)}</output>
    </div>{/if}
    {#if !onTimelineChange}<p class="note">Billeddata hentet: {Number.isSafeInteger(frame.capturedAt) ? displayTime(frame.capturedAt) : 'ukendt'}.</p>{/if}
    {#if loading}<p class="note" role="status">Forindlæser øvrige satellitbilleder {progress} …</p>{/if}
    {#if imageError}<p class="notice" role="status">Satellitbilledet kunne ikke vises.</p>{/if}
  {:else if loading}
    <p class="note" role="status">Forindlæser satellitbilleder {progress} …</p>
  {:else if !error && !failed}
    <p class="note" role="status">Der er ingen satellitbilleder i arkivet for denne billedtype. Indsamlingen kan være stoppet eller have fejlet; se “Drift og dataindsamling”.</p>
  {/if}
  {#if error}<p class="notice" role="status">Satellittidslinjen kunne ikke {frame ? 'opdateres; tidligere billeder vises stadig' : 'hentes'}: {error}.</p>{/if}
  {#if failed}<p class="notice" role="status">{failed} satellitbillede(r) kunne ikke indlæses og er udeladt af animationen.</p>{/if}
  {#if !onTimelineChange && !frame}<p class="note">Billeddata hentet: ukendt.</p>{/if}
  <p class="note">Tidspunkterne er DMI’s observationstidspunkter. Zoom forstørrer det arkiverede billede; flere detaljer hentes ikke. Kilde: <a href="https://www.dmi.dk/satellitbilleder/">DMI</a>.</p>
</div>

<style>
  .satellite { padding: .75rem; }
  .controls { display: flex; flex-wrap: wrap; align-items: center; gap: .6rem; margin-bottom: .75rem; }
  .controls input { flex: 1 1 150px; }
  .viewport { width: min(100%, 512px); aspect-ratio: 1; overflow: hidden; background: #edf4f7; margin: .5rem auto; }
  .map { width: 100%; height: 100%; position: relative; }
  .map img { display: block; width: 100%; height: 100%; }
  .marker { position: absolute; width: 11px; height: 11px; border: 2px solid white; border-radius: 50%; background: #dc2626; }
  .marker span { position: absolute; bottom: 12px; left: 50%; transform: translateX(-50%); color: #fff; background: #15273d; padding: 1px 4px; border-radius: 3px; white-space: nowrap; font-size: .75rem; }
  .marker.selected { z-index: 1; }
  .note { color: #b7c8dc; font-size: .85rem; }
  .notice { color: #ffd78c; }
  button, select { padding: .5rem .75rem; border: 1px solid #a9d8ff; border-radius: 6px; background: #15273d; color: #edf5ff; }
  button { cursor: pointer; }
  button:disabled { opacity: .5; cursor: default; }
</style>
