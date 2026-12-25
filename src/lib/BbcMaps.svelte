<script>
  import { onMount } from 'svelte';
  import { reportWeatherErrors } from './weather-errors.svelte.js';
  import { nearestMapFrameIndex } from './map-timeline.js';
  import 'leaflet/dist/leaflet.css';

  let { locations = [], requestedTime = null, onTimelineChange } = $props();
  let mapElement = $state();
  let products = $state([]);
  let selectedProductId = $state('');
  let frameIndex = $state(0);
  let loading = $state(true);
  let error = $state(null);
  let tileError = $state(false);
  let loadingTiles = $state(false);
  let displayedTimestamp = $state(null);
  let fetchedAt = $state(null);
  let indexStale = $state(false);
  let indexArchiveOnly = $state(false);
  let omittedProducts = $state([]);
  let observationsError = $state(null);
  let observationsLoading = $state(false);
  let observationsStale = $state(false);
  let observationsArchiveOnly = $state(false);
  let observationsFetchedAt = $state(null);
  let observationsLoaded = $state(false);
  let playing = $state(false);
  let autoplay = !Number.isFinite(requestedTime);

  let leaflet;
  let map;
  let baseLayer;
  let weatherLayer;
  let loadingLayer;
  let observationLayer;
  let animationTimer;
  let destroyed = false;
  let indexController;
  let observationController;
  reportWeatherErrors('bbc-maps', () => [
    error && `BBC-kort: ${error}`,
    tileError && 'BBC-kort: Nogle kortfliser er ikke tilgængelige.',
    observationsError && `BBC-observationer: ${observationsError}`,
    indexStale && 'BBC-kort: Et ældre kortindeks fra arkivet kan være forældet.',
    observationsStale && 'BBC-observationer: Ældre arkiverede observationer kan være forældede.',
    omittedProducts.length && `BBC-kort: Ugyldige eller ukendte produkter er udeladt: ${omittedProducts.join(', ')}.`
  ]);
  let indexTimer;
  let observationTimer;

  const selectedProduct = $derived(products.find((product) => product.id === selectedProductId));
  const selectedFrame = $derived(selectedProduct?.timeseries[frameIndex]);
  $effect(() => {
    onTimelineChange?.({
      times: (selectedProduct?.timeseries ?? []).map((frame) => Date.parse(frame.timestamp)),
      index: frameIndex, playing, loading: loading || loadingTiles,
      source: `BBC · ${selectedProduct ? productLabel(selectedProduct) : 'vejrkort'}`,
      displayedTime: displayedTimestamp ? Date.parse(displayedTimestamp) : null,
      dataRetrievedAt: null, select: selectTimelineIndex, toggle: togglePlayback,
      refresh: loadIndex
    });
  });

  function selectTimelineIndex(nextIndex) {
    autoplay = false;
    stop();
    frameIndex = nextIndex;
    updateWeatherLayer();
  }
  const locationIds = () => {
    if (Array.isArray(locations)) return locations.map(String).map((id) => id.trim()).filter(Boolean);
    return String(locations ?? '').split(',').map((id) => id.trim()).filter(Boolean);
  };

  function productLabel(product) {
    const name = product.id.replace(/^(uk|world)-/, '');
    const titles = {
      'cloud-prec-fog': 'Skyer, nedbør og tåge', cloudforecast: 'Skyprognose',
      fog: 'Tåge', precipitation: 'Nedbør', pressure: 'Lufttryk',
      radar: 'Radar', satellite: 'Satellit'
    };
    return `${product.region === 'uk' ? 'Storbritannien' : 'Verden'} · ${titles[name] ?? name}`;
  }

  function displayTime(value) {
    return new Date(value).toLocaleString('da-DK', {
      timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short',
      hour: '2-digit', minute: '2-digit', timeZoneName: 'short'
    });
  }

  function stop() {
    clearInterval(animationTimer);
    animationTimer = undefined;
    playing = false;
  }

  function start() {
    if (!autoplay || playing || destroyed || document.hidden ||
        !selectedProduct || selectedProduct.timeseries.length < 2) return;
    playing = true;
    animationTimer = setInterval(() => {
      if (loadingTiles) return;
      frameIndex = (frameIndex + 1) % selectedProduct.timeseries.length;
      updateWeatherLayer();
    }, 1500);
  }

  function updateWeatherLayer() {
    if (!map || !selectedProduct || !selectedFrame) return;
    if (loadingLayer) map.removeLayer(loadingLayer);
    map.setMinZoom(selectedProduct.minZoom);
    map.setMaxZoom(selectedProduct.maxZoom);
    const bounds = selectedProduct.boundingBox
      ? [
          [selectedProduct.boundingBox.southWest.lat, selectedProduct.boundingBox.southWest.lng],
          [selectedProduct.boundingBox.northEast.lat, selectedProduct.boundingBox.northEast.lng]
        ]
      : undefined;
    const layer = leaflet.tileLayer(
      `/api/bbc-maps/tile/${selectedProduct.id}/${selectedFrame.key}/{z}/{x}/{y}`,
      {
        minZoom: selectedProduct.minZoom,
        maxZoom: selectedProduct.maxZoom,
        minNativeZoom: selectedProduct.minNativeZoom,
        maxNativeZoom: selectedProduct.maxZoom,
        tileSize: 512,
        tms: true,
        bounds,
        opacity: 0,
        attribution: 'BBC Weather'
      }
    );
    loadingLayer = layer;
    loadingTiles = true;
    let failed = false;
    let loaded = 0;
    layer.on('tileload', () => { loaded++; });
    layer.on('tileerror', () => {
      failed = true;
      if (weatherLayer === layer) { tileError = true; stop(); }
    });
    layer.on('load', () => {
      if (loadingLayer !== layer) return;
      loadingTiles = false;
      loadingLayer = undefined;
      if (failed && !loaded) {
        map.removeLayer(layer);
        tileError = true;
        stop();
        return;
      }
      if (weatherLayer) map.removeLayer(weatherLayer);
      weatherLayer = layer;
      displayedTimestamp = selectedFrame?.timestamp ?? null;
      tileError = failed;
      layer.setOpacity(0.82);
      start();
    });
    layer.addTo(map);
  }

  function selectProduct(id) {
    const product = products.find((candidate) => candidate.id === id);
    if (!product) return;
    const currentTime = selectedFrame ? Date.parse(selectedFrame.timestamp)
      : Number.isFinite(requestedTime) ? requestedTime : Date.now();
    stop();
    if (weatherLayer) { map.removeLayer(weatherLayer); weatherLayer = undefined; }
    displayedTimestamp = null;
    if (product.maxZoom < map.getMinZoom()) map.setMinZoom(product.minZoom);
    map.setMaxZoom(product.maxZoom);
    map.setMinZoom(product.minZoom);
    selectedProductId = id;
    frameIndex = Math.max(0, nearestMapFrameIndex(product.timeseries.map((frame) => Date.parse(frame.timestamp)), currentTime));
    if (product.boundingBox?.southWest && product.boundingBox?.northEast) {
      map.fitBounds([
        [product.boundingBox.southWest.lat, product.boundingBox.southWest.lng],
        [product.boundingBox.northEast.lat, product.boundingBox.northEast.lng]
      ]);
    } else {
      map.setView([20, 0], Math.min(product.maxZoom, Math.max(product.minZoom, 2)));
    }
    updateWeatherLayer();
  }

  async function loadObservations() {
    const ids = locationIds();
    if (!map || !ids.length) {
      observationLayer?.clearLayers();
      observationsError = null;
      observationsStale = false;
      observationsArchiveOnly = false;
      observationsFetchedAt = null;
      observationsLoaded = false;
      observationsLoading = false;
      return;
    }
    observationController?.abort();
    const request = new AbortController();
    observationController = request;
    observationsLoading = true;
    try {
      const query = new URLSearchParams({ locations: ids.join(',') });
      const response = await fetch(`/api/bbc-maps/observations?${query}`, { signal: request.signal });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
      if (!result?.data || result.data.type !== 'FeatureCollection' || !Array.isArray(result.data.features)) {
        throw new Error('BBC returnerede ugyldige observationer');
      }
      if (destroyed || request.signal.aborted) return;
      observationLayer?.clearLayers();
      for (const feature of result.data.features) {
        const coordinates = feature?.geometry?.coordinates;
        if (feature?.geometry?.type !== 'Point' || !Array.isArray(coordinates) ||
            !Number.isFinite(coordinates[0]) || !Number.isFinite(coordinates[1])) continue;
        const temperature = feature.properties?.observations?.at(-1)?.temperature?.c;
        const marker = leaflet.circleMarker([coordinates[1], coordinates[0]], {
          radius: 7, color: '#10263d', weight: 2, fillColor: '#ffe07a', fillOpacity: 1
        });
        if (Number.isFinite(temperature)) {
          const label = document.createElement('span');
          label.textContent = `${temperature} °C`;
          marker.bindPopup(label);
        }
        marker.addTo(observationLayer);
      }
      observationsError = null;
      observationsStale = result.stale === true;
      observationsArchiveOnly = result.archiveOnly === true;
      observationsFetchedAt = Number.isFinite(Date.parse(result.fetchedAt)) ? result.fetchedAt : null;
      observationsLoaded = true;
    } catch (cause) {
      if (!request.signal.aborted && !destroyed) {
        observationsError = cause instanceof Error ? cause.message : 'Observationerne kunne ikke hentes.';
      }
    } finally {
      if (observationController === request) observationController = undefined;
      if (!request.signal.aborted) observationsLoading = false;
    }
  }

  async function loadIndex() {
    if (destroyed) return;
    indexController?.abort();
    const request = new AbortController();
    indexController = request;
    loading = true;
    try {
      const response = await fetch('/api/bbc-maps', { signal: request.signal });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
      if (!Array.isArray(result.products) || result.products.some((product) =>
        typeof product?.id !== 'string' || !Array.isArray(product.timeseries) ||
        product.timeseries.some((frame) =>
          typeof frame?.key !== 'string' || !/^\d{4}-\d{2}-\d{2}-\d{4}-[a-f0-9]{12}$/.test(frame.key) ||
          !Number.isFinite(Date.parse(frame.timestamp))
        ))) throw new Error('BBC returnerede et ugyldigt kortindeks');
      if (destroyed || request.signal.aborted) return;
      const previousKey = selectedFrame?.key;
      const previousTime = selectedFrame?.timestamp;
      products = result.products.filter((product) => product.timeseries.length > 0);
      if (!products.length) throw new Error('BBC har ingen tilgængelige kortprodukter.');
      fetchedAt = Number.isFinite(Date.parse(result.fetchedAt)) ? result.fetchedAt : null;
      indexStale = result.stale === true;
      indexArchiveOnly = result.archiveOnly === true;
      omittedProducts = Array.isArray(result.omitted)
        ? result.omitted.filter((id) => typeof id === 'string' && /^[a-z0-9-]{1,54}$/.test(id))
        : [];
      error = null;
      if (!selectedProductId || !products.some((product) => product.id === selectedProductId)) {
        const preferred = products.find((product) => product.id === 'world-cloud-prec-fog')?.id ??
          products.find((product) => product.region === 'world')?.id ?? products[0].id;
        selectProduct(preferred);
      } else {
        const frames = selectedProduct.timeseries;
        let next = frames.findIndex((frame) => frame.key === previousKey);
        if (next < 0 && previousTime) next = frames.findIndex((frame) => frame.timestamp === previousTime);
        frameIndex = next >= 0 ? next : Math.min(frameIndex, frames.length - 1);
        if (frames.length < 2) stop();
        updateWeatherLayer();
      }
    } catch (cause) {
      if (!request.signal.aborted && !destroyed) {
        error = cause instanceof Error ? cause.message : 'BBC-kortdata kunne ikke hentes.';
      }
    } finally {
      if (indexController === request) indexController = undefined;
      loading = false;
    }
  }

  function togglePlayback() {
    if (playing) {
      autoplay = false;
      stop();
      return;
    }
    autoplay = true;
    start();
  }

  onMount(() => {
    let active = true;
    import('leaflet').then((module) => {
      if (!active || destroyed) return;
      leaflet = module.default;
      map = leaflet.map(mapElement, { minZoom: 1, maxZoom: 8, zoomControl: true });
      baseLayer = leaflet.tileLayer('/api/bbc-maps/base/{z}/{x}/{y}', {
        minZoom: 1, maxZoom: 10, maxNativeZoom: 7, tms: true, attribution: 'MeteoGroup Broadcast'
      }).addTo(map);
      observationLayer = leaflet.layerGroup().addTo(map);
      map.setView([54.5, -3.5], 5);
      void loadIndex();
      void loadObservations();
      indexTimer = setInterval(loadIndex, 5 * 60 * 1000);
      observationTimer = setInterval(loadObservations, 5 * 60 * 1000);
    }).catch((cause) => {
      if (!destroyed) {
        loading = false;
        error = cause instanceof Error ? cause.message : 'Kortet kunne ikke startes.';
      }
    });
    const onVisibilityChange = () => {
      if (document.hidden) stop();
      else start();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      active = false;
      destroyed = true;
      indexController?.abort();
      observationController?.abort();
      stop();
      document.removeEventListener('visibilitychange', onVisibilityChange);
      clearInterval(indexTimer);
      clearInterval(observationTimer);
      map?.remove();
    };
  });
