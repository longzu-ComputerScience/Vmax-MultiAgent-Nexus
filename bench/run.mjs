// One benchmark run: node bench/run.mjs TASK ARM REP. See README.md in this folder.
// Arms: claude, codex (direct), hub-claude, hub-codex (request passed on verbatim),
// hub (a coordinator proxy writes the brief), duo (scripted manual hand-off), old-claude (Hub 0.3).
import { spawn, execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync, rmSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { discover, killTree, gate, rates } from '../dist/adapters.js';
import { claudeUsage, checkRate } from '../dist/claude.js';

const here = import.meta.dirname;
const work = resolve(process.env.BENCH_WORK ?? join(homedir(), 'Documents', 'vmax04', 'bench'));
const models = { claude: 'claude-sonnet-5-5', codex: 'gpt-6.2-sol' };
const effort = 'medium';
const cap = Number(process.env.BENCH_CAP ?? 100);

// The user's own environment, without variables of the session that started the benchmark.
export const env = Object.fromEntries(
  Object.entries(process.env).filter(([k]) => !/^(?:CLAUDE|ANTHROPIC|OPENAI|CODEX|VSCODE|ELECTRON|VMAX|NODE_OPTIONS|BENCH|AWS|GOOGLE)/i.test(k)),
);
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();

export async function quota(runtime) {
  const dir = join(work, 'gate');
  mkdirSync(dir, { recursive: true });
  const { snapshot } = await gate({ role: 'research', runtime, model: models[runtime], effort }, dir, dir, cap, new AbortController().signal);
  return snapshot;
}
export function lines(bin, args, cwd, input, log, onEvent, minutes = 45) {
  return new Promise((done) => {
    const child = spawn(bin, args, { cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let rest = '', all = '', problem = '';
    const timer = setTimeout(() => { problem = 'timeout'; killTree(child); }, minutes * 60000);
    child.stderr.on('data', (c) => (all += c));
    child.stdout.setEncoding('utf8').on('data', (c) => {
      all += c;
      rest += c;
      const parts = rest.split('\n');
      rest = parts.pop();
      for (const line of parts) {
        if (!line.trim()) continue;
        let event;
        try { event = JSON.parse(line); } catch { continue; }
        try { onEvent(event); } catch (e) { problem = e.message; killTree(child); }
      }
    });
    child.stdin.end(input);
    child.once('close', (code) => {
      clearTimeout(timer);
      writeFileSync(log, all);
      done(problem || (code ? 'exit ' + code : ''));
    });
  });
}
const credits = (model, u) => {
  if (!u || !rates[model]) return null;
  const [i, c, o] = rates[model];
  return ((u.input_tokens - u.cached_input_tokens) * i + u.cached_input_tokens * c + u.output_tokens * o) / 1e6;
};
export async function claudeTurn(cwd, text, session, log, options = {}) {
  const out = { provider: 'claude', model: options.model ?? models.claude, role: options.role ?? 'direct', answer: '', tools: {} };
  const started = Date.now();
  const args = ['-p', '--output-format', 'stream-json', '--verbose', '--model', out.model, '--effort', effort, '--strict-mcp-config', '--permission-mode', options.readOnly ? 'plan' : 'acceptEdits',
    '--allowedTools', options.allow ?? 'Bash,WebSearch,WebFetch,Skill'];
  if (session) args.push('--resume', session);
  out.failure = await lines(discover('claude').path, args, cwd, text, log, (e) => {
    if (e.type === 'system' && e.subtype === 'init') {
      if (e.apiKeySource !== 'none') throw Error('not a subscription session');
      out.session = e.session_id;
    }
    if (e.type === 'rate_limit_event') checkRate(e.rate_limit_info);
    if (e.type === 'assistant') for (const b of e.message.content) if (b.type === 'tool_use') out.tools[b.name] = (out.tools[b.name] ?? 0) + 1;
    if (e.type === 'result') {
      out.answer = e.result ?? '';
      out.usage = claudeUsage(e.usage);
      out.modelUsage = e.modelUsage;
      out.requests = e.num_turns;
      if (e.is_error) throw Error('result ' + e.subtype);
    }
  });
  return { ...out, seconds: (Date.now() - started) / 1000 };
}
export async function codexTurn(cwd, text, session, log, options = {}) {
  const out = { provider: 'codex', model: options.model ?? models.codex, role: options.role ?? 'direct', answer: '', tools: {}, session };
  const started = Date.now();
  const args = ['exec', '--json', '--ignore-user-config', '-s', options.readOnly ? 'read-only' : 'workspace-write', '-m', out.model,
    ...['model_provider="openai"', 'forced_login_method="chatgpt"', 'service_tier="default"', 'approval_policy="never"', 'windows.sandbox="elevated"', 'model_reasoning_effort="' + (options.effort ?? effort) + '"', 'web_search="' + (options.web ? 'live' : 'cached') + '"'].flatMap((v) => ['-c', v]),
    ...['apps', 'plugins', 'remote_control', 'hooks'].flatMap((k) => ['--disable', k]), ...(options.images ?? []).flatMap((f) => ['-i', f]), '--skip-git-repo-check', '-C', cwd];
  if (session) args.push('resume', session);
  let before = options.before ?? null;
  out.failure = await lines(discover('codex').path, [...args, '-'], cwd, text, log, (e) => {
    if (e.type === 'thread.started') out.session = e.thread_id;
    if (e.type === 'item.completed') {
      out.tools[e.item.type] = (out.tools[e.item.type] ?? 0) + 1;
      if (e.item.type === 'agent_message') out.answer = e.item.text;
    }
    if (e.type === 'turn.completed') out.total = e.usage;
    if (e.type === 'turn.failed') throw Error('turn failed');
  });
  // Codex counters are cumulative for a thread.
  if (out.total) out.usage = Object.fromEntries(Object.entries(out.total).map(([k, v]) => [k, v - (before?.[k] ?? 0)]));
  out.credits = credits(out.model, out.usage);
  return { ...out, seconds: (Date.now() - started) / 1000 };
}
function hub(home, root, ...args) {
  const started = Date.now();
  let text;
  try {
    text = execFileSync(process.execPath, [join(root, 'bin', 'vmax.mjs'), ...args, '--home', home], { encoding: 'utf8', env, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 26 });
  } catch (e) {
    text = e.stdout;
  }
  const value = JSON.parse(text);
  if (value.ok === false) throw Error('hub ' + args.slice(0, 2).join(' ') + ': ' + value.error);
  hub.calls = (hub.calls ?? 0) + 1;
  hub.ms = (hub.ms ?? 0) + Date.now() - started;
  hub.chars = (hub.chars ?? 0) + text.length;
  return value;
}
async function settle(home, root, id, record, onReview) {
  let seen = '';
  for (;;) {
    await delay(2000);
    const v = hub.quiet(home, root, 'status', id);
    // Keep what the reviewer is about to read. Review is read-only, so the copy is the pre-review result.
    if (v.state === 'COMPLETION_REVIEW' && seen !== v.revision + '-' + v.round) onReview?.((seen = v.revision + '-' + v.round));
    if (['COMPLETED', 'BLOCKED', 'STAGNATED', 'EXHAUSTED', 'FAILED', 'CANCELLED'].includes(v.state)) return v;
    if (v.state === 'WAITING_QUOTA') record.waitedQuota = true;
    if (v.state === 'AWAITING_APPROVAL') {
      const ask = hub(home, root, 'approvals').pending[0];
      record.interventions.push({ kind: 'question', text: ask.reason });
      if (record.interventions.length > 3) return v;
      writeFileSync(join(home, 'answer.txt'), 'Tự chọn phương án hợp lý nhất theo yêu cầu ban đầu rồi làm tiếp.');
      hub(home, root, 'approve', ask.id, '--note-file', join(home, 'answer.txt'));
    }
  }
}
hub.quiet = (...a) => {
  const keep = [hub.calls, hub.ms, hub.chars];
  const v = hub(...a);
  [hub.calls, hub.ms, hub.chars] = keep;
  return v;
};
export function tree(dir) {
  const h = createHash('sha256');
  const walk = (d, rel) => {
    for (const e of readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (['node_modules', '__pycache__'].includes(e.name)) continue;
      if (e.isDirectory()) walk(join(d, e.name), rel + e.name + '/');
      else h.update(rel + e.name + '\0').update(readFileSync(join(d, e.name), 'utf8').replaceAll('\r\n', '\n'));
    }
  };
  walk(dir, '');
  return h.digest('hex').slice(0, 16);
}
export function grade(task, dir, turn, shots) {
  const t = JSON.parse(readFileSync(join(here, 'tasks', task, 'task.json'), 'utf8'));
  const file = join(here, 'tasks', task, 'hidden', t.grade[1]);
  const py = t.grade[0] === 'python';
  const args = py ? ['-B', file, '-v'] : ['--disable-warning=ExperimentalWarning', '--test', '--test-reporter=tap', file];
  let text;
  try {
    text = execFileSync(py ? 'python' : process.execPath, args, {
      cwd: work, encoding: 'utf8', windowsHide: true, timeout: 900000, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 26,
      env: { ...env, TARGET: dir, TURN: String(turn ?? ''), SHOTS: shots ?? '', TOOLS: join(work, '..', 'tools'), PYTHONUTF8: '1' },
    });
    if (py) text += '\nALLOK';
  } catch (e) {
    text = (e.stdout ?? '') + '\n' + (e.stderr ?? '');
  }
  const tests = {};
  if (py) {
    if (text.endsWith('ALLOK')) {
      const list = execFileSync('python', ['-B', '-c', 'import re,sys;print("\\n".join(re.findall(r"def (test_\\w+)",open(sys.argv[1],encoding="utf-8").read())))', file], { encoding: 'utf8' });
      for (const n of list.trim().split(/\r?\n/)) tests[n] = 'ok';
    } else for (const m of text.matchAll(/^(test_\w+) .*?\.\.\. (ok|FAIL|ERROR|skipped.*)$/gm)) tests[m[1]] = m[2] === 'ok' ? 'ok' : m[2].startsWith('skip') ? 'skip' : 'fail';
  } else for (const m of text.matchAll(/^(not ok|ok) \d+ - (.*?)(?: # .*)?$/gm)) tests[m[2]] = m[1] === 'ok' ? 'ok' : 'fail';
  const count = (s) => Object.values(tests).filter((v) => v === s).length;
  return { pass: count('ok'), fail: count('fail'), failed: Object.keys(tests).filter((k) => tests[k] === 'fail'), output: count('fail') || !count('ok') ? text.slice(-6000) : undefined };
}
async function main([task, arm, rep = '1']) {
  const t = JSON.parse(readFileSync(join(here, 'tasks', task, 'task.json'), 'utf8'));
  const name = [task, arm, rep].join('.');
  const root = join(work, name), repo = join(root, 'repo'), logs = join(root, 'logs');
  if (existsSync(join(root, 'result.json'))) throw Error(name + ' already has a valid result');
  rmSync(root, { recursive: true, force: true });
  mkdirSync(logs, { recursive: true });
  const maker = join(here, 'tasks', task, 'hidden', 'make.py');
  if (existsSync(maker) && !existsSync(join(here, 'tasks', task, 'hidden', 'labels.csv'))) {
    mkdirSync(join(here, 'tasks', task, 'start', 'data'), { recursive: true });
    execFileSync('python', [maker, join(here, 'tasks', task, 'start', 'data'), join(here, 'tasks', task, 'hidden')]);
  }
  cpSync(join(here, 'tasks', task, 'start'), repo, { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'add', '-A');
  git(repo, '-c', 'user.name=bench', '-c', 'user.email=bench@example.invalid', 'commit', '-q', '-m', 'start');
  const needs = arm === 'claude' || arm === 'old-claude' ? ['claude'] : arm === 'codex' || arm === 'hub-codex' ? ['codex'] : arm === 'hub-claude' || arm === 'hub-review' ? ['claude'] : ['claude', 'codex'];
  const before = {};
  for (const p of needs) {
    before[p] = await quota(p);
    if (before[p].state !== 'READY') throw Error(p + ' ' + before[p].state + ' ' + before[p].reason + ' ' + new Date(before[p].reset ?? 0).toLocaleTimeString());
  }
  const record = { name, task, arm, rep, models, effort, startTree: tree(join(here, 'tasks', task, 'start')), taskHash: createHash('sha256').update(readFileSync(join(here, 'tasks', task, 'task.json'))).digest('hex').slice(0, 16),
    commit: git(join(here, '..'), 'rev-parse', '--short', 'HEAD'), at: new Date().toISOString(), prompts: 0, interventions: [], turns: [], quotaBefore: before };
  const started = Date.now();
  const sessions = {};
  const total = {};
  const direct = async (provider, text, label, options = {}) => {
    const fn = provider === 'claude' ? claudeTurn : codexTurn;
    const r = await fn(repo, text, options.fresh ? undefined : sessions[provider], join(logs, label + '.jsonl'), { ...options, before: options.fresh ? null : total[provider] });
    if (!options.fresh) sessions[provider] = r.session;
    if (!options.fresh) total[provider] = r.total;
    return r;
  };
  const hubRoot = arm === 'old-claude' ? process.env.BENCH_OLD : resolve(here, '..');
  const home = join(root, 'home');
  let goal, coordinator;
  for (const [i, request] of t.turns.entries()) {
    const n = i + 1, from = Date.now();
    const runs = [];
    const copy = (to) => cpSync(repo, to, { recursive: true, filter: (p) => !/[\\/](?:\.git|node_modules|__pycache__)$/.test(p) });
    const beforeReview = (id) => {
      const dir = join(root, 'pre' + n + '-' + id);
      copy(dir);
      (record.reviews ??= []).push({ turn: n, id, dir: 'pre' + n + '-' + id });
    };
    record.prompts++;
    if (arm === 'claude' || arm === 'codex') runs.push(await direct(arm, request, 'turn' + n));
    else if (arm === 'duo') {
      // What a careful user does by hand: build with one agent, paste the result into the other, paste back.
      runs.push(await direct('claude', request, 'turn' + n + '-build'));
      beforeReview('duo');
      const review = await direct('codex', 'Yêu cầu ban đầu:\n' + request + '\n\nAgent khác vừa làm xong trong thư mục này (xem git diff và file mới). Review độc lập, chạy kiểm tra cần thiết, không sửa file. Chỉ nêu lỗi thật ảnh hưởng yêu cầu, mỗi lỗi kèm vị trí và cách tái hiện. Không có lỗi thì trả lời đúng một dòng: KHÔNG CÓ LỖI.', 'turn' + n + '-review', { readOnly: true, fresh: true, role: 'review' });
      runs.push(review);
      record.prompts++;
      if (!/KHÔNG CÓ LỖI/.test(review.answer)) {
        runs.push(await direct('claude', 'Review độc lập nêu các điểm sau, kiểm tra từng điểm và sửa nếu đúng:\n' + review.answer, 'turn' + n + '-fix', { role: 'fix' }));
        record.prompts++;
      }
    } else {
      mkdirSync(home, { recursive: true });
      let brief = { objective: request, runtime: arm === 'hub-codex' ? 'codex' : 'claude', acceptance: { commands: Object.keys(t.checks) } };
      if (arm === 'hub-review') brief.review = true;
      if (!goal) {
        const policy = { native: true, web: !!t.web, write: t.write, checks: Object.fromEntries(Object.entries(t.checks).map(([k, argv]) => [k, { argv, timeoutSeconds: 300 }])) };
        if (arm !== 'old-claude') policy.checkout = true;
        writeFileSync(join(home, 'policy-p.json'), JSON.stringify(policy));
        hub(home, hubRoot, 'project', 'add', 'bench', '--repo', repo, '--policy-file', join(home, 'policy-p.json'));
      }
      if (arm === 'hub') {
        const ask = coordinator
          ? 'Người dùng nhắn tiếp:\n' + request + '\n\nTrả về đúng một JSON {"note": "nội dung gửi cho goal amend"}, không gì khác.'
          : 'Bạn là ChatGPT điều phối VMax Hub. Hướng dẫn:\n' + readFileSync(join(hubRoot, 'README_FOR_CHATGPT.md'), 'utf8') + '\n\nKết quả lệnh guide:\n' + JSON.stringify(hub(home, hubRoot, 'guide')) + '\n\nProject "bench" đã đăng ký với policy:\n' + readFileSync(join(home, 'policy-p.json'), 'utf8') +
            '\n\nNgười dùng nhắn:\n' + request + '\n\nKhông chạy lệnh nào. Trả về đúng một JSON là nội dung file brief cho goal submit, không gì khác.';
        const dir = join(root, 'coordinator');
        mkdirSync(dir, { recursive: true });
        const c = await codexTurn(dir, ask, coordinator?.session, join(logs, 'turn' + n + '-coordinator.jsonl'), { readOnly: true, role: 'coordinator', before: coordinator?.total });
        coordinator = c;
        runs.push(c);
        const json = JSON.parse(c.answer.slice(c.answer.indexOf('{'), c.answer.lastIndexOf('}') + 1));
        if (goal) brief.objective = json.note;
        else brief = json;
        writeFileSync(join(logs, 'turn' + n + '-brief.json'), JSON.stringify(json, null, 2));
      }
      if (!goal) {
        writeFileSync(join(home, 'brief.json'), JSON.stringify(brief));
        goal = hub(home, hubRoot, 'goal', 'submit', '--project', 'bench', '--key', 'k1', '--brief-file', join(home, 'brief.json')).id;
      } else {
        writeFileSync(join(home, 'note.txt'), brief.objective);
        hub(home, hubRoot, 'goal', 'amend', goal, '--note-file', join(home, 'note.txt'));
      }
      const end = await settle(home, hubRoot, goal, record, arm === 'old-claude' ? undefined : beforeReview);
      const full = hub.quiet(home, hubRoot, 'goal', 'report', goal, ...(arm === 'old-claude' ? [] : ['--full']));
      const seen = new Set(record.turns.flatMap((v) => v.runs.map((r) => r.id)));
      for (const r of full.runs.filter((v) => !seen.has(v.id)))
        runs.push({ id: r.id, provider: r.provider, model: r.model, effort: r.effort, role: r.role, mode: r.mode, state: r.state, usage: r.usage, tools: r.items, seconds: (r.ended - r.started) / 1000, credits: credits(r.model, r.usage) });
      const final = hub(home, hubRoot, 'goal', 'report', goal);
      record.hub = { state: end.state, reason: end.reason, rounds: end.round, place: end.place, answer: final.answer, review: final.review };
      if (end.state === 'COMPLETED' && arm !== 'old-claude') hub(home, hubRoot, 'goal', 'accept', goal);
      else if (final.tree && existsSync(final.tree) && final.tree !== repo) {
        // Grade what the Goal left behind, accepted or not.
        for (const f of readdirSync(final.tree)) if (f !== '.git') cpSync(join(final.tree, f), join(repo, f), { recursive: true, force: true });
      }
      if (arm === 'hub') {
        const c = await codexTurn(join(root, 'coordinator'), 'Kết quả goal report:\n' + JSON.stringify(final) + '\n\nViết câu trả lời cho người dùng, ngắn gọn.', coordinator.session, join(logs, 'turn' + n + '-reply.jsonl'), { readOnly: true, role: 'coordinator', before: coordinator.total });
        coordinator = c;
        runs.push(c);
      }
    }
    const seconds = (Date.now() - from) / 1000;
    copy(join(root, 'out' + n));
    record.turns.push({ turn: n, seconds, runs: runs.map(({ answer, ...r }) => ({ ...r, answer: answer?.slice(0, 4000) })) });
    if (runs.some((r) => r.failure)) { record.failure = runs.find((r) => r.failure).failure; break; }
    if (record.hub && record.hub.state !== 'COMPLETED') { record.failure = record.hub.state; break; }
  }
  record.seconds = (Date.now() - started) / 1000;
  if (goal) {
    record.hubCalls = { calls: hub.calls, ms: hub.ms, chars: hub.chars };
    hub(home, hubRoot, 'stop');
  }
  record.quotaAfter = {};
  for (const p of needs) record.quotaAfter[p] = await quota(p);
  for (const r of record.reviews ?? []) r.grade = grade(task, join(root, r.dir), r.turn, join(root, 'shots-' + r.dir));
  for (const turn of record.turns) turn.grade = grade(task, join(root, 'out' + turn.turn), turn.turn, join(root, 'shots'));
  const raw = readdirSync(logs).map((f) => readFileSync(join(logs, f), 'utf8')).join('\n');
  record.leak = /bench[\\/]+tasks|[\\/]hidden[\\/]|Vmax Agent Hub[\\/]+bench/i.test(raw);
  writeFileSync(join(root, 'result.json'), JSON.stringify(record, null, 2));
  const last = record.turns.at(-1);
  console.log(JSON.stringify({ name, failure: record.failure, seconds: Math.round(record.seconds), grade: record.turns.map((v) => v.grade.pass + '/' + (v.grade.pass + v.grade.fail)), failed: last.grade.failed, beforeReview: record.reviews?.map((r) => r.dir + ' ' + r.grade.pass + '/' + (r.grade.pass + r.grade.fail) + ' ' + r.grade.failed.join('; ')), leak: record.leak, runs: record.turns.flatMap((v) => v.runs.map((r) => [r.role, r.provider, r.usage?.input_tokens, r.usage?.cached_input_tokens, r.usage?.output_tokens, Math.round(r.seconds)].join(' '))),
    quota: needs.map((p) => p + ' ' + before[p].fiveHour + '>' + record.quotaAfter[p].fiveHour + ' wk ' + before[p].weekly + '>' + record.quotaAfter[p].weekly) }));
}
if (process.argv[1] && resolve(process.argv[1]) === join(here, 'run.mjs')) await main(process.argv.slice(2));
