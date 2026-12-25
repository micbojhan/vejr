<script>
  import { onMount } from 'svelte';
  import 'leaflet/dist/leaflet.css';

  let { locations = [] } = $props();
  let mapElement = $state();
  let products = $state([]);
  let selectedProductId = $state('');
  let frameIndex = $state(0);
  let loading = $state(true);
  let error = $state(null);
  let tileError = $state(false);
  let observationsError = $state(null);
  let playing = $state(false);

  let leaflet;
  let map;
  let baseLayer;
  let weatherLayer;
  let observationLayer;
  let animationTimer;
  let destroyed = false;
  let indexController;
  let observationController;
  let indexTimer;

  const selectedProduct = $derived(products.find((product) => product.id === selectedProductId));
  const selectedFrame = $derived(selectedProduct?.timeseries[frameIndex]);
  const locationIds = () => {
    if (Array.isArray(locations)) return locations.map(String).map((id) => id.trim()).filter(Boolean);
    return String(locations ?? '').split(',').map((id) => id.trim()).filter(Boolean);
  };

  function productLabel(product) {
    const name = product.id.replace(/^(uk|world)-/, '').replaceAll('-', ' ');
    const title = name.charAt(0).toUpperCase() + name.slice(1);
    return `${product.region === 'uk' ? 'UK' : 'World'} · ${title}`;
  }

  function displayTime(value) {
    return new Date(value).toLocaleString('en-GB', {
      timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short',
      hour: '2-digit', minute: '2-digit', timeZoneName: 'short'
    });
  }

  function stop() {
    clearInterval(animationTimer);
    animationTimer = undefined;
    playing = false;
  }

  function updateWeatherLayer() {
    if (!map || !selectedProduct || !selectedFrame) return;
    tileError = false;
    if (weatherLayer) map.removeLayer(weatherLayer);
    map.setMinZoom(selectedProduct.minZoom);
    map.setMaxZoom(selectedProduct.maxZoom);
    weatherLayer = leaflet.tileLayer(
      `/api/bbc-maps/tile/${selectedProduct.id}/${selectedFrame.key}/{z}/{x}/{y}`,
      {
        minZoom: selectedProduct.minZoom,
        maxZoom: selectedProduct.maxZoom,
        minNativeZoom: selectedProduct.minNativeZoom,
        maxNativeZoom: selectedProduct.maxZoom,
        tileSize: 512,
        tms: true,
        opacity: 0.82,
        attribution: 'BBC Weather'
      }
    );
    weatherLayer.on('tileerror', () => { tileError = true; });
    weatherLayer.on('tileload', () => { tileError = false; });
    weatherLayer.addTo(map);
  }

  function selectProduct(id) {
    const product = products.find((candidate) => candidate.id === id);
    if (!product) return;
    stop();
    selectedProductId = id;
    const currentTime = Date.now();
    frameIndex = product.timeseries.reduce((nearest, frame, index) =>
      Math.abs(Date.parse(frame.timestamp) - currentTime) <
        Math.abs(Date.parse(product.timeseries[nearest].timestamp) - currentTime)
        ? index
        : nearest, 0);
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
      return;
    }
    observationController?.abort();
    const request = new AbortController();
    observationController = request;
    try {
      const query = new URLSearchParams({ locations: ids.join(',') });
      const response = await fetch(`/api/bbc-maps/observations?${query}`, { signal: request.signal });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
      if (!result?.data || result.data.type !== 'FeatureCollection' || !Array.isArray(result.data.features)) {
        throw new Error('BBC returned an invalid observations collection');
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
    } catch (cause) {
      if (!request.signal.aborted && !destroyed) {
        observationLayer?.clearLayers();
        observationsError = cause instanceof Error ? cause.message : 'Could not load map observations.';
      }
    }
  }

  async function loadIndex() {
    if (destroyed) return;
    indexController?.abort();
    const request = new AbortController();
    indexController = request;
    try {
      const response = await fetch('/api/bbc-maps', { signal: request.signal });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
      if (!Array.isArray(result.products) || result.products.some((product) =>
        typeof product?.id !== 'string' || !Array.isArray(product.timeseries) ||
        product.timeseries.some((frame) =>
          typeof frame?.key !== 'string' || !/^\d{4}-\d{2}-\d{2}-\d{4}$/.test(frame.key) ||
          !Number.isFinite(Date.parse(frame.timestamp))
        ))) throw new Error('BBC returned an invalid map index');
      if (destroyed || request.signal.aborted) return;
      products = result.products.filter((product) => product.timeseries.length > 0);
      if (!products.length) throw new Error('BBC has no map products available.');
      error = null;
      if (!selectedProductId || !products.some((product) => product.id === selectedProductId)) {
        const preferred = products.some((product) => product.id === 'uk-radar')
          ? 'uk-radar'
          : products[0].id;
        selectProduct(preferred);
      } else {
        frameIndex = Math.min(frameIndex, selectedProduct.timeseries.length - 1);
        updateWeatherLayer();
      }
      await loadObservations();
    } catch (cause) {
      if (!request.signal.aborted && !destroyed) {
        error = cause instanceof Error ? cause.message : 'Could not load BBC map data.';
      }
    } finally {
      if (indexController === request) indexController = undefined;
      loading = false;
    }
  }

  function togglePlayback() {
    if (playing) {
      stop();
      return;
    }
    if (!selectedProduct || selectedProduct.timeseries.length < 2) return;
    playing = true;
    animationTimer = setInterval(() => {
      frameIndex = (frameIndex + 1) % selectedProduct.timeseries.length;
      updateWeatherLayer();
    }, 1500);
  }

  onMount(() => {
    let active = true;
    import('leaflet').then((module) => {
      if (!active || destroyed) return;
      leaflet = module.default;
      map = leaflet.map(mapElement, { minZoom: 1, maxZoom: 8, zoomControl: true });
      baseLayer = leaflet.tileLayer('/api/bbc-maps/base/{z}/{x}/{y}', {
        minZoom: 1, maxZoom: 10, maxNativeZoom: 7, tms: true, attribution: '© BBC'
      }).addTo(map);
      observationLayer = leaflet.layerGroup().addTo(map);
      map.setView([54.5, -3.5], 5);
      void loadIndex();
      indexTimer = setInterval(loadIndex, 5 * 60 * 1000);
    }).catch((cause) => {
      if (!destroyed) {
        loading = false;
        error = cause instanceof Error ? cause.message : 'Could not initialize the map.';
      }
    });

    return () => {
      active = false;
      destroyed = true;
      indexController?.abort();
      observationController?.abort();
      stop();
      clearInterval(indexTimer);
      map?.remove();
    };
  });
