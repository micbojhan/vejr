<script>
  let { days, label } = $props();
  const uid = $props.id();

  const columnWidth = 54;
  const left = 46;
  const tempTop = 34;
  const tempBottom = 170;
  const rainTop = 196;
  const rainBottom = 262;
  let hasRain = $derived(days.some((day) => Number.isFinite(day.precipitation)));
  let hasProbability = $derived(days.some((day) => Number.isFinite(day.probability)));
  let hasFrost = $derived(days.some((day) => Number.isFinite(day.frost)));
  let height = $derived(hasRain || hasProbability ? 300 : 206);
  let width = $derived(left + days.length * columnWidth + 12);
  let temperatures = $derived(days.flatMap((day) => [day.minimum, day.maximum]).filter(Number.isFinite));
  let minimum = $derived(temperatures.length ? Math.floor(Math.min(...temperatures)) - 1 : 0);
  let maximum = $derived(temperatures.length ? Math.ceil(Math.max(...temperatures)) + 1 : 1);
  let maxRain = $derived(Math.max(1, Math.ceil(Math.max(0, ...days.map((day) => day.precipitation).filter(Number.isFinite)))));
  const x = (index) => left + index * columnWidth + columnWidth / 2;
  const y = (value) => tempBottom - (value - minimum) * (tempBottom - tempTop) / (maximum - minimum);
  const rainY = (value) => rainBottom - value * (rainBottom - rainTop) / maxRain;
  const probabilityY = (value) => rainBottom - value * (rainBottom - rainTop) / 100;
  const number = (value, digits = 0) => Number.isFinite(value) ? value.toFixed(digits) : '–';
  // Colour by temperature so cold and warm days are visible at a glance.
  const colour = (value) => {
    if (!Number.isFinite(value)) return '#8aa0b6';
    const stops = [[-10, [120, 170, 255]], [0, [120, 220, 255]], [10, [255, 214, 102]], [20, [255, 150, 90]], [30, [255, 90, 90]]];
    const upper = stops.findIndex(([limit]) => value <= limit);
    if (upper <= 0) return `rgb(${stops[upper === 0 ? 0 : stops.length - 1][1].join(',')})`;
    const [lowValue, low] = stops[upper - 1];
    const [highValue, high] = stops[upper];
    const ratio = (value - lowValue) / (highValue - lowValue);
    return `rgb(${low.map((part, index) => Math.round(part + (high[index] - part) * ratio)).join(',')})`;
  };
  let probabilityPath = $derived(days.reduce((path, day, index) => Number.isFinite(day.probability)
    ? `${path}${path && Number.isFinite(days[index - 1]?.probability) ? ' L' : ' M'}${x(index)},${probabilityY(day.probability)}`
    : path, '').trim());
</script>

