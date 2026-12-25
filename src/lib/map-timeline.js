export function nearestMapFrameIndex(times, requestedTime) {
  if (!times.length) return -1;
  if (!Number.isFinite(requestedTime)) return times.length - 1;
  let nearest = -1;
  let distance = Infinity;
  for (let index = 0; index < times.length; index++) {
    if (!Number.isFinite(times[index])) continue;
    const difference = Math.abs(times[index] - requestedTime);
    if (difference < distance) {
      nearest = index;
      distance = difference;
    }
  }
  return nearest;
}