</script>

<section class="bbc-maps" aria-label="BBC weather maps">
  <div class="controls">
    <label>
      Map
      <select value={selectedProductId} onchange={(event) => selectProduct(event.currentTarget.value)} disabled={!products.length}>
        {#each products as product (product.id)}
          <option value={product.id}>{productLabel(product)}</option>
        {/each}
      </select>
    </label>
    <button onclick={togglePlayback} disabled={!selectedProduct || selectedProduct.timeseries.length < 2}>
      {playing ? 'Pause' : 'Play'}
    </button>
    <label class="timeline">
      Time
      <input
        type="range"
        min="0"
        max={Math.max(0, (selectedProduct?.timeseries.length ?? 1) - 1)}
        step="1"
        value={frameIndex}
        disabled={!selectedProduct || selectedProduct.timeseries.length < 2}
        oninput={(event) => {
          stop();
          frameIndex = Number(event.currentTarget.value);
          updateWeatherLayer();
        }}
      />
    </label>
    {#if selectedFrame}<output>{displayTime(selectedFrame.timestamp)}</output>{/if}
  </div>

  <div class="map" bind:this={mapElement} role="application" aria-label="Interactive BBC weather map"></div>
  <p class="attribution">BBC map tiles and map data. Coverage and available times vary by product.</p>
  {#if loading}<p class="note" role="status">Loading archived BBC map data…</p>{/if}
  {#if error}<p class="notice" role="status">BBC maps are unavailable: {error}</p>{/if}
  {#if tileError}<p class="notice" role="status">Some map tiles are not available in the local archive or from BBC.</p>{/if}
  {#if observationsError}<p class="notice" role="status">BBC observations could not be loaded: {observationsError}</p>{/if}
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
