// Archive fence. Historical probes were designed before subscription preflight.
// Keep the original experiment code readable without a second inference path.
import { pathToFileURL } from 'node:url';
import { discover as locate } from '../../src/adapters.ts';

export function discover(agent) {
  const { path, version } = locate(agent);
  return { path, v: { raw: version }, source: 'native' };
}

export function subscriptionEnv() {
  throw new Error('Archived PoC. Use node bin/vmax.mjs guide for guarded execution.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  for (const agent of ['codex', 'claude']) console.log(JSON.stringify({ agent, ...discover(agent) }));
}
