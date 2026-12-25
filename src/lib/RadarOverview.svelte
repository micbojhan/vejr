<script module>
  export function validDmiFrames(frames) {
    const validTime = (time) => Number.isSafeInteger(time) && time >= 0 && Number.isFinite(new Date(time).getTime());
    return Array.isArray(frames) && frames.every((frame, index) => {
      if (!frame || !validTime(frame.time) || typeof frame.capturedAt !== 'string' ||
        !Number.isFinite(Date.parse(frame.capturedAt)) ||
        (index > 0 && frame.time < frames[index - 1].time)) return false;
      if (frame.kind === 'observation') {
        return frame.url === `/api/dmi-radar-frames/${frame.time}`;
      }
      if (frame.kind === 'forecast') {
        return validTime(frame.referenceTime) &&
          frame.url === `/api/dmi-radar-frames/forecast-${frame.referenceTime}-${frame.time}`;
      }
      return false;
    });
  }
</script>

<script>
  import { onMount } from 'svelte';
  import { DMI_ANIMATION_INTERVAL_MS, preloadSatelliteFrames } from './satellite-player.js';
  import { reportWeatherErrors } from './weather-errors.svelte.js';
  import { nearestMapFrameIndex } from './map-timeline.js';
  import 'leaflet/dist/leaflet.css';

  let { city, requestedTime = null, onTimelineChange } = $props();
  let mapElement = $state();
  let map;
  let radarLayer;
  let leaflet;
  let timeline = $state(null);
  let timelineRetrievedAt = $state(null);
  let index = $state(0);
  let playing = $state(false);
  let autoplay = !Number.isFinite(requestedTime);
  let error = $state(null);
  let radarTileError = $state(false);
  let coverageError = $state(false);
  let baseMapError = $state(false);
  let dmiFrames = $state([]);
  let dmiFrameIndex = $state(0);
  let dmiFramesError = $state(null);
  let dmiFrameImageError = $state(false);
  let dmiPlaying = $state(false);
  let dmiAutoplay = true;
  let dmiImages = [];
  let dmiController;
  let dmiFailed = $state(0);
  let dmiFramesLoading = $state(false);
  let dmiRefreshing = $state(false);
  let dmiAnimationTimer;
  let metError = $state(false);
  let metRadarLoading = $state(false);
  let metRadarLoaded = $state(false);
  let metRadarUrl = $state('/api/nordic-radar');
  let metRadarRetrievedAt = $state(null);
  let metRadarObjectUrl;
  let metRadarController;
  let metRadarMetadataController;
  let animationTimer;
  let pending = false;
  let initializing = false;
  let destroyed = false;
  reportWeatherErrors('radar', () => [
    error && `Radar: ${error}`,
    radarTileError && 'Radar: Nogle radarbilleder kunne ikke hentes.',
    coverageError && 'Radar: Dækningslaget kunne ikke hentes.',
    baseMapError && 'Radar: Baggrundskortet kunne ikke hentes.',
    dmiFramesError && `DMI-radar: Tidslinjen kunne ikke hentes: ${dmiFramesError}`,
    dmiFrameImageError && 'DMI-radar: Billedet kunne ikke vises.',
    dmiFailed && `DMI-radar: ${dmiFailed} billeder kunne ikke indlæses.`,
    metError && 'MET Norway: Radaranimationen kunne ikke hentes.'
  ]);
  $effect(() => {
    onTimelineChange?.({
      times: (timeline?.frames ?? []).map((frame) => frame.time * 1000),
      index, playing, loading: !timeline || radarTileError,
      source: 'RainViewer · radarobservation', dataRetrievedAt: null,
      select: selectTimelineIndex, toggle: toggleAnimation, refresh: loadTimeline
    });
  });

  function selectTimelineIndex(nextIndex) {
    autoplay = false;
    stop();
    showFrame(nextIndex);
  }

  const displayTime = (seconds) => new Date(seconds * 1000).toLocaleString('da-DK', {
    timeZone: 'Europe/Copenhagen', weekday: 'short', hour: '2-digit', minute: '2-digit'
  });
  const displayDmiFrameTime = (milliseconds) => new Date(milliseconds).toLocaleString('da-DK', {
    timeZone: 'Europe/Copenhagen', weekday: 'short', hour: '2-digit', minute: '2-digit'
  });
  const displayRetrievedAt = (milliseconds) => new Date(milliseconds).toLocaleString('da-DK', {
    timeZone: 'Europe/Copenhagen', weekday: 'short', day: 'numeric', month: 'short',
    hour: '2-digit', minute: '2-digit'
  });
  async function fetchMetRadarRetrievedAt(signal) {
    try {
      const response = await fetch('/api/nordic-radar', { method: 'HEAD', signal });
      const value = response.headers.get('X-Weather-Source-Fetched-At');
      return response.ok && Number.isFinite(Date.parse(value)) ? Date.parse(value) : null;
    } catch {
      return null;
    }
  }
  const dmiFrameLabel = (frame) => `${frame.kind === 'forecast' ? 'Fremskrivning (prognose)' : 'Observation'} – ${displayDmiFrameTime(frame.time)}`;

  function showFrame(nextIndex) {
    if (!timeline || !radarLayer) return;
    index = nextIndex;
    radarTileError = false;
    const frame = timeline.frames[index].path.split('/').at(-1);
    radarLayer.setUrl(`/api/rainviewer-tile/radar/${frame}/{z}/{x}/{y}`);
    if (!map.hasLayer(radarLayer)) radarLayer.addTo(map);
  }

  function stop() {
    playing = false;
    clearInterval(animationTimer);
    animationTimer = undefined;
  }

  function toggleAnimation() {
    if (playing) {
      autoplay = false;
      stop();
      return;
    }
    autoplay = true;
    startAnimation();
  }

  function startAnimation() {
    if (!autoplay || playing || !timeline || timeline.frames.length < 2 || document.hidden) return;
    playing = true;
    if (index === timeline.frames.length - 1) showFrame(0);
    animationTimer = setInterval(() => showFrame((index + 1) % timeline.frames.length), 4000);
  }

  function stopDmiAnimation() {
    clearInterval(dmiAnimationTimer);
    dmiAnimationTimer = undefined;
    dmiPlaying = false;
  }

  function toggleDmiAnimation() {
    if (dmiAnimationTimer) {
      dmiAutoplay = false;
      stopDmiAnimation();
      return;
    }
    dmiAutoplay = true;
    startDmiAnimation();
  }

  function startDmiAnimation() {
    if (!dmiAutoplay || dmiPlaying || (dmiFramesLoading && !dmiRefreshing) || dmiFrameImageError ||
        dmiFrames.length < 2 || document.hidden) return;
    dmiPlaying = true;
    dmiAnimationTimer = setInterval(() => {
      dmiFrameIndex = (dmiFrameIndex + 1) % dmiFrames.length;
      dmiFrameImageError = false;
    }, DMI_ANIMATION_INTERVAL_MS);
  }

  async function loadDmiFrames() {
    if (dmiFramesLoading || document.hidden) return;
    dmiFramesLoading = true;
    dmiRefreshing = dmiFrames.length > 0;
    if (!dmiRefreshing) stopDmiAnimation();
    const request = new AbortController();
    dmiController = request;
    const previousUrl = dmiFrames[dmiFrameIndex]?.url;
    try {
      const response = await fetch('/api/dmi-radar-frames', { signal: request.signal });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
      if (!validDmiFrames(result?.frames)) throw new Error('DMI returnerede en ugyldig radartidslinje');
      if (destroyed || document.hidden) return;
      const loaded = await preloadSatelliteFrames(result.frames, {
        signal: request.signal,
        previousImages: new Map(dmiFrames.map((frame, frameIndex) => [frame.url, dmiImages[frameIndex]])),
        onFrame: ({ frame, image }) => {
          if (destroyed || request.signal.aborted) return;
          if (previousUrl) return;
          const imagesByUrl = new Map(dmiFrames.map((item, frameIndex) => [item.url, dmiImages[frameIndex]]));
          imagesByUrl.set(frame.url, image);
          dmiFrames = [...dmiFrames.filter((item) => item.url !== frame.url), frame]
            .sort((a, b) => a.time - b.time);
          dmiImages = dmiFrames.map((item) => imagesByUrl.get(item.url));
          dmiFrameIndex = dmiFrames.length - 1;
        }
      });
      if (destroyed || request.signal.aborted) return;
      if (dmiFrames.length && !loaded.loaded.length) throw new Error('Ingen DMI-radarbilleder kunne opdateres');
      const currentUrl = dmiFrames[dmiFrameIndex]?.url;
      dmiImages = loaded.loaded.map((item) => item.image);
      dmiFrames = loaded.loaded.map((item) => item.frame);
      dmiFailed = loaded.failed;
      const lastObservation = dmiFrames.findLastIndex((frame) => frame.kind === 'observation');
      const previousIndex = previousUrl ? dmiFrames.findIndex((frame) => frame.url === currentUrl) : -1;
      dmiFrameIndex = previousIndex >= 0 ? previousIndex :
        lastObservation >= 0 ? lastObservation : Math.max(0, dmiFrames.length - 1);
      dmiFrameImageError = false;
      dmiFramesError = null;
      if (dmiFrames.length < 2) stopDmiAnimation();
    } catch (cause) {
      if (!destroyed && !request.signal.aborted) {
        stopDmiAnimation();
        dmiFramesError = cause instanceof Error ? cause.message : 'Ukendt fejl ved DMI’s radarkort.';
      }
    } finally {
      dmiFramesLoading = false;
      dmiRefreshing = false;
      dmiController = undefined;
      if (!destroyed) startDmiAnimation();
    }
  }

  async function loadTimeline() {
    if (pending || document.hidden) return;
    pending = true;
    try {
      const response = await fetch('/api/radar-timeline');
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
      if (destroyed || document.hidden) return;
      timelineRetrievedAt = Number.isFinite(Date.parse(result.retrievedAt))
        ? Date.parse(result.retrievedAt) : null;
      const previousPath = timeline?.frames[index]?.path;
      stop();
      timeline = result;
      error = null;
      const previousIndex = result.frames.findIndex((frame) => frame.path === previousPath);
      const nearest = nearestMapFrameIndex(result.frames.map((frame) => frame.time * 1000), requestedTime);
      showFrame(previousIndex >= 0 ? previousIndex : Math.max(0, nearest));
      startAnimation();
    } catch (cause) {
      if (!destroyed) {
        stop();
        error = cause instanceof Error ? cause.message : 'Ukendt fejl ved radarkortet.';
      }
    } finally {
      pending = false;
    }
  }

  async function refreshMetRadar() {
    if (metRadarLoading || destroyed) return;
    metRadarLoading = true;
    metRadarMetadataController?.abort();
    const request = new AbortController();
    metRadarController = request;
    try {
      const retrievedAt = await fetchMetRadarRetrievedAt(request.signal);
      const response = await fetch('/api/nordic-radar', { signal: request.signal });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const image = await response.blob();
      if (destroyed || request.signal.aborted) return;
      const objectUrl = URL.createObjectURL(image);
      if (metRadarObjectUrl) URL.revokeObjectURL(metRadarObjectUrl);
      metRadarObjectUrl = objectUrl;
      metRadarUrl = objectUrl;
      metRadarLoaded = true;
      metRadarRetrievedAt = retrievedAt;
      metError = false;
    } catch {
      if (!request.signal.aborted && !destroyed) metError = true;
    } finally {
      if (metRadarController === request) metRadarController = undefined;
      if (!destroyed && !request.signal.aborted) metRadarLoading = false;
    }
  }

  onMount(() => {
    metRadarMetadataController = new AbortController();
    const metadataRequest = metRadarMetadataController;
    fetchMetRadarRetrievedAt(metadataRequest.signal).then((retrievedAt) => {
      if (!destroyed && !metadataRequest.signal.aborted) metRadarRetrievedAt = retrievedAt;
    });

    async function initialize() {
      if (initializing || map || document.hidden) return;
      initializing = true;
      try {
        const module = await import('leaflet');
        if (destroyed || document.hidden) return;
        leaflet = module.default;
        map = leaflet.map(mapElement, { minZoom: 3, maxZoom: 7 }).setView([54.2, 9.0], 5);
        const baseLayer = leaflet.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
          attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>-bidragydere',
          maxZoom: 7
        }).addTo(map);
        baseLayer.on('tileerror', () => baseMapError = true);
        const coverage = leaflet.tileLayer('/api/rainviewer-tile/coverage/0/{z}/{x}/{y}', {
          opacity: 0.3, tileSize: 512, zoomOffset: -1, maxZoom: 7
        }).addTo(map);
        coverage.on('tileerror', () => coverageError = true);
        radarLayer = leaflet.tileLayer('', {
          opacity: 0.8, tileSize: 512, zoomOffset: -1, maxZoom: 7,
          attribution: 'Radardata: <a href="https://www.rainviewer.com/">RainViewer</a>'
        });
        radarLayer.on('tileerror', () => radarTileError = true);
        leaflet.circleMarker([city.lat, city.lon], {
          radius: 6, color: '#ffffff', weight: 2, fillColor: '#dc2626', fillOpacity: 1
        }).addTo(map).bindTooltip(city.name, { permanent: true, direction: 'top' });
        await loadTimeline();
      } catch (cause) {
        if (!destroyed) {
          map?.remove();
          map = undefined;
          radarLayer = undefined;
          error = cause instanceof Error ? cause.message : 'Kortet kunne ikke startes.';
        }
      } finally {
        initializing = false;
      }
    }

    function onVisibilityChange() {
      if (document.hidden) {
        stop();
        stopDmiAnimation();
        dmiController?.abort();
      }
      else {
        loadDmiFrames();
        if (map) loadTimeline();
        else initialize();
      }
    }

    initialize();
    loadDmiFrames();
    const timer = setInterval(() => {
      loadDmiFrames();
      if (map) loadTimeline();
    }, 60 * 1000);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      destroyed = true;
      dmiController?.abort();
      metRadarController?.abort();
      metRadarMetadataController?.abort();
      stop();
      stopDmiAnimation();
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      map?.remove();
      dmiImages = [];
      if (metRadarObjectUrl) URL.revokeObjectURL(metRadarObjectUrl);
    };
  });
