import assert from 'node:assert/strict';
import test from 'node:test';
import { cities } from '../src/lib/cities.js';
import { preloadSatelliteFrames, satellitePosition, validSatelliteFrames } from '../src/lib/satellite-player.js';

const frames = [1, 2, 3, 4, 5].map((time) => ({
  time, url: `/api/dmi-satellite-frames/sattest/${time}`
}));

test('satellite timeline accepts only ordered local images for the selected layer', () => {
  assert.equal(validSatelliteFrames('sattest', frames), true);
  assert.equal(validSatelliteFrames('msg_ir', frames), false);
  assert.equal(validSatelliteFrames('sattest', [frames[1], frames[0]]), false);
  assert.equal(validSatelliteFrames('sattest', [frames[0], frames[0]]), false);
  assert.equal(validSatelliteFrames('sattest', [{ time: 1, url: 'https://example.org/1' }]), false);
});

test('preloading limits concurrency, retains successful images in time order and reports failures', async () => {
  let active = 0;
  let maxActive = 0;
  const requested = [];
  const progress = [];
  const visible = [];
  const result = await preloadSatelliteFrames(frames, {
    signal: new AbortController().signal,
    onProgress: (done, total) => progress.push([done, total]),
    onFrame: ({ frame }) => visible.push(frame.time),
    load: async (url) => {
      requested.push(url);
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 2));
      active--;
      if (url.endsWith('/3')) throw new Error('missing image');
      return { url };
    }
  });
  assert.equal(requested[0], frames[4].url);
  assert.equal(maxActive, 4);
  assert.deepEqual(result.loaded.map((item) => item.frame.time), [1, 2, 4, 5]);
  assert.deepEqual(visible.toSorted((a, b) => a - b), [1, 2, 4, 5]);
  assert.equal(result.failed, 1);
  assert.deepEqual(progress.at(-1), [5, 5]);
});

test('a loaded frame is available immediately while other frames are still loading', async () => {
  let release;
  let firstReady;
  const slow = new Promise((resolve) => { release = resolve; });
  const ready = new Promise((resolve) => { firstReady = resolve; });
  const visible = [];
  const preload = preloadSatelliteFrames(frames, {
    signal: new AbortController().signal,
    load: async (url) => {
      if (!url.endsWith('/5')) await slow;
      return { url };
    },
    onFrame: ({ frame }) => {
      visible.push(frame.time);
      if (frame.time === 5) firstReady();
    }
  });
  try {
    await ready;
    assert.deepEqual(visible, [5]);
  } finally {
    release();
  }
  const result = await preload;
  assert.equal(result.loaded.length, 5);
});

test('a single available image is delivered for display without needing an animation', async () => {
  const visible = [];
  const result = await preloadSatelliteFrames([frames[0]], {
    signal: new AbortController().signal,
    load: async (url) => ({ url }),
    onFrame: ({ frame }) => visible.push(frame)
  });
  assert.deepEqual(visible, [frames[0]]);
  assert.equal(result.failed, 0);
});

test('an aborted load never returns a partial timeline', async () => {
  const controller = new AbortController();
  await assert.rejects(preloadSatelliteFrames(frames, {
    signal: controller.signal,
    load: async () => {
      controller.abort();
      throw new DOMException('Aborted', 'AbortError');
    }
  }), { name: 'AbortError' });
});

test('a late successful load does not publish an image after abort', async () => {
  const controller = new AbortController();
  const visible = [];
  await assert.rejects(preloadSatelliteFrames([frames[0]], {
    signal: controller.signal,
    load: async () => {
      controller.abort();
      return {};
    },
    onFrame: (item) => visible.push(item)
  }), { name: 'AbortError' });
  assert.deepEqual(visible, []);
});

test('preloading reuses previous images and loads only new frames', async () => {
  const image = { cached: true };
  const requested = [];
  const result = await preloadSatelliteFrames(frames.slice(0, 2), {
    signal: new AbortController().signal,
    previousImages: new Map([[frames[0].url, image]]),
    load: async (url) => {
      requested.push(url);
      return { url };
    }
  });
  assert.deepEqual(requested, [frames[1].url]);
  assert.equal(result.loaded[0].image, image);
});

test('images are decoded before publication, and abort interrupts decoding', async (t) => {
  const previousImage = globalThis.Image;
  t.after(() => {
    if (previousImage === undefined) delete globalThis.Image;
    else globalThis.Image = previousImage;
  });
  let release;
  let decoding;
  const decodeStarted = new Promise((resolve) => { decoding = resolve; });
  globalThis.Image = class {
    set src(value) {
      if (value) queueMicrotask(() => this.onload?.());
    }
    decode() {
      decoding();
      return new Promise((resolve) => { release = resolve; });
    }
  };
  const controller = new AbortController();
  const visible = [];
  const preload = preloadSatelliteFrames([frames[0]], {
    signal: controller.signal,
    onFrame: (item) => visible.push(item)
  });
  await decodeStarted;
  assert.deepEqual(visible, []);
  controller.abort();
  await assert.rejects(preload, { name: 'AbortError' });
  release();
  await Promise.resolve();
  assert.deepEqual(visible, []);
});

test('decode failures are reported as failed frames', async (t) => {
  const previousImage = globalThis.Image;
  t.after(() => {
    if (previousImage === undefined) delete globalThis.Image;
    else globalThis.Image = previousImage;
  });
  globalThis.Image = class {
    set src(value) { if (value) queueMicrotask(() => this.onload?.()); }
    decode() { return Promise.reject(new Error('bad image')); }
  };
  const result = await preloadSatelliteFrames([frames[0]], { signal: new AbortController().signal });
  assert.equal(result.failed, 1);
  assert.deepEqual(result.loaded, []);
});

test('city markers are within the projected Denmark image and follow geographic position', () => {
  const aarhus = satellitePosition(cities.aarhus);
  const silkeborg = satellitePosition(cities.silkeborg);
  assert.ok(aarhus.x > 0 && aarhus.x < 100 && aarhus.y > 0 && aarhus.y < 100);
  assert.ok(silkeborg.x < aarhus.x);
});
