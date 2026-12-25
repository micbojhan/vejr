// Natural Earth 1:10m physical coastline and admin-0 land boundaries, public domain.
// The pinned source makes the bundled, offline outlines reproducible.
import { writeFile } from 'node:fs/promises';
import proj4 from 'proj4';

const revision = 'ca96624a56bd078437bca8184e78163e5039ad19';
const origin = `https://raw.githubusercontent.com/nvkelso/natural-earth-vector/${revision}/geojson`;
const projection = '+proj=laea +lat_0=90 +lon_0=10 +datum=WGS84 +units=m +no_defs';
const tolerance = 0.1;

function simplify(points) {
  if (points.length < 3) return points;
  const [a, b] = [points[0], points.at(-1)];
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const length = dx * dx + dy * dy;
  let max = 0, index = 0;
  for (let i = 1; i < points.length - 1; i++) {
    const t = length ? Math.max(0, Math.min(1, ((points[i][0] - a[0]) * dx + (points[i][1] - a[1]) * dy) / length)) : 0;
    const distance = Math.hypot(points[i][0] - a[0] - t * dx, points[i][1] - a[1] - t * dy);
    if (distance > max) { max = distance; index = i; }
  }
  return max > tolerance
    ? [...simplify(points.slice(0, index + 1)).slice(0, -1), ...simplify(points.slice(index))]
    : [a, b];
}

function pathFor(data) {
  const parts = [];
  function line(coordinates) {
    let points = [];
    function flush() {
      if (points.length > 1) {
        parts.push(simplify(points).map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(2)},${y.toFixed(2)}`).join(''));
      }
      points = [];
    }
    for (const [lon, lat] of coordinates) {
      // This generous geographic window fully encloses the projected map.
      if (lon < 0 || lon > 22 || lat < 50 || lat > 63) { flush(); continue; }
      const [x, y] = proj4('EPSG:4326', projection, [lon, lat]);
      points.push([(x + 300000) * 512 / 700000, (-3350000 - y) * 512 / 700000]);
    }
    flush();
  }
  for (const feature of data.features) {
    const geometry = feature.geometry;
    if (geometry?.type === 'LineString') line(geometry.coordinates);
    if (geometry?.type === 'MultiLineString') geometry.coordinates.forEach(line);
  }
  return parts.join('');
}

const result = {};
for (const [key, file] of Object.entries({
  coastline: 'ne_10m_coastline.geojson',
  borders: 'ne_10m_admin_0_boundary_lines_land.geojson'
})) {
  const response = await fetch(`${origin}/${file}`);
  if (!response.ok) throw new Error(`${file}: HTTP ${response.status}`);
  result[key] = pathFor(await response.json());
}
await writeFile('src/lib/dmi-map-outlines.json', `${JSON.stringify(result)}\n`);
