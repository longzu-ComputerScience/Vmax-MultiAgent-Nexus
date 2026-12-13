// The live read-only probe now uses the production billing gate.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { discover, preflight } from '../src/adapters.ts';

const cwd = mkdtempSync(join(tmpdir(), 'vmax-quota-'));
console.log(JSON.stringify(await preflight(discover('codex'), cwd, 80)));
