<script>
  let { label, items = [], loading = false, error = null, refresh, timeZone = 'Europe/Copenhagen', note = null } = $props();

  function time(value) {
    if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) return null;
    return new Date(value).toLocaleString('da-DK', { timeZone, dateStyle: 'short', timeStyle: 'short' });
  }
</script>

<div class="source-control">
  <div class="heading">
    <strong>{label}</strong>
    <button type="button" onclick={refresh} disabled={loading || !refresh} aria-label={`Opdater ${label}`}>
      {loading ? 'Henter…' : 'Opdater'}
    </button>
  </div>
  {#each items as item}
    <div class="item">
      {item.label}: {#if item.unavailable}{item.unavailable}{:else if time(item.time)}hentet <time datetime={item.time}>{time(item.time)}</time>{:else}hentetid ukendt{/if}
      {#if item.error}<span class="warning"> · {item.error}{item.retained ? ' (seneste gode data vises)' : ''}</span>{/if}
    </div>
  {/each}
  {#if note}<div>{note}</div>{/if}
  {#if error}<div class="warning" role="status">{error} · seneste gode data beholdes, hvis de findes</div>{/if}
</div>

<style>
  .source-control { min-width: 0; padding: .6rem .75rem; border: 1px solid var(--border); border-radius: 8px; color: var(--muted); font-size: .8rem; }
  .heading { display: flex; justify-content: space-between; align-items: center; gap: .75rem; color: var(--text); }
  .item { overflow-wrap: anywhere; }
  button { flex: none; padding: .25rem .55rem; border: 1px solid #6888a8; border-radius: 5px; background: var(--panel-2); color: var(--text); cursor: pointer; }
  button:disabled { opacity: .6; cursor: default; }
  .warning { color: #ffd78c; }
</style>
