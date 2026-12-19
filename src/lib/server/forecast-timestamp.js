// Require an explicit, known offset and reject calendar dates normalized by Date.parse.
export function forecastTimestamp(value) {
  if (typeof value !== 'string') return NaN;
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:\d{2})$/.exec(value);
  if (!match || match[3] === '-00:00' || /[1-9]/.test((match[2] ?? '').slice(3))) return NaN;
  if (match[3] !== 'Z' &&
      (Number(match[3].slice(1, 3)) > 23 || Number(match[3].slice(4, 6)) > 59)) return NaN;
  const local = Date.parse(`${match[1]}Z`);
  if (!Number.isFinite(local) || new Date(local).toISOString().slice(0, 19) !== match[1]) return NaN;
  return Date.parse(value);
}
