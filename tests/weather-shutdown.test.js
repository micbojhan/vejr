import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import test from 'node:test';

test('SIGTERM drains the collector before the process exits', async () => {
  const moduleUrl = new URL('../src/lib/server/weather-shutdown.js', import.meta.url).href;
  const script = `
    import { registerWeatherShutdown } from ${JSON.stringify(moduleUrl)};
    registerWeatherShutdown(() => new Promise((resolve) => {
      setTimeout(() => { console.log('drained'); resolve(); }, 100).unref();
    }));
    process.emit('SIGTERM');
    process.emit('sveltekit:shutdown');
  `;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script]);
  let output = '';
  let errors = '';
  child.stdout.on('data', (data) => { output += data; });
  child.stderr.on('data', (data) => { errors += data; });
  const code = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', resolve);
  });
  assert.equal(code, 0, errors);
  assert.equal(output.trim(), 'drained');
});