</script>

<section class="bbc-maps" aria-label="BBC-vejrkort">
  <h3>BBC-vejrkort</h3>
  <div class="controls">
    {#if !onTimelineChange}<button onclick={loadIndex} disabled={loading}>Opdater kortindeks</button>{/if}
    <button onclick={loadObservations} disabled={observationsLoading}>Opdater observationer</button>
    <label>
      Kort
      <select value={selectedProductId} onchange={(event) => selectProduct(event.currentTarget.value)} disabled={!products.length}>
        {#each products as product (product.id)}
          <option value={product.id}>{productLabel(product)}</option>
        {/each}
      </select>
    </label>
    {#if !onTimelineChange}<button onclick={togglePlayback} disabled={!selectedProduct || selectedProduct.timeseries.length < 2}>
      {playing ? 'Pause' : 'Afspil'}
    </button>
    <label class="timeline">
      Tidspunkt
      <input
        type="range"
        min="0"
        max={Math.max(0, (selectedProduct?.timeseries.length ?? 1) - 1)}
        step="1"
        value={frameIndex}
        disabled={!selectedProduct || selectedProduct.timeseries.length < 2}
        oninput={(event) => selectTimelineIndex(Number(event.currentTarget.value))}
      />
    </label>
    {#if displayedTimestamp}<output>{displayTime(displayedTimestamp)}</output>{/if}{/if}
    {#if loadingTiles && selectedFrame}<span role="status">Henter {displayTime(selectedFrame.timestamp)}…</span>{/if}
  </div>

  <div class="map" bind:this={mapElement} role="application" aria-label="Interaktivt BBC-vejrkort"></div>
  <p class="attribution">Kortfliser og kortdata fra BBC. Dækning og tidspunkter varierer mellem produkterne.</p>
  {#if fetchedAt}<p class="note">Kortindeks hentet {displayTime(fetchedAt)}{indexArchiveOnly ? ' · fra arkiv' : ''}.</p>{/if}
  {#if !onTimelineChange}<p class="note">Vejrkortets datahentning: ukendt.</p>{/if}
  {#if indexStale}<p class="notice" role="status">Et ældre kortindeks fra arkivet anvendes; det kan være forældet.</p>{/if}
  {#if omittedProducts.length}<p class="notice" role="status">Ugyldige eller ukendte kortprodukter er udeladt: {omittedProducts.join(', ')}.</p>{/if}
  {#if observationsStale}<p class="notice" role="status">Ældre observationer fra arkivet anvendes{observationsFetchedAt ? ` (hentet ${displayTime(observationsFetchedAt)})` : ''}; de kan være forældede.</p>
  {:else if observationsArchiveOnly && observationsFetchedAt}<p class="note">Observationer fra arkiv, hentet {displayTime(observationsFetchedAt)}.</p>{/if}
  {#if observationsFetchedAt}<p class="note">BBC-observationer hentet {displayTime(observationsFetchedAt)}.</p>
  {:else}<p class="note">BBC-observationernes datahentning: ukendt.</p>{/if}
  {#if observationsLoading}<p class="note" role="status">Opdaterer BBC-observationer …</p>{/if}
  {#if loading}<p class="note" role="status">Henter BBC-kortdata …</p>{/if}
  {#if error}
    <p class="notice" role="status">BBC-kortet kunne ikke {products.length ? 'opdateres; tidligere kortdata vises stadig' : 'hentes'}: {error}</p>
  {/if}
  {#if tileError}<p class="notice" role="status">Nogle kortfliser er ikke tilgængelige i arkivet eller hos BBC.</p>{/if}
  {#if observationsError}
    <p class="notice" role="status">BBC-observationerne kunne ikke {observationsLoaded ? 'opdateres; tidligere observationer vises stadig' : 'hentes'}: {observationsError}</p>
  {/if}
</section>

<style>
  .bbc-maps { color: #edf5ff; }
  .controls { display: flex; flex-wrap: wrap; align-items: end; gap: .75rem; margin-bottom: .65rem; }
  label { display: flex; flex-direction: column; gap: .2rem; font-size: .85rem; }
  select, button { min-height: 2.25rem; padding: .35rem .6rem; border: 1px solid #8bbbe2; border-radius: 5px; background: #15273d; color: inherit; }
  button { cursor: pointer; }
  button:disabled, select:disabled { opacity: .55; cursor: default; }
  .timeline { flex: 1 1 240px; }
  .timeline input { width: 100%; }
  output { font-size: .85rem; }
  .map { width: 100%; height: min(62vh, 520px); min-height: 300px; border-radius: 8px; background: #dce7eb; }
  .attribution, .note, .notice { font-size: .82rem; }
  .attribution, .note { color: #b7c8dc; }
  .notice { color: #ffd78c; }
</style>
