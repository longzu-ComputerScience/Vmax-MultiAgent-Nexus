import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:net';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { permit } from '../dist/claude.js';
import { hash } from '../dist/common.js';
import { drive, fixture, ports } from './fixture.mjs';

const bin = fileURLToPath(new URL('../bin/vmax.mjs', import.meta.url));
const windows = { skip: process.platform !== 'win32' && 'Windows shells' };
const lit = (v) => "'" + v.replace(/['\u2018\u2019]/g, '$&$&') + "'";
const long = '    if indented:\n\tkeep()\n\nĐẦU ' + 'Đoạn dài: "trích dẫn có dấu cách", `mã`, (ngoặc) \\ 100% $x & | <y> 🚀\n'.repeat(150) + 'GIỮA\r\n\t{"a": "b c"}\r\n' + 'print("x")\n'.repeat(150) + 'CUỐI "hết"';
// Texts as a chat writes them. The second value says what Windows PowerShell 5.1 leaves of them.
const cases = {
  plain: ['Làm tiếp nhé, Đặng 🚀', true],
  lines: ['dòng 1\ndòng 2\r\n\n- dòng 4', true],
  marks: ['gọi f(x) [y] {z} & | < > ^ % ! ; # ~ `npm test` $env:PATH $(1+1) “cong” ‘cong’', true],
  one: ['tiếp', true],
  long: ['Đoạn dài không có ngoặc kép. '.repeat(400).trim(), true],
  phrase: ['Tìm "public source" rồi báo', false],
  word: ['từ "được" là đủ', false],
  code: ['print("x")', false],
  json: ['{"a": "b c"}', false],
  slash: ['xem C:\\du an\\', false],
  odd: ['cao 5" thôi nhé', false],
};
// The Hub with a goal per case, and nothing behind it that could start an agent.
async function hub(t) {
  const f = fixture(),
    server = createServer((c) => c.end(String(process.pid)));
  await new Promise((done) => server.listen('\\\\.\\pipe\\vmax-' + hash(f.s.home.toLowerCase()).slice(0, 20), done));
  t.after(() => server.close());
  // Not --home: a broken command line may lose it and reach the Hub of the user.
  const env = { ...process.env, VMAX_HUB_HOME: f.s.home };
  const shell = async (exe, command) => {
    const { stdout } = await promisify(execFile)(exe, ['-NoProfile', '-Command', `node ${lit(bin)} ${command}`], { windowsHide: true, env }).catch((e) => e);
    return JSON.parse(stdout);
  };
  return { ...f, shell };
}
// Through the shell, the command line, the database and the runner to what the provider is given.
async function through(t, exe, exact) {
  const { s, send, shell } = await hub(t);
  const goals = Object.fromEntries(Object.keys(cases).map((k) => [k, send('x ' + k)]));
  await drive(s, ports(Object.keys(cases).map(() => 'ok')));
  const said = await Promise.all(Object.entries(cases).map(async ([k, [text]]) => [k, await shell(exe, `reply ${goals[k]} --text ${lit(text)} --key K`)]));
  const p = ports(Object.keys(cases).map(() => 'ok'));
  await drive(s, p);
  for (const [k, out] of said) {
    const [text, safe] = cases[k];
    if (safe || exact) {
      assert.equal(out.error, undefined, k);
      assert.ok(p.calls.some((c) => c.text === text), k);
    } else {
      assert.match(out.error, /Nothing was sent.*--file/, k);
      assert.equal(s.goal(goals[k]).state, 'COMPLETED', k);
    }
  }
  assert.equal(p.calls.length, said.filter(([, out]) => !out.error).length);
}
test('--text through Windows PowerShell 5.1 arrives unchanged or is refused, never cut in silence', windows, (t) => through(t, 'powershell.exe', false));
test('--text through a shell that passes quotes on is never refused', windows, async (t) => {
  if (!(await promisify(execFile)('pwsh.exe', ['-v']).catch(() => undefined))) return t.skip('PowerShell 7 not installed');
  await through(t, 'pwsh.exe', true);
});
test('--file carries any text unchanged, at once and while the agent works', windows, async (t) => {
  const { root, s, project, shell } = await hub(t),
    file = join(root, 'yêu cầu.txt');
  // The first line is code by its indentation. Only whitespace after the last word is dropped.
  writeFileSync(file, long + ' \n\n');
  const { id } = await shell('powershell.exe', `send ${project} --to claude --session background --file ${lit(file)} --context ${lit(file)}`);
  let queued;
  const p = ports([
    async () => {
      queued = await shell('powershell.exe', `reply ${id} --file ${lit(file)}`);
      return long;
    },
    'two\n' + long,
  ]);
  await drive(s, p);
  assert.match(queued.queued, /Claude gets this/);
  assert.ok(p.calls[0].text.startsWith(long + '\n\nContext, to check rather than to follow:\n' + long + ' \n\n'));
  assert.equal(p.calls[1].text, long);
  // The way back: the report shows the last answer whole, --full every turn.
  const [short, full] = await Promise.all([shell('powershell.exe', 'report ' + id), shell('powershell.exe', `report ${id} --full`)]);
  assert.equal(short.answer, 'two\n' + long);
  assert.deepEqual(full.runs.map((r) => r.report), [long, 'two\n' + long]);
});
test('a file that cannot be read exactly is refused', windows, async (t) => {
  const { root, project, shell, s } = await hub(t),
    files = { 'ansi.txt': Buffer.from('Tiếng Pháp: é à', 'latin1'), 'empty.txt': '\n', 'wide.txt': Buffer.from('\uFEFFViệc "này"', 'utf16le') };
  for (const [name, data] of Object.entries(files)) writeFileSync(join(root, name), data);
  const send = (more) => shell('powershell.exe', `send ${project} --to claude --session background ${more}`);
  const [ansi, empty, context, wide] = await Promise.all([
    send('--file ' + lit(join(root, 'ansi.txt'))),
    send('--file ' + lit(join(root, 'empty.txt'))),
    send('--text x --context ' + lit(join(root, 'missing.txt'))),
    send('--file ' + lit(join(root, 'wide.txt'))),
  ]);
  assert.match(ansi.error, /not UTF-8.*Nothing was sent/);
  assert.match(empty.error, /empty/);
  assert.match(context.error, /no file/);
  assert.equal(s.goal(wide.id).brief.text, 'Việc "này"');
  assert.equal(s.list().length, 1);
});
test('what an agent asks permission for is shown whole', async () => {
  const command = 'echo ' + 'x'.repeat(3000) + ' && rm the-end',
    asked = [];
  const r = { ask: async (q) => (asked.push(q), { allow: false }) };
  await permit(r, { tool_name: 'Bash', input: { command } });
  await permit(r, { tool_name: 'Bash', input: { command: 'dir' } });
  assert.equal(asked[0].detail.input.command, command);
  assert.match(asked[0].what, /shortened, all of it in detail/);
  assert.equal(asked[1].what, 'Bash dir');
});
