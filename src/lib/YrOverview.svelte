<script>
  import { onMount } from 'svelte';

  let { city, site, loading, error } = $props();
  let now = $state(Date.now());
  onMount(() => {
    const timer = setInterval(() => { now = Date.now(); }, 60_000);
    return () => clearInterval(timer);
  });

  let timeZone = $derived((() => {
    const candidate = city.timeZone ?? 'UTC';
    try {
      new Intl.DateTimeFormat('da-DK', { timeZone: candidate });
      return candidate;
    } catch {
      return 'UTC';
    }
  })());
  let celestialDays = $derived((site?.celestial?.data?.days ?? [])
    .filter((day) => typeof day?.date === 'string' && day.date.slice(0, 10) >= localDateKey())
    .slice(0, 7));

  function localDateKey() {
    const parts = new Intl.DateTimeFormat('en', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit'
    }).formatToParts(new Date(now));
    const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
    return `${values.year}-${values.month}-${values.day}`;
  }

  function dateTime(value) {
    return new Date(value).toLocaleString('da-DK', {
      timeZone, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit'
    });
  }

  function dayLabel(value) {
    return new Date(`${value.slice(0, 10)}T00:00:00Z`).toLocaleDateString('da-DK', {
      timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long'
    });
  }

  function eventTime(value) {
    return value ? new Date(value).toLocaleTimeString('da-DK', {
      timeZone, hour: '2-digit', minute: '2-digit'
    }) : '—';
  }

  function retrievedLabel(event) {
    const source = event.source === 'celestial-single-day' ? 'endagssvar' : 'flerdagssvar';
    const time = new Date(event.retrievedAt).toLocaleString('da-DK', {
      timeZone, year: 'numeric', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit'
    });
    return `${source}, hentet ${time}`;
  }

  function validTime(event) {
    return event?.time && Number.isFinite(new Date(event.time).getTime()) ? event : null;
  }

  function wallClock(value) {
    const parts = new Intl.DateTimeFormat('en', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
    }).formatToParts(new Date(value));
    const values = Object.fromEntries(parts.map(({ type, value: part }) => [type, part]));
    return {
      date: `${values.year}-${values.month}-${values.day}`,
      hours: (Number(values.hour) % 24) + Number(values.minute) / 60
    };
  }

  function hourOnDay(value, date) {
    const local = wallClock(value);
    if (local.date < date) return 0;
    if (local.date > date) return 24;
    return local.hours;
  }

  function sunInterval(day) {
    const rise = validTime(day.sun?.sunrise);
    const set = validTime(day.sun?.sunset);
    const date = day.date.slice(0, 10);
    if (!rise && !set) return null;
    return [rise ? hourOnDay(rise.time, date) : 0, set ? hourOnDay(set.time, date) : 24];
  }

  function moonIntervals(day) {
    const rise = validTime(day.moon?.moonrise);
    const set = validTime(day.moon?.moonset);
    const date = day.date.slice(0, 10);
    const r = rise ? hourOnDay(rise.time, date) : null;
    const s = set ? hourOnDay(set.time, date) : null;
    if (r === null && s === null) return [];
    if (r === null) return [[0, s]];
    if (s === null) return [[r, 24]];
    return s < r ? [[0, s], [r, 24]] : [[r, s]];
  }

  function shortDay(value) {
    const parts = new Intl.DateTimeFormat('da-DK', { timeZone: 'UTC', weekday: 'short', day: 'numeric' })
      .formatToParts(new Date(`${value.slice(0, 10)}T00:00:00Z`));
    const weekday = parts.find((part) => part.type === 'weekday')?.value ?? '';
    const dayNumber = parts.find((part) => part.type === 'day')?.value ?? '';
    return `${weekday.endsWith('.') ? weekday : `${weekday}.`} ${dayNumber}.`;
  }

  function dayLength(day) {
    const rise = validTime(day.sun?.sunrise);
    const set = validTime(day.sun?.sunset);
    if (!rise || !set) return null;
    const minutes = Math.round((new Date(set.time) - new Date(rise.time)) / 60_000);
    if (minutes <= 0) return null;
    return `${Math.floor(minutes / 60)} t ${minutes % 60} min dagslys`;
  }

  function provenance(label, event) {
    return event ? `${label} ${eventTime(event.time)} · ${retrievedLabel(event)}` : `${label} —`;
  }

  function sunSummary(day) {
    return `Sol op ${eventTime(day.sun?.sunrise?.time)}, sol ned ${eventTime(day.sun?.sunset?.time)}`;
  }

  function moonSummary(day) {
    return `måne op ${eventTime(day.moon?.moonrise?.time)}, måne ned ${eventTime(day.moon?.moonset?.time)}`;
  }

  const ARC = { cx: 150, cy: 118, r: 105 };
  function arcPoint(fraction) {
    const angle = Math.PI * (1 - Math.min(1, Math.max(0, fraction)));
    return { x: ARC.cx + ARC.r * Math.cos(angle), y: ARC.cy - ARC.r * Math.sin(angle) };
  }

  function rays(r1, r2, count = 8) {
    return Array.from({ length: count }, (_, index) => {
      const angle = (index / count) * Math.PI * 2;
      return {
        x1: Math.cos(angle) * r1, y1: Math.sin(angle) * r1,
        x2: Math.cos(angle) * r2, y2: Math.sin(angle) * r2
      };
    });
  }

  let today = $derived(celestialDays[0]);
  let sunPosition = $derived((() => {
    const rise = validTime(today?.sun?.sunrise);
    const set = validTime(today?.sun?.sunset);
    if (!rise || !set) return null;
    const start = new Date(rise.time).getTime();
    const end = new Date(set.time).getTime();
    if (end <= start || now < start || now > end) return null;
    return arcPoint((now - start) / (end - start));
  })());
  let todayKey = $derived(localDateKey());
  let todayRise = $derived(validTime(today?.sun?.sunrise));
  let todaySet = $derived(validTime(today?.sun?.sunset));
  let todayLength = $derived(today ? dayLength(today) : null);
  let timeline = $derived(celestialDays.map((day) => ({
    day, sun: sunInterval(day), moons: moonIntervals(day), isToday: day.date.slice(0, 10) === todayKey
  })));
  let nowHours = $derived(wallClock(now).hours);
  const x = (hours) => (hours / 24) * 240;
