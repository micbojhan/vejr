<script>
  import { onMount } from 'svelte';
  import {
    cloudSymbol, createMeteogramPointer, dayDomain, localDate, METEOGRAM_AXIS_START, METEOGRAM_AXIS_WIDTH,
    meteogramIssuedAt, meteogramPoints, meteogramPrecipitationIntervals, meteogramSources, meteogramTimeZone,
    seriesPath, sunEvents
  } from './single-model-meteogram.js';

  let { city, sources, selectedDate = null, celestial = null, loading = false } = $props();
  let now = $state(Date.now());
  onMount(() => {
    const timer = setInterval(() => { now = Date.now(); }, 60_000);
    return () => clearInterval(timer);
  });
  let sourceId = $state(null);
  let selectedTime = $state(null);
  let zone = $derived(meteogramTimeZone(city?.timeZone));
  let date = $derived(selectedDate ?? localDate(now, zone));
  let domain = $derived(dayDomain(date, zone));
  let available = $derived(meteogramSources(sources));
  let source = $derived(available.find((item) => item.id === sourceId) ??
    available.find((item) => item.id === 'met') ?? available[0]);
  let points = $derived(meteogramPoints(source, domain));
  let index = $derived(Math.max(0, points.findIndex((point) => point.time === selectedTime)));
  let current = $derived(points[index]);
  let events = $derived(sunEvents(celestial, date, zone, domain));
  let retrievals = $derived([...new Set(points.map((point) => point.retrievedAt))]);
  let issuedAt = $derived(meteogramIssuedAt(source));
  let temperatures = $derived(points.map((point) => point.temperature).filter(Number.isFinite));
  let winds = $derived(points.flatMap((point) => [point.windSpeed, point.windGust]).filter(Number.isFinite));
  let precipitation = $derived(meteogramPrecipitationIntervals(source, domain));
  let rain = $derived(precipitation.known.map((interval) => interval.value));
  let low = $derived(temperatures.length ? Math.min(...temperatures) - 1 : 0);
  let high = $derived(temperatures.length ? Math.max(...temperatures) + 1 : 1);
  let maxWind = $derived(Math.max(1, ...winds));
  let maxRain = $derived(Math.max(1, ...rain));
  let ticks = $derived(domain ? Array.from(
    { length: Math.ceil((domain.end - domain.start) / 10_800_000) },
    (_, i) => domain.start + i * 10_800_000
  ) : []);
  const x = (time) => METEOGRAM_AXIS_START + (time - domain.start) / (domain.end - domain.start) * METEOGRAM_AXIS_WIDTH;
  const pointer = createMeteogramPointer();
  const tempY = (value) => 155 - (value - low) / (high - low) * 90;
  const windY = (value) => 372 - value / maxWind * 65;
  const value = (number, unit) => Number.isFinite(number)
    ? `${new Intl.NumberFormat('da-DK', { maximumFractionDigits: 1 }).format(number)} ${unit}` : '—';
  const clock = (time) => new Intl.DateTimeFormat('da-DK', {
    timeZone: zone, hour: '2-digit', minute: '2-digit', timeZoneName: 'shortOffset'
  }).format(time);
  const dateTime = (time) => time ? new Intl.DateTimeFormat('da-DK', {
    timeZone: zone, dateStyle: 'short', timeStyle: 'short'
  }).format(new Date(time)) : 'ukendt';

  function chooseIndex(event) {
    selectedTime = points[Number(event.currentTarget.value)]?.time ?? null;
  }

  function choosePointer(event, phase) {
    const time = pointer[phase](event, points, domain, event.currentTarget.getBoundingClientRect());
    if (time !== null) selectedTime = time;
  }
</script>

