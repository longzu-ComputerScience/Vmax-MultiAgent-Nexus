// Hub side of vmax-bridge: hands a task to a Claude Code session that is open in VS Code. Zero inference.
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

// Names only, never values. Any hit means a panel process may bill an API key, so the Hub must not vouch for it.
const PAID = /^(ANTHROPIC_(API_KEY|AUTH_TOKEN|BASE_URL)|CLAUDE_CODE_(USE_BEDROCK|USE_VERTEX|USE_FOUNDRY|OAUTH_TOKEN))$/i;
export function billingNames(vscodeSettings = join(process.env.APPDATA, 'Code/User/settings.json')) {
  const names = execFileSync('powershell.exe', ['-NoProfile', '-Command', "(Get-Item HKCU:\\Environment).Property; (Get-Item 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment').Property"], { encoding: 'utf8', windowsHide: true }).split(/\r?\n/);
  for (const f of [vscodeSettings, join(homedir(), '.claude/settings.json')]) {
    const raw = existsSync(f) ? readFileSync(f, 'utf8') : '';
    names.push(...[...raw.matchAll(/"((?:ANTHROPIC|CLAUDE_CODE)_[A-Z_]+)"/g)].map((m) => m[1]), ...(raw.includes('"apiKeyHelper"') ? ['ANTHROPIC_API_KEY'] : []));
  }
  return [...new Set(names.filter((n) => PAID.test(n)))];
}

const DIRS = ['inbox', 'new', 'claimed', 'out', 'live', 'cancel'];
export function bridge(dir) {
  for (const d of DIRS) mkdirSync(join(dir, d), { recursive: true });
  const receipt = (id) => (existsSync(join(dir, 'out', id + '.json')) ? JSON.parse(readFileSync(join(dir, 'out', id + '.json'), 'utf8')) : null);
  return {
    receipt,
    // session null = a fresh session in `cwd` that starts after this call. Same id twice is a no-op.
    send(id, text, { session = null, cwd, ttl = 60_000, modes = ['default', 'acceptEdits', 'plan'], title = null, envChecked = false }) {
      if (!/^[\w-]{1,64}$/.test(id)) throw Error('bad task id');
      if (receipt(id) || existsSync(join(dir, 'claimed', id + '.json'))) return { duplicate: true, receipt: receipt(id) };
      const target = session ? join(dir, 'inbox', session) : join(dir, 'new');
      mkdirSync(target, { recursive: true });
      const now = Date.now(), tmp = join(dir, id + '.tmp');
      writeFileSync(tmp, JSON.stringify({ id, text, cwd: resolve(cwd), created: now, expires: now + ttl, modes, title, envChecked }));
      renameSync(tmp, join(target, id + '.json'));
      return { at: now };
    },
    // 'removed' before any session claimed it. Otherwise the session is asked to stop that turn: watch the receipt.
    cancel(id, session = null) {
      try { rmSync(join(session ? join(dir, 'inbox', session) : join(dir, 'new'), id + '.json')); return 'removed'; }
      catch { writeFileSync(join(dir, 'cancel', id + '.json'), '{}'); return 'requested'; }
    },
    live: () => readdirSync(join(dir, 'live')).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(join(dir, 'live', f), 'utf8'))),
  };
}
if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  const [, , dir, cmd, id, cwd, session, text] = process.argv, b = bridge(dir);
  if (cmd === 'send') console.log(JSON.stringify(b.send(id, text, { cwd, session: session === 'new' ? null : session, envChecked: billingNames().length === 0 })));
  if (cmd === 'cancel') console.log(b.cancel(id, cwd === 'new' ? null : cwd));
  if (cmd === 'receipt') console.log(JSON.stringify(b.receipt(id)));
  if (cmd === 'live') console.log(JSON.stringify(b.live(), null, 1));
}
