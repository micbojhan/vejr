import assert from 'node:assert/strict';
import test from 'node:test';
import { collectDmiBackfill, dmiBackfillJobs } from '../src/lib/server/dmi-backfill.js';

test('backfill archives each validated DMI page and preserves the 30-day query', async () => {
  const now = Date.parse('2026-12-19T22:30:00Z');
  const jobs = [{ kind: 'observation', id: '06072', parameter: 'temp_dry' }];
  const saved = [];
  const requested = [];
  const waits = [];
  const result = await collectDmiBackfill({
    now, jobs, archive: { save: async (item) => saved.push(item) },
    wait: async (ms) => waits.push(ms), random: () => 0,
    logger: { log() {}, error() {} },
    fetchImpl: async (url) => {
      requested.push(new URL(url));
      const offset = Number(url.searchParams.get('offset') ?? 0);
      const features = offset ? [] : [{ type: 'Feature', properties: {
        stationId: '06072', parameterId: 'temp_dry', observed: '2026-12-19T21:40:00Z', value: 4
      } }];
      const next = new URL(url);
      next.searchParams.set('offset', '1');
      return Response.json({ type: 'FeatureCollection', features, numberReturned: features.length,
        links: offset ? [] : [{ rel: 'next', href: next.toString() }] });
    }
  });
  assert.deepEqual(result.failures, []);
  assert.equal(result.records, 1);
  assert.equal(result.pages, 2);
  assert.equal(requested[0].searchParams.get('datetime'), '2026-11-19T22:30:00.000Z/2026-12-19T22:30:00.000Z');
  assert.deepEqual(saved.map(({ source, resource }) => [source, resource]), [
    ['dmi-observation-backfill', 'observation-06072-temp_dry'],
    ['dmi-observation-backfill', 'observation-06072-temp_dry-offset-1']
  ]);
  assert.deepEqual(waits, [1000]);
});

test('backfill rejects unsafe pagination and reports failed resources', async () => {
  const saved = [];
  const result = await collectDmiBackfill({
    now: Date.parse('2026-12-19T22:30:00Z'),
    jobs: [{ kind: 'municipality', id: '0751', parameter: 'mean_temp', resolution: 'hour' }],
    archive: { save: async (item) => saved.push(item) }, logger: { log() {}, error() {} },
    fetchImpl: async () => Response.json({
      type: 'FeatureCollection', numberReturned: 1,
      features: [{ type: 'Feature', properties: { municipalityId: '0751', parameterId: 'mean_temp', timeResolution: 'hour' } }],
      links: [{ rel: 'next', href: 'https://example.com/other?offset=1' }]
    })
  });
  assert.equal(result.failures.length, 1);
  assert.match(result.failures[0].error, /Unsafe/);
  assert.deepEqual(saved, []);
  const jobs = dmiBackfillJobs();
  assert.ok(jobs.some((job) => job.kind === 'stationClimate' && job.id === '06039' && job.parameter === 'mean_temp'));
  assert.ok(jobs.some((job) => job.kind === 'observation' && job.id === '06072' && job.parameter === 'temp_dry'));
  assert.ok(jobs.some((job) => job.kind === 'municipality' && job.id === '0740' && job.resolution === 'hour'));
  assert.ok(jobs.filter((job) => job.kind !== 'municipality').every((job) =>
    ['06039', '06068', '06072', '05135'].includes(job.id)));
});
