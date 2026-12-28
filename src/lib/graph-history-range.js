export const EXTENDED_GRAPH_HISTORY_HOURS = 50;
export const LEGACY_LONG_GRAPH_HISTORY_HOURS = 266;
export const LONG_GRAPH_HISTORY_HOURS = 746;

export function isGraphHistoryHours(value) {
  return value === 12 || value === EXTENDED_GRAPH_HISTORY_HOURS ||
    value === LEGACY_LONG_GRAPH_HISTORY_HOURS || value === LONG_GRAPH_HISTORY_HOURS;
}

export function parseGraphHistoryHours(params) {
  const values = params.getAll('hours');
  if (!values.length) return 12;
  if (values.length !== 1 ||
      !['12', String(EXTENDED_GRAPH_HISTORY_HOURS), String(LEGACY_LONG_GRAPH_HISTORY_HOURS),
        String(LONG_GRAPH_HISTORY_HOURS)].includes(values[0])) return null;
  return Number(values[0]);
}
