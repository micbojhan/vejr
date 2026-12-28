import { mkdir, open } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { PNG } from 'pngjs';
import { fetchRadarTimeline } from './rainviewer.js';

const maxBytes = 1024 * 1024;
const day = 24 * 60 * 60 * 1000;
const maxAge = day;

export class RainviewerTileInputError extends Error {}

function parseTile(value) {
  const match = /^(radar|coverage)\/([a-zA-Z0-9]{1,32})\/(\d{1,2})\/(\d{1,3})\/(\d{1,3})$/.exec(value);
  if (!match) throw new RainviewerTileInputError('Ugyldig RainViewer-flise');
  const [, kind, frame, zText, xText, yText] = match;
  const z = Number(zText);
  const x = Number(xText);
  const y = Number(yText);
  if ((kind === 'coverage' && frame !== '0') || z > 7 || x >= 2 ** z || y >= 2 ** z ||
      String(z) !== zText || String(x) !== xText || String(y) !== yText) {
    throw new RainviewerTileInputError('Ugyldig RainViewer-flise');
  }
  return { kind, frame, z, x, y };
}

function cacheUntil(headers, now, kind) {
  const control = headers.get('cache-control') ?? '';
  if (/(?:^|,)\s*(?:no-store|no-cache|private)\b/i.test(control)) return now;
  const sharedAge = /(?:^|,)\s*s-maxage\s*=\s*"?(\d+)/i.exec(control);
  const normalAge = /(?:^|,)\s*max-age\s*=\s*"?(\d+)/i.exec(control);
  const seconds = Number((sharedAge ?? normalAge)?.[1]);
  const age = Number(headers.get('age') ?? 0);
  let duration;
  if (Number.isFinite(seconds)) {
    duration = Math.max(0, seconds - (Number.isFinite(age) && age > 0 ? age : 0)) * 1000;
  } else {
    const expires = Date.parse(headers.get('expires') ?? '');
    const date = Date.parse(headers.get('date') ?? '');
    duration = Number.isFinite(expires)
      ? Math.max(0, expires - (Number.isFinite(date) ? date : now) - (Number.isFinite(age) && age > 0 ? age * 1000 : 0))
      : kind === 'coverage' ? day : 10 * 60 * 1000;
  }
  return now + Math.min(maxAge, duration);
}

async function imageBytes(response) {
  const size = Number(response.headers.get('content-length'));
  if (Number.isFinite(size) && size > maxBytes) throw new Error('RainViewer-flisen er for stor');
  if (!response.body) throw new Error('RainViewer returnerede en tom flise');
  const reader = response.body.getReader();
  const chunks = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > maxBytes) {
        await reader.cancel();
        throw new Error('RainViewer-flisen er for stor');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = Buffer.concat(chunks, length);
  if (bytes.length < 24 || !bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ||
      bytes.readUInt32BE(16) !== 512 || bytes.readUInt32BE(20) !== 512) {
    throw new Error('RainViewer returnerede en ugyldig PNG-flise');
  }
  try {
    PNG.sync.read(bytes);
  } catch {
    throw new Error('RainViewer returnerede en ugyldig PNG-flise');
  }
  return bytes;
}

export function createRainviewerTileClient({
  directory = path.resolve('.env.rainviewer-tiles'),
  fetchImpl = (...args) => fetch(...args),
  getTimeline = fetchRadarTimeline,
  now = Date.now
} = {}) {
  const pending = new Map();

  async function withDatabase(callback) {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const file = path.join(directory, 'tiles.sqlite');
    const handle = await open(file, 'a', 0o600);
    await handle.close();
    const db = new DatabaseSync(file);
    try {
      db.exec(`
        PRAGMA busy_timeout = 10000;
        PRAGMA auto_vacuum = INCREMENTAL;
        CREATE TABLE IF NOT EXISTS rainviewer_tiles (
          tile_key TEXT PRIMARY KEY,
          fetched_at INTEGER NOT NULL,
          expires_at INTEGER NOT NULL,
          image BLOB NOT NULL
        );
      `);
      return callback(db);
    } finally {
      db.close();
    }
  }

  async function load(key, tile) {
    if (tile.kind === 'radar') {
      const timeline = await getTimeline();
      if (!timeline.frames.some((frame) => frame.path === `/v2/radar/${tile.frame}`)) {
        throw new RainviewerTileInputError('RainViewer-tidspunktet er ikke tilgængeligt');
      }
    }
    const cached = await withDatabase((db) => db.prepare(
      'SELECT image, expires_at FROM rainviewer_tiles WHERE tile_key = ? AND expires_at > ? AND fetched_at > ?'
    ).get(key, now(), now() - maxAge));
    if (cached) return { image: Buffer.from(cached.image), expiresAt: cached.expires_at };

    const prefix = tile.kind === 'radar' ? `radar/${tile.frame}` : 'coverage/0';
    const options = tile.kind === 'radar' ? '2/1_0' : '0/0_0';
    const response = await fetchImpl(`https://tilecache.rainviewer.com/v2/${prefix}/512/${tile.z}/${tile.x}/${tile.y}/${options}.png`, {
      headers: { Accept: 'image/png' },
      signal: AbortSignal.timeout(20_000)
    });
    if (!response.ok) throw new Error(`RainViewer svarede med HTTP ${response.status}`);
    if (!response.headers.get('content-type')?.toLowerCase().startsWith('image/png')) {
      throw new Error('RainViewer returnerede ikke en PNG-flise');
    }
    const image = await imageBytes(response);
    const fetchedAt = now();
    const expiresAt = cacheUntil(response.headers, fetchedAt, tile.kind);
    if (expiresAt > fetchedAt) {
      await withDatabase((db) => {
        db.exec('BEGIN IMMEDIATE');
        try {
          db.prepare(`INSERT INTO rainviewer_tiles (tile_key, fetched_at, expires_at, image) VALUES (?, ?, ?, ?)
            ON CONFLICT(tile_key) DO UPDATE SET fetched_at = excluded.fetched_at,
              expires_at = excluded.expires_at, image = excluded.image`).run(key, fetchedAt, expiresAt, image);
          db.prepare('DELETE FROM rainviewer_tiles WHERE fetched_at <= ?').run(fetchedAt - maxAge);
          db.exec('COMMIT');
        } catch (error) {
          db.exec('ROLLBACK');
          throw error;
        }
      });
    }
    return { image, expiresAt };
  }

  function getTile(key) {
    const tile = parseTile(key);
    if (pending.has(key)) return pending.get(key);
    const request = load(key, tile).finally(() => pending.delete(key));
    pending.set(key, request);
    return request;
  }
  getTile.cleanup = () => withDatabase((db) => {
    const time = now();
    return db.prepare('DELETE FROM rainviewer_tiles WHERE fetched_at <= ?').run(time - maxAge).changes;
  });
  return getTile;
}

export const fetchRainviewerTile = createRainviewerTileClient();
