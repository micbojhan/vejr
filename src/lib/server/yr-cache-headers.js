export function applyYrCacheHeaders(headers, policy) {
  for (const directive of (headers.get('cache-control') ?? '').split(',')) {
    const match = /^\s*max-age\s*=\s*(?:"(\d+)"|(\d+))\s*$/i.exec(directive);
    if (match) {
      const seconds = Number(match[1] ?? match[2]);
      policy.setMinimumDelay(Math.min(seconds * 1000, Number.MAX_SAFE_INTEGER));
    }
  }
  const expires = Date.parse(headers.get('expires') ?? '');
  if (Number.isFinite(expires)) {
    policy.setExpiresAt(expires);
    // Also enforce the server's relative lifetime in case the clocks differ.
    const date = Date.parse(headers.get('date') ?? '');
    if (Number.isFinite(date) && expires > date) policy.setMinimumDelay(expires - date);
  }
}
