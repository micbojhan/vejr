import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'vite';

test('Vite development hooks permit radar endpoints but block unclassified external fetches', async (t) => {
  const server = await createServer({
    configFile: false,
    appType: 'custom',
    server: { middlewareMode: true, watch: { ignored: ['**'] } },
    plugins: [{
      name: 'test-kit-environment',
      resolveId(id) { return id === '$app/environment' ? '\0test-kit-environment' : undefined; },
      load(id) { return id === '\0test-kit-environment' ? 'export const building = false, dev = true;' : undefined; }
    }]
  });
  t.after(() => server.close());
  const { handle = ({ event, resolve }) => resolve(event), handleFetch } = await server.ssrLoadModule('/src/hooks.server.js');
  let calls = 0;
  const resolve = async () => { calls++; return new Response('normal'); };
  for (const pathname of ['/api/rain-alert', '/api/nordic-radar/']) {
    const response = await handle({ event: { url: new URL(`http://localhost${pathname}`) }, resolve });
    assert.equal(response.status, 200);
    assert.equal(await response.text(), 'normal');
  }
  assert.equal(calls, 2);
  const event = { url: new URL('http://localhost/') };
  const network = async () => { calls++; return new Response('network'); };
  const blocked = await handleFetch({ event, request: new Request('https://unclassified.example/data'), fetch: network });
  assert.equal(blocked.status, 503);
  assert.equal(calls, 2);
  const internal = await handleFetch({ event, request: new Request('http://localhost/api/weather'), fetch: network });
  assert.equal(await internal.text(), 'network');
  assert.equal(calls, 3);
});
