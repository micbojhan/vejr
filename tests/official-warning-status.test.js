import assert from 'node:assert/strict';
import test from 'node:test';
import { getOfficialWarningStatus } from '../src/lib/official-warning-status.js';

const retrievedAt = '2026-12-25T12:00:00Z';
const now = Date.parse('2026-12-25T12:15:00Z');

test('only a valid source response with a retrieval time establishes no warnings', () => {
  assert.deepEqual(getOfficialWarningStatus({
    data: { warnings: [] }, retrievedAt
  }, 'dmi', now), { state: 'none', count: 0, retrievedAt });
  assert.deepEqual(getOfficialWarningStatus({
    data: { warnings: [] }, retrievedAt
  }, 'yr', now), { state: 'none', count: 0, retrievedAt });
});

test('reports warning records without assigning unsupported severity or validity', () => {
  assert.deepEqual(getOfficialWarningStatus({
    data: { warnings: [{ headline: 'Official source record' }] }, retrievedAt
  }, 'dmi', now), { state: 'active', count: 1, retrievedAt });
  assert.deepEqual(getOfficialWarningStatus({
    data: { warnings: [{ headline: 'Unparsed alert' }] }, retrievedAt
  }, 'yr', now), { state: 'unverified', count: 1 });
});

test('missing, failed, stale-timed, or malformed source data is never treated as no warnings', () => {
  for (const resource of [
    null,
    { error: 'upstream unavailable' },
    { data: { warnings: [] } },
    { data: { warnings: [] }, retrievedAt: 'not-a-date' },
    { data: { warnings: [{}] }, retrievedAt },
    { data: { warnings: 'none' }, retrievedAt }
  ]) {
    const result = getOfficialWarningStatus(resource, 'dmi', now);
    assert.notEqual(result.state, 'none');
  }
  assert.deepEqual(getOfficialWarningStatus({ error: 'offline' }, 'yr'), {
    state: 'error', count: null, error: 'offline'
  });

  test('old and future-dated responses cannot establish current warning status', () => {
    const resource = { data: { warnings: [] }, retrievedAt };
    assert.equal(getOfficialWarningStatus(resource, 'dmi', now + 31 * 60_000).state, 'unverified');
    assert.equal(getOfficialWarningStatus(resource, 'dmi', Date.parse(retrievedAt) - 61_000).state, 'unverified');
    assert.equal(getOfficialWarningStatus(resource, 'dmi', Date.parse(retrievedAt) + 30 * 60_000).state, 'none');
  });
});