</script>

<section aria-labelledby="radar-overview-title">
  <h2 id="radar-overview-title">Nedbørsradar – Danmark og Europa</h2>
  <p>Se nedbøren bevæge sig mod Danmark på et samlet europæisk radarkort. Kortet viser <strong>tidligere observationer</strong>, ikke en prognose.</p>
  <p class="note">RainViewer samler radarer fra flere lande og angiver blandt andre DMI, Meteorologisk institutt og tyske DWD som kilder. Dækningen kan variere; mørke områder angiver manglende radardækning. Kortets tidspunkt er billedets genereringstid, ikke nødvendigvis måletiden for alle radarer.</p>
  <div class="radar-map" bind:this={mapElement} role="region" aria-label={`Europæisk radarkort med ${city.name} markeret`}></div>
  {#if !onTimelineChange}<p class="note">RainViewer-datahentning: ukendt.</p>{/if}
  <p class="note">RainViewer-tidslinje hentet: {timelineRetrievedAt === null
    ? 'ukendt'
    : displayRetrievedAt(timelineRetrievedAt)}. Flisernes hentetid: ukendt.</p>
  {#if !onTimelineChange}<div class="controls">
    <button onclick={loadTimeline} disabled={pending}>Opdater RainViewer-radar</button>
    <button onclick={toggleAnimation} disabled={!timeline}>{playing ? 'Pause' : 'Afspil'}</button>
    <label for="radar-time">Tidspunkt</label>
    <input id="radar-time" type="range" min="0" max={Math.max(0, (timeline?.frames.length ?? 1) - 1)} step="1" value={index} disabled={!timeline} oninput={(event) => selectTimelineIndex(Number(event.currentTarget.value))} />
    <output for="radar-time">{timeline ? displayTime(timeline.frames[index].time) : 'Afventer data'}</output>
  </div>{/if}
  <div class="legend" aria-label="Radarreflektivitet fra svag til kraftig"><span>Svagere</span><i></i><span>Kraftigere</span></div>
  <p class="note">Højst hvert andet tilgængelige tidspunkt vises. Farverne viser radarreflektivitet, ikke præcis nedbør ved jorden. Træk i kortet eller brug +/− for at zoome. Radarkortet er til personlig/ikke-kommerciel brug.</p>
  {#if error}<p class="notice" role="status">{error}{#if timeline} Tidligere radarindhold vises stadig.{/if}</p>{/if}
  {#if radarTileError}<p class="notice" role="status">Nogle radarbilleder kunne ikke hentes. Manglende billeder er ikke tegn på tørvejr.</p>{/if}
  {#if coverageError}<p class="notice" role="status">Dækningslaget kunne ikke hentes; det er ukendt, hvor radarerne dækker.</p>{/if}
  {#if baseMapError}<p class="notice" role="status">Baggrundskortet kunne ikke hentes.</p>{/if}
  <p class="note">Radarkort: <a href="https://www.rainviewer.com/">RainViewer</a> · Baggrundskort: <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>. <a href="https://www.rainviewer.com/sources.html">Se RainViewers datakilder</a>.</p>
  <details>
  <summary>Andre radarkilder: DMI og MET Norway</summary>
  <h3>Sammenlign DMI og MET Norway / Yr</h3>
  <div class="comparison">
    <article>
      <h4>DMI – dansk radar</h4>
      <p class="note">Tidslinjen viser observationer og eventuelle fremskrivninger. Fremskrivning er en prognose, ikke en måling.</p>
      <button onclick={loadDmiFrames} disabled={dmiFramesLoading}>Opdater DMI-radardata</button>
      {#if dmiFrames.length}
        <img src={dmiFrames[dmiFrameIndex].url} alt={`DMI-radar: ${dmiFrameLabel(dmiFrames[dmiFrameIndex])}`} onerror={() => { stopDmiAnimation(); dmiFrameImageError = true; }} />
        <div class="dmi-controls">
          <button onclick={toggleDmiAnimation} disabled={(dmiFramesLoading && !dmiRefreshing) || dmiFrameImageError || dmiFrames.length < 2}>{dmiPlaying ? 'Pause' : 'Afspil'}</button>
          <label for="dmi-radar-time">Tidspunkt</label>
          <input id="dmi-radar-time" type="range" min="0" max={dmiFrames.length - 1} step="1" value={dmiFrameIndex} aria-valuetext={dmiFrameLabel(dmiFrames[dmiFrameIndex])} disabled={(dmiFramesLoading && !dmiRefreshing) || dmiFrames.length < 2} oninput={(event) => { dmiAutoplay = false; stopDmiAnimation(); dmiFrameIndex = Number(event.currentTarget.value); dmiFrameImageError = false; }} />
          <output for="dmi-radar-time" aria-live="polite">{dmiFrameLabel(dmiFrames[dmiFrameIndex])}</output>
        </div>
        {#if dmiFrames[dmiFrameIndex].kind === 'forecast'}
          <p class="note">Prognosens referencetid: {displayDmiFrameTime(dmiFrames[dmiFrameIndex].referenceTime)}.</p>
        {/if}
        <p class="note">Billeddata hentet: {dmiFrames[dmiFrameIndex].capturedAt
          ? displayDmiFrameTime(Date.parse(dmiFrames[dmiFrameIndex].capturedAt))
          : 'ukendt'}</p>
        {#if dmiFrameImageError}<p class="notice" role="status">DMI-radarbilledet kunne ikke vises.</p>{/if}
        {#if dmiFailed}<p class="notice" role="status">{dmiFailed} radarbillede(r) kunne ikke indlæses og er udeladt.</p>{/if}
        {#if dmiFramesError}<p class="notice" role="status">DMI-radartidslinjen kunne ikke opdateres; tidligere billeder vises stadig.</p>{/if}
      {:else if dmiFramesError}
        <p class="notice" role="status">DMI’s radartidslinje kunne ikke hentes.</p>
      {:else if dmiFramesLoading}
        <p class="note" role="status">Henter DMI-radarbilleder …</p>
      {:else}
        <p class="note" role="status">Der er endnu ikke arkiveret DMI-radarbilleder. Indsamlingen kan være stoppet eller have fejlet; se “Drift og dataindsamling”.</p>
      {/if}
      {#if !dmiFrames.length}<p class="note">Billeddata hentet: ukendt.</p>{/if}
      <a href="https://www.dmi.dk/#radar">Åbn DMI’s interaktive radar</a>
    </article>
    <article>
      <h4>MET Norway – nordisk radar</h4>
      <p class="note">Animation af de seneste cirka tre timers observationer.</p>
      <p class="note">MET-GIF hentet: {metRadarRetrievedAt === null
        ? 'ukendt'
        : displayRetrievedAt(metRadarRetrievedAt)}.</p>
      <button onclick={refreshMetRadar} disabled={metRadarLoading}>
        {metRadarLoading ? 'Opdaterer MET-radar …' : 'Opdater MET-radar'}
      </button>
      {#if metError}<p class="notice" role="status">MET Norways radar kunne ikke {metRadarLoaded ? 'opdateres; tidligere animation vises stadig' : 'hentes'}.</p>{/if}
      <img src={metRadarUrl} alt="MET Norways animerede nordiske radarkort" loading="lazy"
        onload={() => { metRadarLoaded = true; metError = false; }}
        onerror={() => metError = true} />
      <a href={`https://www.yr.no/nb/kart/radar/2-${city.yrId}`}>Åbn Yr’s nedbørskort for {city.name}</a>
      <p class="note">På Yr kan du vælge “Nå” for observationer og korttidsfremskrivning eller “3 dager” for nedbørsprognosen. Det er en separat visning fra MET-animationen ovenfor.</p>
    </article>
  </div>
  <p class="note">DMI og MET Norways kort er separate visninger og er ikke lagt oven i hinanden. MET Norways animation viser observationer, ikke en prognose. <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>.</p>
  </details>
  <p class="note"><a href="https://vejr.tv2.dk/radar-fra-dmi-nedboer-i-danmark-lige-nu">Radar hos TV 2 Vejr</a> · <a href="https://www.accuweather.com/da/dk/aarhus/124594/weather-radar/124594">Radar for Aarhus hos AccuWeather</a></p>
  <p class="note">Andre vejrkort åbnes separat og indgår ikke i dette radarlag: <a href="https://www.buienradar.nl/">Buienradar</a> · <a href="https://www.wetteronline.de/">WetterOnline</a> · <a href="https://www.meteo.be/">Belgiske RMI/KMI</a> · <a href="https://www.smhi.se/">SMHI</a>.</p>
</section>

<style>
  section { padding: 1rem; border: 1px solid #253a55; border-radius: 14px; background: #101d2f; }
  h2, h3, h4 { margin: 0 0 .5rem; }
  h3 { margin-top: 1.5rem; }
  p { margin: .5rem 0; }
  .note { color: #b7c8dc; font-size: .85rem; }
  .notice { color: #ffd78c; }
  .radar-map { width: 100%; max-width: 768px; height: 440px; background: #dce5eb; border-radius: 8px; z-index: 0; }
  .controls { display: flex; flex-wrap: wrap; align-items: center; gap: .75rem; margin-top: .75rem; max-width: 768px; }
  .controls input { flex: 1 1 180px; }
  .dmi-controls { display: flex; flex-wrap: wrap; align-items: center; gap: .75rem; margin-top: .75rem; }
  .dmi-controls input { flex: 1 1 180px; }
  .legend { display: flex; align-items: center; gap: .5rem; margin-top: .5rem; font-size: .8rem; color: #b7c8dc; }
  .legend i { width: 140px; height: 9px; background: linear-gradient(90deg, #88ddee, #005588, #ffee00, #ff4400, #c10000); }
  button { padding: .5rem .75rem; border: 1px solid #a9d8ff; border-radius: 6px; background: #15273d; color: #edf5ff; cursor: pointer; }
  button:disabled { opacity: .5; cursor: default; }
  a { color: #a9d8ff; }
  .comparison { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 1rem; }
  article { padding: .75rem; border: 1px solid #253a55; border-radius: 8px; min-width: 0; }
  img { display: block; width: 100%; height: 330px; object-fit: contain; background: #edf4f7; margin: .5rem 0; }
  @media (max-width: 620px) { .comparison { grid-template-columns: 1fr; } .radar-map { height: 360px; } }
</style>
