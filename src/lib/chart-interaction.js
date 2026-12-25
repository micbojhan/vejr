export function isChartTap(start, end) {
  return start !== null && start.pointerId === end.pointerId && end.button === 0 &&
    Math.hypot(end.clientX - start.clientX, end.clientY - start.clientY) <= 8;
}

export function nearestVisibleChartPoint(lines, position, size, hiddenSources = []) {
  if (!Number.isFinite(position.x) || !Number.isFinite(position.y) ||
      !Number.isFinite(size.width) || size.width <= 0 ||
      !Number.isFinite(size.height) || size.height <= 0) return null;
  let nearest = null;
  let distance = 24;
  for (const line of lines) {
    if (hiddenSources.includes(line.id)) continue;
    for (const point of line.points) {
      const dx = (point.x - position.x) * size.width / 980;
      const dy = (point.y - position.y) * size.height / 195;
      const candidate = Math.hypot(dx, dy);
      if (candidate <= distance) {
        nearest = { line, point };
        distance = candidate;
      }
    }
  }
  return nearest;
}
