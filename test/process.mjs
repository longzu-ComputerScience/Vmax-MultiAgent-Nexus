import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { Store } from '../dist/store.js';
import { serve } from '../dist/daemon.js';
import { run } from '../dist/runner.js';
import { fake, claim, check } from './fixture.mjs';

const s = new Store();
const [id, owner] = process.argv.slice(2);
if (!id) serve(s, fileURLToPath(import.meta.url));
else
  await run(
    s,
    id,
    owner,
    fake(async (_role, _prompt, signal) => {
      await delay(3500, undefined, { signal });
      return claim();
    }),
    check,
  );