<section id="single-model-meteogram" aria-labelledby="meteogram-heading" class="meteogram">
  <div class="heading">
    <div>
      <h2 id="meteogram-heading">Meteogram for én kilde</h2>
      <p>{city?.name ?? 'Valgt sted'} · {date} · {zone}</p>
    </div>
    {#if available.length}
      <label>Vælg kilde
        <select value={source?.id} onchange={(event) => { sourceId = event.currentTarget.value; selectedTime = null; }}>
          {#each available as option (option.id)}
            <option value={option.id}>{option.label}</option>
          {/each}
        </select>
      </label>
    {/if}
  </div>
  {#if loading && !available.length}
    <p role="status">Henter prognoser …</p>
  {:else if !domain}
    <p role="status">Den valgte dato er ikke gyldig i tidszonen.</p>
  {:else if !available.length}
    <p role="status">Ingen anvendelige prognosekilder er tilgængelige.</p>
  {:else}
    <p>
      Kilde: <strong>{source.label}</strong> · Hentet:
      {retrievals.length === 1 ? dateTime(retrievals[0]) : retrievals.length > 1 ? 'varierer eller er ukendt' : 'ukendt'}
      {#if issuedAt} · Prognosen opdateret: {dateTime(issuedAt)}{/if}
    </p>
    {#if source.id === 'yr' || source.id === 'dmi'}
      <p class="note">Kildens webdata har usikkert dokumenterede enheder; nedbør og vind vises ikke her.</p>
    {/if}
    {#if !points.length}
      <p role="status">Ingen anvendelige værdier for denne kilde på den valgte lokale dag.</p>
    {:else}
      <p class="note">Skravering: ukendt nedbør · vælg et tidspunkt i grafen eller på skyderen.</p>
      <details>
        <summary>Sådan læses grafen</summary>
        <p class="note">Cirklerne viser skydække fra tom (0 %) til fyldt, ikke vejrtype eller dagslys. Nedbør gælder den følgende time. Vindpile peger med vinden; grader angiver retningen, vinden kommer fra. Manglende værdier er ikke nul.</p>
        <p class="note">Skravering i nedbørsruden: ukendt eller ikke dokumenteret nedbør. Ingen søjle uden skravering betyder kendt 0 mm. Søjler afklippes ved dagens grænser; værdien gælder hele den oprindelige time.</p>
      </details>
      <div class="scroll">
        <svg viewBox="0 0 1160 425" role="img" aria-labelledby="chart-title chart-desc"
          onpointerdown={(event) => pointer.down(event)}
          onpointermove={(event) => choosePointer(event, 'move')}
          onpointerup={(event) => choosePointer(event, 'up')}
          onpointercancel={(event) => pointer.cancel(event)}
          onpointerleave={(event) => pointer.cancel(event)}>
          <title id="chart-title">Prognose fra {source.label}</title>
          <desc id="chart-desc">Fælles tidsakse for skydække, temperatur, nedbør og vind. Skravering i nedbørsruden angiver manglende data. Brug skyderen efter grafen til at læse værdierne.</desc>
          <defs>
            <pattern id="meteogram-rain-missing" width="8" height="8" patternUnits="userSpaceOnUse">
              <path d="M-2,2 L2,-2 M0,8 L8,0 M6,10 L10,6" class="hatch" />
            </pattern>
          </defs>
          {#each precipitation.missing as interval}
            <rect x={x(interval.start)} y="205" width={x(interval.end) - x(interval.start)} height="65" class="rain-missing">
              <title>Ukendt eller ikke dokumenteret nedbør: {clock(interval.start)}–{clock(interval.end)}</title>
            </rect>
          {/each}
          {#each ticks as tick}
            <line x1={x(tick)} x2={x(tick)} y1="20" y2="385" class="gridline" />
            <text x={x(tick)} y="407" text-anchor="middle">{clock(tick)}</text>
          {/each}
          <text x="4" y="34">Sky</text>
          <text x="4" y="85">°C</text>
          <text x="4" y="215">mm</text>
          <text x="4" y="320">m/s</text>
          {#if temperatures.length}
            <text x="64" y="68" text-anchor="end">{value(high, '')}</text>
            <text x="64" y="158" text-anchor="end">{value(low, '')}</text>
          {/if}
          {#if rain.length}<text x="64" y="208" text-anchor="end">{value(maxRain, '')}</text>{/if}
          {#if winds.length}<text x="64" y="310" text-anchor="end">{value(maxWind, '')}</text>{/if}
          <line x1="70" x2="1130" y1="175" y2="175" class="separator" />
          <line x1="70" x2="1130" y1="285" y2="285" class="separator" />
          <line x1="70" x2="1130" y1="372" y2="372" class="separator" />
          {#each events as event}
            <line x1={x(event.time)} x2={x(event.time)} y1="15" y2="385" class="sun" />
            <text x={x(event.time) + 3} y="18" class="sun-label">{event.key === 'sunrise' ? '☀↑' : '☀↓'}<title>{event.label} {clock(event.time)}</title></text>
          {/each}
          {#each points as point (point.time)}
            {#if point.cloudCover !== null}
              <text x={x(point.time)} y="48" text-anchor="middle" class="cloud">{cloudSymbol(point.cloudCover)}<title>Skydække {value(point.cloudCover, '%')}</title></text>
              <text x={x(point.time)} y="61" text-anchor="middle" class="cloud-value">{point.cloudCover}%</text>
            {/if}
            {#if point.temperature !== null}
              <circle cx={x(point.time)} cy={tempY(point.temperature)} r="3" class="temperature" />
            {/if}
            {#if point.windSpeed !== null}
              <circle cx={x(point.time)} cy={windY(point.windSpeed)} r="3" class="wind" />
            {/if}
            {#if point.windGust !== null}
              <circle cx={x(point.time)} cy={windY(point.windGust)} r="3" class="gust" />
            {/if}
            {#if point.windDirection !== null}
              <text x={x(point.time)} y="300" text-anchor="middle" transform="rotate({point.windDirection + 180} {x(point.time)} 295)" class="arrow">↑<title>Vind fra {value(point.windDirection, '°')}</title></text>
            {/if}
          {/each}
          {#each precipitation.known as interval}
            {#if interval.value > 0}
              <rect x={x(interval.start)} y={270 - interval.value / maxRain * 65}
                width={x(interval.end) - x(interval.start)}
                height={Math.max(1, interval.value / maxRain * 65)} class="rain">
                <title>{clock(interval.from)}–{clock(interval.to)}: {value(interval.value, 'mm')} for hele timen</title>
              </rect>
            {/if}
          {/each}
          <path d={seriesPath(points, 'temperature', x, tempY)} class="temperature line" />
          <path d={seriesPath(points, 'windSpeed', x, windY)} class="wind line" />
          <path d={seriesPath(points, 'windGust', x, windY)} class="gust line" />
          {#if current}<line x1={x(current.time)} x2={x(current.time)} y1="20" y2="385" class="selected" />{/if}
        </svg>
      </div>
      <div class="legend"><span class="temperature-key">● Temperatur</span><span class="rain-key">■ Nedbør</span><span class="wind-key">● Vind</span><span class="gust-key">○ Vindstød</span><span>↑ Vindens retning</span></div>
      <label class="picker">Vælg tidspunkt: <strong>{clock(current.time)}</strong>
        <input type="range" min="0" max={points.length - 1} step="1" value={index}
          aria-valuetext={clock(current.time)} oninput={chooseIndex} />
      </label>
      <div class="details" aria-live="polite">
        <span>Temperatur <strong>{value(current.temperature, '°C')}</strong></span>
        <span>Nedbør næste time <strong>{value(current.precipitation, 'mm')}</strong></span>
        <span>Vind <strong>{value(current.windSpeed, 'm/s')}</strong></span>
        <span>Vindstød <strong>{value(current.windGust, 'm/s')}</strong></span>
        <span>Vind fra <strong>{value(current.windDirection, '°')}</strong></span>
        <span>Skydække <strong>{value(current.cloudCover, '%')}</strong></span>
        <span>Hentet <strong>{dateTime(current.retrievedAt)}</strong></span>
      </div>
      {#if events.length}
        <p class="note">Yr: {events.map((event) => `${event.label} ${clock(event.time)}`).join(' · ')}</p>
      {/if}
    {/if}
  {/if}
</section>

<style>
  .meteogram { padding: 1rem; border: 1px solid #53677a; border-radius: .75rem; background: #142638; color: #eef6ff; }
  .heading { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: .75rem; }
  h2, p { margin: .25rem 0 .65rem; }
  label { display: grid; gap: .35rem; }
  select { padding: .5rem; max-width: 100%; }
  .note { font-size: .85rem; color: #d3e2ef; }
  .scroll { overflow-x: auto; }
  svg { display: block; width: 100%; min-width: 850px; height: auto; cursor: crosshair; }
  svg text { fill: #e5f1fc; font-size: 13px; }
  .gridline, .separator { stroke: #53677a; stroke-width: 1; }
  .sun { stroke: #ffe083; stroke-dasharray: 4 4; }
  .sun-label { fill: #ffe083; font-size: 16px; }
  .cloud { font-size: 17px; }
  .cloud-value { font-size: 9px; }
  .rain { fill: #58a9ed; }
  .hatch { fill: none; stroke: #95a9b9; stroke-width: 1; opacity: .6; }
  .rain-missing { fill: url(#meteogram-rain-missing); }
  .temperature { fill: #ffb765; stroke: #ffb765; }
  .wind { fill: #76ddbc; stroke: #76ddbc; }
  .gust { fill: #142638; stroke: #d8b8ff; stroke-width: 2; }
  .line { fill: none; stroke-width: 2; }
  .gust.line { stroke-dasharray: 5 3; }
  .arrow { fill: #76ddbc; font-size: 16px; }
  .selected { stroke: white; stroke-width: 1; stroke-dasharray: 3 3; pointer-events: none; }
  .legend, .details { display: flex; flex-wrap: wrap; gap: .5rem 1rem; font-size: .85rem; }
  .temperature-key { color: #ffb765; }
  .rain-key { color: #75c4ff; }
  .wind-key { color: #76ddbc; }
  .gust-key { color: #d8b8ff; }
  .picker { margin: .9rem 0; }
  input { width: 100%; min-height: 2rem; }
  .details span { display: grid; }
</style>
