<script>
  import BbcMaps from './BbcMaps.svelte';
  import DmiMapImage from './DmiMapImage.svelte';
  import DmiWmsOverview from './DmiWmsOverview.svelte';
  import RadarOverview from './RadarOverview.svelte';
  import SatelliteOverview from './SatelliteOverview.svelte';

  let { city } = $props();
  let selectedMap = $state(city.coverage?.radar === false ? 'bbc' : 'radar');
  let timeline = $state(null);
  let selectedTime = $state(null);
  const dmiImages = {
    pressure: { type: 'pressure', alt: 'DMI lufttrykskort' },
    polar: { type: 'satellite', alt: 'DMI polarsat-billede' },
    radarImage: { type: 'radar', alt: 'DMI radarbillede' }
  };
  let image = $derived(dmiImages[selectedMap]);

  function updateTimeline(next) {
    timeline = next;
    const time = 'displayedTime' in next ? next.displayedTime : next.times[next.index];
    if (Number.isFinite(time)) selectedTime = time;
  }

  function selectMap(event) {
    timeline = null;
    selectedMap = event.currentTarget.value;
  }

  function displayTime(time) {
    return new Date(time).toLocaleString('da-DK', {
      timeZone: city.timeZone ?? 'Europe/Copenhagen',
      weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit'
    });
  }

  function displayRetrievedAt(value) {
    return Number.isFinite(value) ? new Date(value).toLocaleString('da-DK', {
      timeZone: city.timeZone ?? 'Europe/Copenhagen',
      weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit'
    }) : 'ukendt';
  }
</script>

<section class="weather-maps" aria-labelledby="maps-title">
  <div class="heading"><h2 id="maps-title">Vejrkort</h2></div>
  <div class="body">
    <div class="controls">
      <label for="weather-map-select">Kort og kilde</label>
      <select id="weather-map-select" value={selectedMap} onchange={selectMap}>
        {#if city.coverage?.radar !== false}<option value="radar">Radar · RainViewer</option>{/if}
        {#if city.coverage?.dmi !== false}
          <option value="satellite">Satellit · DMI</option>
          <option value="dmi">Radar, nedbør, vind og temperatur · DMI</option>
          <option value="pressure">Lufttrykskort · DMI</option>
          <option value="polar">Polarsat · DMI</option>
          <option value="radarImage">Radarbilleder · DMI</option>
        {/if}
        <option value="bbc">Vejrkort · BBC</option>
      </select>
    </div>
    <p class="note">Én kilde vises ad gangen. Ved skift vælges det nærmeste tilgængelige tidspunkt; kildernes dækning og tidsintervaller kan være forskellige.</p>
    <div class="timeline" aria-label="Fælles tidslinje for vejrkort">
      <button onclick={() => timeline?.refresh?.()} disabled={!timeline?.refresh || timeline.loading}>
        Opdater dette kort
      </button>
      <button onclick={() => timeline?.toggle()} disabled={!timeline || timeline.loading || timeline.times.length < 2}>
        {timeline?.playing ? 'Pause' : 'Afspil'}
      </button>
      <label for="weather-map-time">Tidspunkt</label>
      <input id="weather-map-time" type="range" min="0" max={Math.max(0, (timeline?.times.length ?? 1) - 1)}
        value={timeline?.index ?? 0} step="1" disabled={!timeline || timeline.loading || timeline.times.length < 2}
        oninput={(event) => timeline?.select(Number(event.currentTarget.value))} />
      {#if timeline?.times.length && Number.isFinite(timeline.times[timeline.index])}
        <output for="weather-map-time" aria-live="polite">
          {timeline.source}: {displayTime(timeline.times[timeline.index])}
          {#if timeline.referenceTime}<small> · modelkørsel {displayTime(timeline.referenceTime)}</small>{/if}
          {#if 'displayedTime' in timeline && !Number.isFinite(timeline.displayedTime)}
            <small> · kortbilledet er ikke indlæst</small>
          {:else if 'displayedTime' in timeline && timeline.displayedTime !== timeline.times[timeline.index]}
            <small> · kortet viser {displayTime(timeline.displayedTime)}</small>
          {/if}
        </output>
      {:else}
        <span role="status">Afventer tidslinje</span>
      {/if}
    </div>
    <p class="note" aria-live="polite">Data hentet: {displayRetrievedAt(timeline?.dataRetrievedAt)}</p>
    {#key selectedMap}
      {#if selectedMap === 'radar'}
        <RadarOverview {city} requestedTime={selectedTime} onTimelineChange={updateTimeline} />
      {:else if selectedMap === 'satellite'}
        <SatelliteOverview {city} requestedTime={selectedTime} onTimelineChange={updateTimeline} />
      {:else if selectedMap === 'dmi'}
        <DmiWmsOverview {city} requestedTime={selectedTime} onTimelineChange={updateTimeline} />
      {:else if selectedMap === 'bbc'}
        <BbcMaps locations={city.bbcId ? [city.bbcId] : []} requestedTime={selectedTime} onTimelineChange={updateTimeline} />
      {:else if image}
        <DmiMapImage {...image} requestedTime={selectedTime} onTimelineChange={updateTimeline} />
      {/if}
    {/key}
  </div>
</section>

<style>
  .weather-maps { border: 1px solid var(--border); border-radius: 14px; background: var(--panel); overflow: hidden; }
  .heading { padding: .8rem 1rem; border-bottom: 1px solid var(--border); }
  h2 { margin: 0; }
  .body { padding: 1rem; }
  .controls, .timeline { display: flex; flex-wrap: wrap; align-items: center; gap: .6rem; }
  .timeline { margin: .75rem 0; }
  .timeline input { flex: 1 1 220px; min-width: 0; }
  .timeline output { font-size: .85rem; }
  .note { color: var(--muted); font-size: .85rem; }
  select, button { max-width: 100%; padding: .45rem .6rem; border: 1px solid #536a83; border-radius: 6px; background: var(--panel-2); color: var(--text); }
  button:disabled { opacity: .5; }
</style>
