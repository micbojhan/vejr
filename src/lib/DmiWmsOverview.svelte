<script>
  import { onMount } from 'svelte';
  import { cities } from './cities.js';
  import outlines from './dmi-map-outlines.json';
  import { dmiWmsLayers } from './dmi-wms-layers.js';
  import { DMI_ANIMATION_INTERVAL_MS, preloadSatelliteFrames, satellitePosition } from './satellite-player.js';
  import { reportWeatherErrors } from './weather-errors.svelte.js';
  import { nearestMapFrameIndex } from './map-timeline.js';

  let { city, requestedTime = null, onTimelineChange } = $props();
  const markers = Object.values(cities).filter((item) => item.coverage?.dmi !== false)
    .map((item) => ({ ...item, position: satellitePosition(item) }));
  const zoomLevels = [1, 1.5, 2, 3];
  let layer = $state('radar');
  let frames = $state([]);
  let images = [];
  let index = $state(0);
  let zoomIndex = $state(0);
  let background = $state('none');
  let osmError = $state(false);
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
  reportWeatherErrors('dmi-wms', () => [
    error && `DMI-kort: ${error}`,
    imageError && 'DMI-kort: Billedet kunne ikke vises.',
    failed && `DMI-kort: ${failed} billeder kunne ikke indlæses.`,
    background === 'osm' && osmError && "DMI-kort: Baggrundskortet er ikke tilgængeligt i arkivet."
  ]);
  $effect(() => {
    onTimelineChange?.({
      times: frames.map((item) => item.time), index, playing, loading: loading || imageError,
      source: `DMI · ${dmiWmsLayers.find((item) => item.id === layer)?.label ?? layer}`,
      referenceTime: frame?.referenceTime,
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

  function validFrames(requestedLayer, items) {
    return Array.isArray(items) && items.every((item) =>
      Number.isSafeInteger(item?.time) && item.time >= 0 &&
      Number.isSafeInteger(item?.referenceTime) && item.referenceTime >= 0 &&
      Number.isSafeInteger(item?.capturedAt) && item.capturedAt >= 0 &&
      item.url === `/api/dmi-wms-frames/${requestedLayer}/${item.referenceTime}-${item.time}`
    );
  }

  async function loadFrames() {
    if (document.hidden || destroyed) return;
    controller?.abort();
    const request = new AbortController();
    controller = request;
    const requestedLayer = layer;
    const desiredTime = frame?.time ?? requestedTime;
    const previousUrl = frame?.url.startsWith(`/api/dmi-wms-frames/${requestedLayer}/`) ? frame.url : undefined;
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
      const response = await fetch(`/api/dmi-wms-frames/${requestedLayer}`, { signal: request.signal });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
      if (!validFrames(requestedLayer, result?.frames)) throw new Error('Ugyldig DMI-korttidslinje');
      const preloaded = await preloadSatelliteFrames(result.frames, {
        signal: request.signal,
        onProgress: (done, total) => { if (!request.signal.aborted) progress = `${done} af ${total}`; },
        onFrame: ({ frame: loadedFrame, image }) => {
          if (request.signal.aborted || destroyed) return;
          if (previousUrl) return;
          images.push(image);
          frames = [...frames, loadedFrame].sort((a, b) => a.time - b.time || a.referenceTime - b.referenceTime);
          index = frames.length - 1;
        }
      });
      if (request.signal.aborted || destroyed) return;
      if (frames.length && !preloaded.loaded.length) throw new Error('Ingen DMI-kortbilleder kunne opdateres');
      images = preloaded.loaded.map((item) => item.image);
      frames = preloaded.loaded.map((item) => item.frame).sort((a, b) => a.time - b.time || a.referenceTime - b.referenceTime);
      failed = preloaded.failed;
      const previousIndex = frames.findIndex((item) => item.url === previousUrl);
      index = previousIndex >= 0 ? previousIndex : Math.max(0, nearestMapFrameIndex(frames.map((item) => item.time), desiredTime));
    } catch (cause) {
      if (!request.signal.aborted && !destroyed) {
        error = cause instanceof Error ? cause.message : 'Ukendt fejl ved DMI-kortet';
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

<div class="wms">
  <div class="controls">
    <label for="dmi-wms-layer">Kortlag</label>
    <select id="dmi-wms-layer" value={layer} onchange={(event) => { layer = event.currentTarget.value; loadFrames(); }}>
      {#each dmiWmsLayers as option}<option value={option.id}>{option.label}</option>{/each}
    </select>
    <label for="dmi-wms-background">Baggrund</label>
    <select id="dmi-wms-background" value={background} onchange={(event) => { background = event.currentTarget.value; }}>
      <option value="none">Ingen</option>
      <option value="osm">Kort og grænser</option>
      <option value="states">Kyster og grænser</option>
    </select>
    <span>Zoom</span>
    <button aria-label="Zoom ud" disabled={zoomIndex === 0} onclick={() => zoomIndex--}>−</button>
    <output aria-label="Zoomniveau">{zoomLevels[zoomIndex]}×</output>
    <button aria-label="Zoom ind" disabled={zoomIndex === zoomLevels.length - 1} onclick={() => zoomIndex++}>+</button>
  </div>
  {#if frame}
    <p class="note" aria-label="Antal kortbilleder">Billede {index + 1} af {frames.length}</p>
    <div class="viewport" role="region" aria-label={`DMI-kort med ${city.name} markeret`}>
      <div class="map" style:transform={`scale(${zoomLevels[zoomIndex]})`} style:transform-origin={`${selectedPosition.x}% ${selectedPosition.y}%`}>
        {#if background === 'osm'}
          <img class="background" src="/api/dmi-map-images/base-osm/latest" alt="" onload={() => osmError = false} onerror={() => osmError = true} />
        {/if}
        <img class={{ 'with-background': background === 'osm' && !osmError }} src={frame.url} alt={`DMI ${dmiWmsLayers.find((item) => item.id === layer)?.label}, ${displayTime(frame.time)}`} onerror={() => { stop(); imageError = true; }} />
        {#if background !== 'none'}
          <svg class="boundaries" viewBox="0 0 512 512" aria-hidden="true">
            <path class="halo" d={outlines.coastline + outlines.borders} />
            <path class="outline" d={outlines.coastline + outlines.borders} />
          </svg>
        {/if}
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
      <label for="dmi-wms-time">Tidspunkt</label>
      <input id="dmi-wms-time" type="range" min="0" max={frames.length - 1} step="1" value={index} disabled={loading || frames.length < 2} oninput={(event) => selectTimelineIndex(Number(event.currentTarget.value))} />
      <output for="dmi-wms-time" aria-live="polite">
        {displayTime(frame.time)}
        {#if frame.referenceTime}<small> · modelkørsel {displayTime(frame.referenceTime)}</small>{/if}
      </output>
    </div>{/if}
    {#if !onTimelineChange}<p class="note">Billeddata hentet: {Number.isSafeInteger(frame.capturedAt) ? displayTime(frame.capturedAt) : 'ukendt'}.</p>{/if}
    {#if loading}<p class="note" role="status">Forindlæser kortbilleder {progress} …</p>{/if}
    {#if imageError}<p class="notice" role="status">Kortbilledet kunne ikke vises.</p>{/if}
  {:else if loading}
    <p class="note" role="status">Forindlæser kortbilleder {progress} …</p>
  {:else if !error && !failed}
    <p class="note" role="status">Der er endnu ingen arkiverede billeder for dette kortlag.</p>
  {/if}
  {#if error}<p class="notice" role="status">DMI-kortets tidslinje kunne ikke {frame ? 'opdateres; tidligere billeder vises stadig' : 'hentes'}: {error}.</p>{/if}
  {#if failed}<p class="notice" role="status">{failed} kortbillede(r) kunne ikke indlæses og er udeladt.</p>{/if}
  {#if background === 'osm' && osmError}<p class="notice" role="status">DMI's baggrundskort er endnu ikke tilgængeligt i det lokale arkiv.</p>{/if}
  {#if background === 'osm' && !osmError}<p class="note">Baggrundskort: DMI / <a href="https://www.openstreetmap.org/copyright">OpenStreetMap-bidragsydere</a>. Vejrlaget vises delvist gennemsigtigt.</p>{/if}
  {#if background !== 'none'}<p class="note">Kyster og landegrænser: <a href="https://www.naturalearthdata.com/">Natural Earth</a> (1:10 mio.). Linjerne er vektorer; zoom giver ikke flere detaljer i DMI's 512 × 512 vejr- eller baggrundsbilleder.</p>{/if}
  {#if !onTimelineChange && !frame}<p class="note">Billeddata hentet: ukendt.</p>{/if}
  <p class="note">DMI’s kortlag arkiveres i 24 timer. Alle gemte tidspunkter vises i tidsrækkefølge; prognosebilleder viser også modelkørslen. Manglende billeder indsamles gradvist i baggrunden. Kilde: <a href="https://www.dmi.dk/">DMI</a>.</p>
</div>

<style>
  .wms { padding: .75rem; }
  .controls { display: flex; flex-wrap: wrap; align-items: center; gap: .6rem; margin-bottom: .75rem; }
  .controls input { flex: 1 1 150px; }
  .viewport { width: min(100%, 512px); aspect-ratio: 1; overflow: hidden; background: #edf4f7; margin: .5rem auto; }
  .map { width: 100%; height: 100%; position: relative; isolation: isolate; }
  .map img { display: block; width: 100%; height: 100%; }
  .map img.background, .map svg.boundaries { position: absolute; inset: 0; pointer-events: none; }
  .map img.background { z-index: 0; }
  .map img.with-background { position: relative; opacity: .60; }
  .map svg.boundaries { width: 100%; height: 100%; z-index: 1; fill: none; }
  .boundaries path { vector-effect: non-scaling-stroke; stroke-linejoin: round; stroke-linecap: round; }
  .boundaries .halo { stroke: #fff; stroke-width: 3px; }
  .boundaries .outline { stroke: #132d42; stroke-width: 1.2px; }
  .marker { position: absolute; z-index: 2; width: 11px; height: 11px; border: 2px solid white; border-radius: 50%; background: #dc2626; }
  .marker span { position: absolute; bottom: 12px; left: 50%; transform: translateX(-50%); color: #fff; background: #15273d; padding: 1px 4px; border-radius: 3px; white-space: nowrap; font-size: .75rem; }
  .marker.selected { z-index: 3; }
  .note { color: #b7c8dc; font-size: .85rem; }
  .notice { color: #ffd78c; }
  button, select { padding: .5rem .75rem; border: 1px solid #a9d8ff; border-radius: 6px; background: #15273d; color: #edf5ff; }
  button { cursor: pointer; }
  button:disabled { opacity: .5; cursor: default; }
</style>
