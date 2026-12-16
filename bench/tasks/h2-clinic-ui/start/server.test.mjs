import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createServer } from './server.mjs';

test('the page is served and references only local assets', async (t) => {
  const server = createServer(join(import.meta.dirname, 'public')).listen(0);
  t.after(() => server.close());
  const html = await (await fetch('http://127.0.0.1:' + server.address().port)).text();
  assert.match(html, /<html/);
  assert.doesNotMatch(html, /(?:src|href)="https?:/);
});
