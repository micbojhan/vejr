<script>
  import { reportWeatherErrors } from './weather-errors.svelte.js';

  let status = $state(null);
  let error = $state(null);
  let loading = $state(false);
  reportWeatherErrors('collection-status', () => [
    error && `Dataindsamling: ${error}`,
    status?.disk?.lowSpace && 'Dataindsamling: Lav diskplads.',
    ...(status?.jobs ?? []).filter((job) => !job.lastSucceeded)
      .map((job) => `Dataindsamling: ${job.key} fejlede ved seneste forsøg; se serverloggen.`)
  ]);

  async function load() {
    loading = true;
    try {
      const response = await fetch('/api/collection-status');
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
      status = result;
      error = null;
    } catch (cause) {
      error = cause instanceof Error ? cause.message : 'Ukendt fejl';
    } finally {
      loading = false;
    }
  }
  const time = (value) => value == null ? 'aldrig' : new Date(value).toLocaleString('da-DK');
</script>

<details>
  <summary>Drift og dataindsamling</summary>
  <p>Status viser faktiske indsamlingsforsøg, ikke cachehits. En succes er ikke en garanti for, at alle målinger er aktuelle.</p>
  <button type="button" onclick={load} disabled={loading}>{loading ? 'Henter...' : 'Hent eller opdater status'}</button>
  {#if error}<p role="status">{error}</p>{/if}
  {#if status}
    <p>Ledig diskplads: {(status.disk.freeBytes / 1024 ** 3).toFixed(1)} GiB.
      Oprydningsgrænse ved næste kørsel: {status.disk.retentionDays} dage{status.disk.lowSpace ? ' – lav diskplads' : ''}.</p>
    {#if status.disk.lowSpace}
      <p role="status">SQLite genbruger frigjorte sider, men filen bliver ikke nødvendigvis mindre. Frigør diskplads og kontrollér loggen.</p>
    {/if}
    {#if status.jobs.length}
      <ul>
        {#each status.jobs as job (job.key)}
          <li>{job.key}: seneste forsøg {time(job.lastAttempt)}, seneste succes {time(job.lastSuccess)}
            , seneste fejl {time(job.lastError)}
            {#if !job.lastSucceeded} – seneste forsøg fejlede; se serverloggen{/if}
          </li>
        {/each}
      </ul>
    {:else}
      <p>Ingen indsamlingsforsøg registreret endnu.</p>
    {/if}
  {/if}
</details>
