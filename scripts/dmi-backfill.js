import { collectDmiBackfill } from '../src/lib/server/dmi-backfill.js';

const result = await collectDmiBackfill();
console.log('DMI backfill result:', JSON.stringify(result));
if (result.failures.length) process.exitCode = 1;
