<script>
  import { onMount } from 'svelte';
  import { dev } from '$app/environment';
  import 'leaflet/dist/leaflet.css';

  let { city } = $props();
  let mapElement = $state();
  let map;
  let radarLayer;
  let leaflet;
  let timeline = $state(null);
  let index = $state(0);
  let playing = $state(false);
  let error = $state(null);
  let radarTileError = $state(false);
  let coverageError = $state(false);
  let baseMapError = $state(false);
  let dmiError = $state(false);
  let metError = $state(false);
  let animationTimer;
  let pending = false;
  let initializing = false;
  let destroyed = false;

  const displayTime = (seconds) => new Date(seconds * 1000).toLocaleString('da-DK', {
    timeZone: 'Europe/Copenhagen', weekday: 'short', hour: '2-digit', minute: '2-digit'
  });

  function showFrame(nextIndex) {
    if (!timeline || !radarLayer) return;
    index = nextIndex;
    radarTileError = false;
    radarLayer.setUrl(`${timeline.host}${timeline.frames[index].path}/512/{z}/{x}/{y}/2/1_0.png`);
    if (!map.hasLayer(radarLayer)) radarLayer.addTo(map);
  }

  function stop() {
    playing = false;
    clearInterval(animationTimer);
    animationTimer = undefined;
  }

  function toggleAnimation() {
    if (playing) {
      stop();
      return;
    }
    if (!timeline) return;
    playing = true;
    if (index === timeline.frames.length - 1) showFrame(0);
    animationTimer = setInterval(() => showFrame((index + 1) % timeline.frames.length), 4000);
  }

  async function loadTimeline() {
    if (pending || document.hidden) return;
    pending = true;
    try {
      const response = await fetch('/api/radar-timeline');
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
      if (destroyed || document.hidden) return;
      stop();
      timeline = result;
      error = null;
      showFrame(result.frames.length - 1);
    } catch (cause) {
      if (!destroyed) {
        stop();
        timeline = null;
        if (radarLayer && map?.hasLayer(radarLayer)) map.removeLayer(radarLayer);
        error = cause instanceof Error ? cause.message : 'Ukendt fejl ved radarkortet.';
      }
    } finally {
      pending = false;
    }
  }

  onMount(() => {
    async function initialize() {
      if (initializing || map || document.hidden) return;
      initializing = true;
      try {
        if (dev) {
          await loadTimeline();
          return;
        }
        const module = await import('leaflet');
        if (destroyed || document.hidden) return;
        leaflet = module.default;
        map = leaflet.map(mapElement, { minZoom: 3, maxZoom: 7 }).setView([54.2, 9.0], 5);
        const baseLayer = leaflet.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
          attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>-bidragydere',
          maxZoom: 7
        }).addTo(map);
        baseLayer.on('tileerror', () => baseMapError = true);
        const coverage = leaflet.tileLayer('https://tilecache.rainviewer.com/v2/coverage/0/512/{z}/{x}/{y}/0/0_0.png', {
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
      if (document.hidden) stop();
      else if (map) loadTimeline();
      else initialize();
    }

    initialize();
    const timer = setInterval(() => { if (dev || map) loadTimeline(); }, 10 * 60 * 1000);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      destroyed = true;
      stop();
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      map?.remove();
    };
  });
</script>

<section aria-labelledby="radar-overview-title">
  <h2 id="radar-overview-title">Nedbørsradar – Danmark og Europa</h2>
  <p>Se nedbøren bevæge sig mod Danmark på et samlet europæisk radarkort. Kortet viser <strong>tidligere observationer</strong>, ikke en prognose.</p>
  <p class="note">RainViewer samler radarer fra flere lande og angiver blandt andre DMI, Meteorologisk institutt og tyske DWD som kilder. Dækningen kan variere; mørke områder angiver manglende radardækning. Kortets tidspunkt er billedets genereringstid, ikke nødvendigvis måletiden for alle radarer.</p>
  {#if dev}
    <p class="notice" role="status">RainViewers radarkort og baggrundskortet er ikke tilgængelige i udviklingstilstand.</p>
  {:else}
  <div class="radar-map" bind:this={mapElement} role="region" aria-label={`Europæisk radarkort med ${city.name} markeret`}></div>
  <div class="controls">
    <button onclick={toggleAnimation} disabled={!timeline}>{playing ? 'Pause' : 'Afspil'}</button>
    <label for="radar-time">Tidspunkt</label>
    <input id="radar-time" type="range" min="0" max={Math.max(0, (timeline?.frames.length ?? 1) - 1)} step="1" value={index} disabled={!timeline} oninput={(event) => { stop(); showFrame(Number(event.currentTarget.value)); }} />
    <output for="radar-time">{timeline ? displayTime(timeline.frames[index].time) : 'Afventer data'}</output>
  </div>
  <div class="legend" aria-label="Radarreflektivitet fra svag til kraftig"><span>Svagere</span><i></i><span>Kraftigere</span></div>
  <p class="note">Højst hvert andet tilgængelige tidspunkt vises. Farverne viser radarreflektivitet, ikke præcis nedbør ved jorden. Træk i kortet eller brug +/− for at zoome. Radarkortet er til personlig/ikke-kommerciel brug.</p>
  {#if error}<p class="notice" role="status">{error}</p>{/if}
  {#if radarTileError}<p class="notice" role="status">Nogle radarbilleder kunne ikke hentes. Manglende billeder er ikke tegn på tørvejr.</p>{/if}
  {#if coverageError}<p class="notice" role="status">Dækningslaget kunne ikke hentes; det er ukendt, hvor radarerne dækker.</p>{/if}
  {#if baseMapError}<p class="notice" role="status">Baggrundskortet kunne ikke hentes.</p>{/if}
  <p class="note">Radarkort: <a href="https://www.rainviewer.com/">RainViewer</a> · Baggrundskort: <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>. <a href="https://www.rainviewer.com/sources.html">Se RainViewers datakilder</a>.</p>
  {/if}

  <h3>Sammenlign DMI og MET Norway / Yr</h3>
  <div class="comparison">
    <article>
      <h4>DMI – dansk radar</h4>
      {#if dev}
        <p class="notice" role="status">DMI’s radarbillede er ikke tilgængeligt i udviklingstilstand.</p>
      {:else if dmiError}
        <p class="notice">DMI’s radarbillede kunne ikke hentes.</p>
      {:else}
        <img src="https://www.dmi.dk/dmidk_byvejrWS/rest/image/gif/Radar/" alt="DMI’s radarkort" loading="lazy" onerror={() => dmiError = true} />
      {/if}
      <a href="https://www.dmi.dk/#radar">Åbn DMI’s interaktive radar</a>
    </article>
    <article>
      <h4>MET Norway – nordisk radar</h4>
      <p class="note">Animation af de seneste cirka tre timers observationer.</p>
      {#if metError}<p class="notice">MET Norways radaranimation kunne ikke hentes.</p>{:else}<img src="/api/nordic-radar" alt="MET Norways animerede nordiske radarkort" loading="lazy" onerror={() => metError = true} />{/if}
      <a href={`https://www.yr.no/nb/kart/radar/2-${city.yrId}`}>Åbn radaren for {city.name} hos Yr</a>
    </article>
  </div>
  <p class="note">DMI og MET Norways kort er separate visninger. De er ikke lagt oven i hinanden eller behandlet som uafhængige prognoser. <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>.</p>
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