<div class="daily-chart" role="region" aria-label={`${label}: rul vandret for flere dage`}>
  <svg viewBox={`0 0 ${width} ${height}`} style={`width: ${width}px`} role="img" aria-label={label}>
    <defs>
      {#each days as day, index (day.key)}
        <linearGradient id={`${uid}-range-${index}`} x1="0" y1="1" x2="0" y2="0">
          <stop offset="0" stop-color={colour(day.minimum)} />
          <stop offset="1" stop-color={colour(day.maximum)} />
        </linearGradient>
      {/each}
    </defs>
    {#each [maximum, (maximum + minimum) / 2, minimum] as tick}
      <line x1={left} y1={y(tick)} x2={width - 8} y2={y(tick)} class="gridline" />
      <text x={left - 6} y={y(tick) + 4} text-anchor="end">{number(tick)}°</text>
    {/each}
    {#if minimum < 0 && maximum > 0}
      <line x1={left} y1={y(0)} x2={width - 8} y2={y(0)} class="zero" />
    {/if}
    {#each days as day, index (day.key)}
      <g>
        <title>{day.title}: {number(day.minimum)}–{number(day.maximum)} °C{Number.isFinite(day.precipitation) ? ` · nedbør ${number(day.precipitation, 1)} mm` : ''}{Number.isFinite(day.probability) ? ` · nedbørsrisiko ${number(day.probability)} %` : ''}{Number.isFinite(day.frost) ? ` · frostrisiko ${number(day.frost)} %` : ''}</title>
        <rect x={x(index) - columnWidth / 2 + 1} y="20" width={columnWidth - 2} height={height - 20} class="hover-column" />
        <text x={x(index)} y="13" text-anchor="middle" class="day">{day.label}</text>
        {#if Number.isFinite(day.minimum) && Number.isFinite(day.maximum)}
          <rect x={x(index) - 9} y={y(day.maximum)} width="18" height={Math.max(3, y(day.minimum) - y(day.maximum))} rx="9" fill={`url(#${uid}-range-${index})`} class="range" />
          <text x={x(index)} y={y(day.maximum) - 5} text-anchor="middle" class="max">{number(day.maximum)}°</text>
          <text x={x(index)} y={y(day.minimum) + 14} text-anchor="middle" class="min">{number(day.minimum)}°</text>
        {/if}
        {#if hasFrost && day.frost > 0}
          <text x={x(index) + 17} y={y(day.minimum) + 4} text-anchor="middle" class="frost" style={`opacity: ${0.35 + day.frost / 100 * 0.65}`}>❄</text>
        {/if}
        {#if Number.isFinite(day.precipitation)}
          <rect x={x(index) - 12} y={rainY(day.precipitation)} width="24" height={rainBottom - rainY(day.precipitation)} rx="3" class="rain" />
          {#if day.precipitation >= 0.1}<text x={x(index)} y={rainY(day.precipitation) - 4} text-anchor="middle" class="rain-label">{number(day.precipitation, 1)}</text>{/if}
        {/if}
      </g>
    {/each}
    {#if hasRain || hasProbability}
      <line x1={left} y1={rainBottom} x2={width - 8} y2={rainBottom} class="gridline" />
      <text x={left - 6} y={rainBottom + 4} text-anchor="end" class="axis">0</text>
      {#if hasRain}<text x={left - 6} y={rainTop + 4} text-anchor="end" class="axis">{maxRain} mm</text>{/if}
      {#if probabilityPath}
        <path d={probabilityPath} class="probability" />
        {#each days as day, index (day.key)}
          {#if Number.isFinite(day.probability)}<circle cx={x(index)} cy={probabilityY(day.probability)} r="2.5" class="probability-point" />{/if}
        {/each}
      {/if}
      {#each days as day, index (day.key)}
        <text x={x(index)} y={rainBottom + 16} text-anchor="middle" class="date">{day.date}</text>
      {/each}
    {:else}
      {#each days as day, index (day.key)}
        <text x={x(index)} y={tempBottom + 30} text-anchor="middle" class="date">{day.date}</text>
      {/each}
    {/if}
  </svg>
</div>
<div class="legend" aria-hidden="true">
  <span><i class="range-key"></i>Laveste–højeste °C</span>
  {#if hasRain}<span><i class="rain-key"></i>Nedbør mm</span>{/if}
  {#if hasProbability}<span><i class="probability-key"></i>Nedbørsrisiko %</span>{/if}
  {#if hasFrost}<span>❄ Frostrisiko</span>{/if}
</div>

<style>
  .daily-chart { overflow-x: auto; }
  svg { display: block; max-width: none; border-radius: 10px; background: #0c192a; }
  text { fill: #c1d0e0; font: 11px Segoe UI, sans-serif; }
  .day { fill: #edf5ff; font-weight: 700; }
  .date { fill: #9fb3c8; font-size: 10px; }
  .max { fill: #ffd0b0; font-weight: 700; }
  .min { fill: #b9dcff; }
  .frost { fill: #cfeaff; font-size: 12px; }
  .gridline { stroke: #36506b; stroke-width: 1; }
  .zero { stroke: #7fb7ff; stroke-dasharray: 4 3; opacity: .6; }
  .hover-column { fill: transparent; }
  g:hover .hover-column { fill: #ffffff10; }
  .range { stroke: #0c192a; stroke-width: 1; }
  .rain { fill: #51b8ff; opacity: .75; }
  .rain-label { fill: #a6d9fc; font-size: 10px; }
  .probability { fill: none; stroke: #2fe0c4; stroke-width: 2; stroke-dasharray: 5 3; }
  .probability-point { fill: #2fe0c4; }
  .axis { font-size: 10px; }
  .legend { display: flex; flex-wrap: wrap; gap: .9rem; margin-top: .5rem; color: #b7c8dc; font-size: .8rem; }
  .legend span { display: inline-flex; align-items: center; gap: .35rem; }
  .legend i { display: inline-block; }
  .range-key { width: .6rem; height: 1rem; border-radius: 5px; background: linear-gradient(#ff9a5a, #78dcff); }
  .rain-key { width: .8rem; height: .8rem; border-radius: 2px; background: #51b8ff; }
  .probability-key { width: 1.3rem; border-top: 2px dashed #2fe0c4; }
</style>