</script>

{#snippet track({ day, sun, moons, isToday })}
  <div class="track-row">
    <span class={["track-day", { today: isToday }]}>{shortDay(day.date)}</span>
    <svg class="track" viewBox="0 0 240 20" preserveAspectRatio="none" role="img"
      aria-label={`${dayLabel(day.date)}: ${sunSummary(day)}, ${moonSummary(day)}`}>
      <rect class="track-bg" x="0" y="0" width="240" height="20" rx="3" />
      {#each [6, 12, 18] as hour (hour)}
        <line class="tick" x1={x(hour)} x2={x(hour)} y1="0" y2="20" />
      {/each}
      {#if sun && sun[1] > sun[0]}
        <rect class="sun-bar" x={x(sun[0])} y="2" width={x(sun[1] - sun[0])} height="10" rx="2">
          <title>{provenance('Sol op', validTime(day.sun?.sunrise))}; {provenance('Sol ned', validTime(day.sun?.sunset))}</title>
        </rect>
      {/if}
      {#each moons as [from, to], index (index)}
        {#if to > from}
          <rect class="moon-bar" x={x(from)} y="14" width={x(to - from)} height="4" rx="1">
            <title>{provenance('Måne op', validTime(day.moon?.moonrise))}; {provenance('Måne ned', validTime(day.moon?.moonset))}</title>
          </rect>
        {/if}
      {/each}
      {#if isToday}
        <line class="now-line" x1={x(nowHours)} x2={x(nowHours)} y1="0" y2="20" />
      {/if}
    </svg>
  </div>
{/snippet}

<section aria-labelledby="yr-overview-title">
  <h2 id="yr-overview-title">Yr for {city.name}</h2>
  {#if loading}
    <p role="status">Henter Yr-data...</p>
  {:else if error}
    <p class="notice" role="status">Yr-data er ikke tilgængelige: {error}</p>
  {:else if site}
    {#if site.forecast?.retrievedAt}
      <p class="note">Prognose hentet {dateTime(site.forecast.retrievedAt)}</p>
    {/if}
    <h3>Varsler fra Yr</h3>
    {#if site.warnings?.error}
      <p class="notice" role="status">Varsler kunne ikke fortolkes eller hentes: {site.warnings.error}</p>
    {:else if Array.isArray(site.warnings?.data?.warnings) && site.warnings.data.warnings.length === 0 && site.warnings.retrievedAt}
      <p>Yr-svaret indeholder ingen varsler for området.</p>
      <p class="note">Hentet {dateTime(site.warnings.retrievedAt)}</p>
    {:else}
      <p class="notice" role="status">Varsler kunne ikke fortolkes. Se de aktuelle varsler hos Yr.</p>
    {/if}
    <p><a href="https://www.yr.no/">Se aktuelle varsler og detaljer hos Yr</a></p>
    <p class="note">Data opdateres ikke automatisk og erstatter ikke Yr's aktuelle varsler.</p>
    <h3>Sol og måne</h3>
    {#if site.celestial?.error}
      <p class="notice" role="status">Sol- og månetider kunne ikke læses fra Yr-arkivet.</p>
    {:else if celestialDays.length}
      <p class="note">Arkiverede Yr-data · tider i {timeZone}</p>
      <div class="celestial-today">
        <figure class="sun-card">
          <figcaption>{dayLabel(today.date)}</figcaption>
          <svg class="sun-arc" viewBox="0 0 300 155" role="img"
            aria-label={`${sunSummary(today)}${todayLength ? `, ${todayLength}` : ''}${sunPosition ? ', solen er oppe nu' : ''}`}>
            <line class="horizon" x1="10" x2="290" y1={ARC.cy} y2={ARC.cy} />
            <path class={["arc", { night: !sunPosition }]}
              d={`M ${ARC.cx - ARC.r} ${ARC.cy} A ${ARC.r} ${ARC.r} 0 0 1 ${ARC.cx + ARC.r} ${ARC.cy}`} />
            <g class="mini-sun" transform={`translate(${ARC.cx - ARC.r} ${ARC.cy})`}>
              <title>{provenance('Sol op', todayRise)}</title>
              <circle r="5" />
              {#each rays(8, 11) as ray, index (index)}<line {...ray} />{/each}
            </g>
            <g class="mini-sun" transform={`translate(${ARC.cx + ARC.r} ${ARC.cy})`}>
              <title>{provenance('Sol ned', todaySet)}</title>
              <circle r="5" />
              {#each rays(8, 11) as ray, index (index)}<line {...ray} />{/each}
            </g>
            <text class="end-label" x={ARC.cx - ARC.r} y="148" text-anchor="middle">op {eventTime(todayRise?.time)}</text>
            <text class="end-label" x={ARC.cx + ARC.r} y="148" text-anchor="middle">ned {eventTime(todaySet?.time)}</text>
            {#if todayLength}
              <text class="length-label" x={ARC.cx} y={ARC.cy - 14} text-anchor="middle">{todayLength}</text>
            {/if}
            {#if sunPosition}
              <g class="sun-now" transform={`translate(${sunPosition.x} ${sunPosition.y})`}>
                <title>Solen nu</title>
                <circle r="10" />
                {#each rays(13, 18) as ray, index (index)}<line {...ray} />{/each}
              </g>
            {:else}
              <g class="night-sky">
                <title>Solen er under horisonten</title>
                <circle class="star" cx="95" cy="55" r="1.4" />
                <circle class="star" cx="205" cy="48" r="1.2" />
                <circle class="star" cx="178" cy="85" r="1" />
                <circle class="star" cx="118" cy="88" r="1" />
                <circle class="moon-disc" cx={ARC.cx} cy="62" r="16" />
                <circle class="moon-shadow" cx={ARC.cx + 8} cy="56" r="14" />
              </g>
            {/if}
          </svg>
        </figure>
        <figure class="moon-card">
          <figcaption>Månen</figcaption>
          <svg class="moon-icon" viewBox="0 0 120 150" role="img"
            aria-label={`${moonSummary(today).replace(/^m/, 'M')}`}>
            <circle class="moon-disc" cx="60" cy="50" r="28" />
            <circle class="moon-shadow" cx="74" cy="41" r="25" />
            <text class="end-label" x="60" y="112" text-anchor="middle">
              <title>{provenance('Måne op', validTime(today.moon?.moonrise))}</title>op {eventTime(today.moon?.moonrise?.time)}
            </text>
            <text class="end-label" x="60" y="138" text-anchor="middle">
              <title>{provenance('Måne ned', validTime(today.moon?.moonset))}</title>ned {eventTime(today.moon?.moonset?.time)}
            </text>
          </svg>
        </figure>
      </div>
      <div class="timeline">
        <div class="track-row axis" aria-hidden="true">
          <span></span>
          <div class="axis-labels">
            {#each ['00', '06', '12', '18', '24'] as label, index (label)}
              <span style:left={`${index * 25}%`}>{label}</span>
            {/each}
          </div>
        </div>
        {#each timeline as row (row.day.date)}
          {@render track(row)}
        {/each}
        <p class="legend" aria-hidden="true">
          <span class="swatch sun"></span>Dagslys <span class="swatch moon"></span>Måne oppe
        </p>
      </div>
    {:else}
      <p class="note" role="status">Ingen kommende sol- eller månetider er gemt i Yr-arkivet.</p>
    {/if}
  {/if}
</section>

<style>
  section { padding: 1rem; border: 1px solid #253a55; border-radius: 14px; background: #101d2f; }
  h2 { margin: 0 0 1rem; }
  h3 { margin: 0 0 .75rem; }
  p { margin: .5rem 0; }
  .note { color: #b7c8dc; font-size: .85rem; }
  .notice { color: #ffd78c; }
  a { color: #a9d8ff; }
  figure { margin: 0; }
  figcaption { color: #b7c8dc; font-size: .85rem; margin-bottom: .25rem; }
  figcaption::first-letter { text-transform: uppercase; }
  .celestial-today { display: grid; grid-template-columns: minmax(0, 3fr) minmax(0, 1fr); gap: .65rem; margin: .5rem 0 1rem; }
  .sun-card, .moon-card { padding: .6rem; border: 1px solid #253a55; border-radius: 10px; min-width: 0; }
  .moon-card { display: flex; flex-direction: column; }
  svg { display: block; width: 100%; height: auto; overflow: visible; }
  .sun-arc { max-width: 420px; margin: 0 auto; }
  .moon-icon { max-width: 110px; margin: auto; }
  .horizon { stroke: #3a5577; stroke-width: 1.5; }
  .arc { fill: none; stroke: #f5b941; stroke-width: 2.5; stroke-dasharray: 2 5; stroke-linecap: round; opacity: .85; }
  .arc.night { stroke: #6f86a3; opacity: .6; }
  .mini-sun circle { fill: #f5b941; }
  .mini-sun line { stroke: #f5b941; stroke-width: 1.5; stroke-linecap: round; }
  .sun-now circle { fill: #ffd24a; filter: drop-shadow(0 0 6px rgba(255, 200, 60, .8)); }
  .sun-now line { stroke: #ffd24a; stroke-width: 2.5; stroke-linecap: round; }
  .end-label { fill: #edf5ff; font-size: 15px; font-variant-numeric: tabular-nums; }
  .length-label { fill: #b7c8dc; font-size: 13px; }
  .star { fill: #edf5ff; opacity: .8; }
  .moon-disc { fill: #dfe7f2; }
  .moon-shadow { fill: #101d2f; }
  .moon-icon .end-label { font-size: 16px; }
  .timeline { display: grid; gap: .3rem; }
  .track-row { display: grid; grid-template-columns: 4.2rem minmax(0, 1fr); align-items: center; gap: .5rem; }
  .track-day { color: #b7c8dc; font-size: .85rem; white-space: nowrap; }
  .track-day.today { color: #edf5ff; font-weight: 600; }
  .track { height: 22px; overflow: hidden; border-radius: 4px; }
  .track-bg { fill: #0b1625; stroke: #253a55; stroke-width: 1; vector-effect: non-scaling-stroke; }
  .tick { stroke: #253a55; stroke-width: 1; vector-effect: non-scaling-stroke; }
  .sun-bar { fill: #f5b941; }
  .moon-bar { fill: #c7d3e3; opacity: .9; }
  .now-line { stroke: #ff6b6b; stroke-width: 2; vector-effect: non-scaling-stroke; }
  .axis-labels { position: relative; height: 1rem; color: #b7c8dc; font-size: .7rem; }
  .axis-labels span { position: absolute; transform: translateX(-50%); font-variant-numeric: tabular-nums; }
  .axis-labels span:first-child { transform: none; }
  .axis-labels span:last-child { transform: translateX(-100%); }
  .legend { color: #b7c8dc; font-size: .75rem; display: flex; align-items: center; gap: .35rem; flex-wrap: wrap; }
  .swatch { display: inline-block; width: 1.1rem; border-radius: 2px; }
  .swatch.sun { height: .55rem; background: #f5b941; }
  .swatch.moon { height: .25rem; background: #c7d3e3; margin-left: .6rem; }
  @media (max-width: 420px) {
    section { padding: .75rem; }
    .celestial-today { grid-template-columns: minmax(0, 2.2fr) minmax(0, 1fr); gap: .45rem; }
    .sun-card, .moon-card { padding: .4rem; }
    .track-row { grid-template-columns: 3.6rem minmax(0, 1fr); gap: .35rem; }
  }
</style>
