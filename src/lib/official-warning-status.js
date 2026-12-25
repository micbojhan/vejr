const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

export function getOfficialWarningStatus(resource, source, now = Date.now()) {
  if (!resource || typeof resource !== 'object') return { state: 'unavailable', count: null };
  if (typeof resource.error === 'string' && resource.error.length) {
    return { state: 'error', count: null, error: resource.error };
  }

  const warnings = resource.data?.warnings;
  if (!Array.isArray(warnings) ||
      !warnings.every((warning) => isObject(warning) && Object.keys(warning).length > 0)) {
    return { state: 'unverified', count: null };
  }
  if (source === 'yr' && warnings.length > 0) {
    return { state: 'unverified', count: warnings.length };
  }
  const retrievedAt = resource.retrievedAt;
  if (typeof retrievedAt !== 'string' || !Number.isFinite(Date.parse(retrievedAt))) {
    return { state: 'unverified', count: warnings.length };
  }
  const age = now - Date.parse(retrievedAt);
  if (!Number.isFinite(now) || age < -60_000 || age > 30 * 60_000) {
    return { state: 'unverified', count: warnings.length };
  }
  return {
    state: warnings.length ? 'active' : 'none',
    count: warnings.length,
    retrievedAt
  };
}
