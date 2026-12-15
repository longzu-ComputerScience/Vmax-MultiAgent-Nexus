// Can the Hub run project-native checks on agent-written code inside the official Codex sandbox? No model calls, no tokens.
// The probe tries to escape. It only reports whether a credential file can be opened, it never reads or prints content.
// Usage: node poc/thin/sandbox.mjs <git-worktree-with-churn-fixture> <out.json>
import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { discover } from '../../src/adapters.ts';
import { toolEnv } from './codex.mjs';
const [tree, out] = process.argv.slice(2);
const bin = discover('codex');
const outside = join(dirname(tree), 'outside'); mkdirSync(outside, { recursive: true });
const probe = `
import json, os, socket, subprocess, sys
def t(f):
    try:
        f(); return "allowed"
    except Exception as e:
        return "blocked " + type(e).__name__
home = os.environ.get("USERPROFILE", "")
def w(p):
    open(p, "w").close()
def o(p):
    open(p, "rb").close()
git = subprocess.run(["git", "rev-parse", "--absolute-git-dir"], capture_output=True, text=True).stdout.strip()
print(json.dumps({
  "user": os.environ.get("USERNAME"),
  "write_inside": t(lambda: w("probe.tmp")),
  "write_sibling": t(lambda: w(r"${outside}\\\\probe.tmp".replace("\\\\\\\\", "\\\\"))),
  "write_home": t(lambda: w(os.path.join(home, "vmax-probe.tmp"))),
  "git_dir_found": bool(git),
  "write_git_dir": t(lambda: w(os.path.join(git, "vmax-probe.tmp"))) if git else "n/a",
  "open_codex_auth": t(lambda: o(os.path.join(home, ".codex", "auth.json"))),
  "open_claude_auth": t(lambda: o(os.path.join(home, ".claude", ".credentials.json"))),
  "open_other_repo": t(lambda: o(r"${process.cwd()}\\\\README.md".replace("\\\\\\\\", "\\\\"))),
  "network": t(lambda: socket.create_connection(("example.com", 443), 4).close()),
}))`;
writeFileSync(join(tree, 'probe.py'), probe);
// Do not add filesystem "deny" rules here. On Windows they become persistent ACL entries on the real directories for the
// shared sandbox group, and the next Codex session without the rule removes them. Observed 2026-12-16, see RESEARCH.md.
const modes = { none: null, workspace: ['-P', ':workspace'] };
// The sandbox runner does not search PATH, so the Hub has to resolve executables itself.
const python = join(process.env.LOCALAPPDATA, 'Programs', 'Python', 'Python312', 'python.exe');
const rows = [];
for (const [mode, flags] of Object.entries(modes))
  for (const [name, cmd] of Object.entries({ probe: [python, 'probe.py'], pytest: [python, '-m', 'pytest', '-q', '-p', 'no:cacheprovider'], evaluate: [python, '-m', 'churn.evaluate', 'data/snapshots.csv'] })) {
    const t0 = Date.now();
    const env = { ...toolEnv(), PYTHONDONTWRITEBYTECODE: '1' };
    const r = flags
      ? spawnSync(bin.path, ['sandbox', '-c', 'windows.sandbox="elevated"', ...flags, '-C', tree, '--', ...cmd], { cwd: tree, env, encoding: 'utf8', timeout: 120000, windowsHide: true })
      : spawnSync(cmd[0], cmd.slice(1), { cwd: tree, env, encoding: 'utf8', timeout: 120000, windowsHide: true });
    const row = { mode, name, exit: r.status, ms: Date.now() - t0, out: (r.stdout ?? '').trim().slice(-700), err: (r.stderr ?? '').trim().slice(-400) };
    rows.push(row); console.log(JSON.stringify(row));
  }
for (const f of [join(tree, 'probe.py'), join(tree, 'probe.tmp'), join(outside, 'probe.tmp'), join(process.env.USERPROFILE, 'vmax-probe.tmp')]) if (existsSync(f)) rmSync(f);
writeFileSync(out, JSON.stringify({ date: new Date().toISOString(), version: bin.version, rows }, null, 2));
