// Claude Code Mods API. This module runs in the native session, without Node APIs.
let dir = '',
  session = '',
  cwd = '',
  current = null,
  polling = false,
  status = 'idle',
  stopped = 0,
  mode = null;
const uid = (s) =>
  typeof s === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(s);
const norm = (x) => x.replace(/\\/g, '/').replace(/\/$/, '').toLowerCase();
async function safe($, path, kind) {
  const stat = await $.fs.stat(path, { resolve: true });
  return (
    stat?.kind === kind &&
    !stat.isLink &&
    stat.realPath &&
    norm(stat.realPath) === norm(path) &&
    (kind === 'dir' || stat.size < 200000)
  );
}
async function write($, path, data) {
  if (!(await safe($, dir, 'dir')) || !(await safe($, path.slice(0, path.lastIndexOf('/')), 'dir')))
    throw Error('invalid mailbox');
  const tmp = path + '.tmp';
  if ((await $.fs.exists(tmp)) && !(await safe($, tmp, 'file'))) throw Error('unsafe temp file');
  await $.fs.write(tmp, JSON.stringify(data));
  await $.fs.rename(tmp, path);
}
async function receipt($, task, state, extra = {}) {
  task.state = state;
  await write($, dir + '/out/' + task.key + '.json', {
    key: task.key,
    nonce: task.nonce,
    session,
    cwd,
    state,
    mode,
    at: await $.clock.now(),
    turn: task.turn,
    steps: task.steps,
    ...extra,
  });
  if (!['claimed', 'started'].includes(state)) {
    current = null;
    $.ui.status('');
  }
}
async function live($) {
  const u = await $.session.usage();
  await write($, dir + '/live/' + session + '.json', {
    session,
    cwd,
    model: await $.session.model(),
    mode,
    status,
    started: u.startedAt,
    turns: await $.session.turns(),
    at: await $.clock.now(),
    version: 4,
  });
}
async function allowed($, task) {
  const now = await $.clock.now();
  return (
    task.created <= now &&
    now < task.expires &&
    task.expires - task.created <= 60000 &&
    task.session === (await $.session.id()) &&
    norm(await $.session.root()) === norm(cwd) &&
    (await $.session.model()) === task.model &&
    !(await $.fs.exists(dir + '/cancel/' + task.key + '.json'))
  );
}
// This is the built-in local slash command, not a user message or an inference.
// Match the plan and both windows against the Hub's just-completed CLI preflight.
const near = (now, before) => now >= before - 1 && now <= before + 3;
export function planMatches(text, task) {
  if (
    typeof text !== 'string' ||
    !/you are currently using your subscription to power (?:your )?claude code usage/i.test(text) ||
    /usage credits|extra usage|\boverage\b|API key|pay.as.you.go/i.test(text)
  )
    return false;
  const session = /Current session:\s*(\d+(?:\.\d+)?)% used/i.exec(text);
  const week = /Current week \(all models\):\s*(\d+(?:\.\d+)?)% used/i.exec(text);
  return (
    !!session &&
    !!week &&
    // Other sessions spend quota between the two reads, so allow a small drift upwards.
    near(Number(session[1]), task.fiveHour) &&
    near(Number(week[1]), task.weekly) &&
    task.cap > 0 &&
    task.cap <= 80 &&
    Number(session[1]) < task.cap &&
    Number(week[1]) < task.cap
  );
}
async function poll($) {
  if (polling) return;
  polling = true;
  try {
    await live($);
    if (current?.state === 'started' && (await $.fs.exists(dir + '/cancel/' + current.key + '.json'))) {
      stopped = await $.clock.now();
      await $.turn.abort({ turnId: current.turn });
      return;
    }
    if (
      current ||
      status !== 'idle' ||
      !(await safe($, dir + '/inbox', 'dir')) ||
      !(await safe($, dir + '/claimed', 'dir'))
    )
      return;
    for (const item of await $.fs.list(dir + '/inbox')) {
      const key = item.name.slice(0, -5);
      if (!uid(key) || item.name !== key + '.json') continue;
      const path = dir + '/inbox/' + item.name,
        claimed = dir + '/claimed/' + item.name;
      if (
        !(await safe($, path, 'file')) ||
        (await $.fs.exists(claimed)) ||
        (await $.fs.exists(dir + '/out/' + item.name))
      )
        continue;
      const raw = await $.fs.read(path),
        task = JSON.parse(raw);
      if (
        task.key !== key ||
        !uid(task.nonce) ||
        task.session !== session ||
        typeof task.cwd !== 'string' ||
        norm(task.cwd) !== norm(cwd) ||
        task.provider !== 'claude' ||
        !/^claude-(?:sonnet|opus|haiku)-5-5$/.test(task.model) ||
        typeof task.text !== 'string' ||
        !task.text.startsWith('[VMax ' + key + ']') ||
        !Number.isSafeInteger(task.created) ||
        !Number.isSafeInteger(task.expires) ||
        !(await allowed($, task))
      )
        continue;
      if (
        ![null, 'low', 'medium', 'high', 'xhigh'].includes(task.effort) ||
        typeof task.readOnly !== 'boolean' ||
        typeof task.web !== 'boolean' ||
        !Array.isArray(task.write) ||
        !Array.isArray(task.protected)
      )
        continue;
      try {
        await $.fs.rename(path, claimed);
      } catch {
        continue;
      }
      if (!(await safe($, claimed, 'file')) || raw !== (await $.fs.read(claimed))) return;
      current = task;
      task.approved = false;
      task.steps = 0;
      task.proof = false;
      await receipt($, task, 'claimed');
      $.ui.status('VMax ' + key.slice(0, 8));
      let proof = false;
      try {
        proof = planMatches((await $.command.run({ command: 'usage' })).text, task);
      } catch {}
      if (!proof || !(await allowed($, task))) {
        await receipt($, task, 'refused', {
          reason: 'panel subscription or quota unverified, stopped or expired',
        });
        return;
      }
      task.proof = true;
      try {
        const r = await $.prompt.submit({ text: task.text });
        if (r?.drop && current === task)
          await receipt($, task, 'held', { reason: 'session stopped or prompt removed' });
      } catch {
        if (current === task) await receipt($, task, 'held', { reason: 'native prompt unavailable' });
      }
      return;
    }
  } finally {
    polling = false;
  }
}
// Same meaning as the Hub policy: exact path, directory/** or a pattern with *.
export function covers(pattern, rel) {
  const pat = norm(pattern);
  if (pat === '**' || rel === pat || (pat.endsWith('/**') && rel.startsWith(pat.slice(0, -2)))) return true;
  if (!pat.includes('*')) return false;
  const source = pat
    .split(/(\*\*\/|\*\*|\*)/)
    .map((v) =>
      v === '**/' ? '(?:.*/)?' : v === '**' ? '.*' : v === '*' ? '[^/]*' : v.replace(/[.+?^${}()|[\]\\]/g, '\\$&'),
    )
    .join('');
  return new RegExp('^' + source + '$').test(rel);
}
async function localToolPath($, file, task, writing) {
  const root = norm(cwd),
    path = norm(file);
  if (path.startsWith('/') || path.split('/').some((p) => p === '..' || p.endsWith(' '))) return false;
  const resolved = /^[a-z]:/.test(path) ? path : root + '/' + path.replace(/^\.\//, '');
  if (resolved === root) return !writing;
  // Skills the user installed are instructions for the agent, readable as in a direct session.
  const home = /^[a-z]:\/users\/[^/]+\//.exec(norm(dir))?.[0];
  if (!writing && home && /^\.(?:agents|claude)\/skills\//.test(resolved.startsWith(home) ? resolved.slice(home.length) : ''))
    return true;
  if (!resolved.startsWith(root + '/')) return false;
  const rel = resolved.slice(root.length + 1);
  const parts = rel.split('/');
  let here = root;
  for (const p of parts) {
    if (p === '.') continue;
    if (
      !p ||
      p.includes(':') ||
      p.endsWith('.') ||
      /^(?:\.git|\.env(?!\.(?:example|sample|template)$).*|\.ssh|\.aws|credentials|credentials\.json|auth\.json)$/.test(p)
    )
      return false;
    here += '/' + p;
    if (await $.fs.exists(here)) {
      const st = await $.fs.stat(here, { resolve: true });
      if (!st || st.isLink || !st.realPath || norm(st.realPath) !== here) return false;
    }
  }
  const matches = (v) => v.some((f) => covers(f, rel));
  return !writing || (task.write.every(matches) && !matches(task.protected));
}
export function register(on) {
  on('session.start', async ($, e, next) => {
    const base = await $.env.get('VMAX_BRIDGE_DIR');
    if (base) {
      dir = base.replace(/\\/g, '/');
      session = await $.session.id();
      cwd = await $.session.root();
      if (
        uid(session) &&
        /^[a-z]:\/.+\/bridge$/i.test(dir) &&
        !dir.split('/').includes('..') &&
        !norm(dir).startsWith(norm(cwd) + '/') &&
        (await safe($, dir, 'dir'))
      ) {
        await live($);
        $.clock.every(1800, () => poll($));
      }
    }
    return next(e);
  });
  on('session.state', ($, e, next) => {
    status = e.status;
    return next(e);
  });
  on('classic.UserPromptSubmit', async ($, e, next) => {
    mode = e.permission_mode ?? null;
    const task = current;
    if (
      /\[VMax [0-9a-f-]{36}\]/i.test(e.prompt ?? '') &&
      (task?.state !== 'claimed' || !e.prompt.includes(task.text))
    )
      return { block: 'Missing or stale VMax delivery' };
    if (task?.state === 'claimed' && e.prompt?.includes(task.text)) {
      if (!task.proof || !['default', 'acceptEdits', 'plan'].includes(mode) || !(await allowed($, task))) {
        await receipt($, task, 'refused', { reason: 'incompatible mode, model or stale delivery' });
        return { block: 'VMax could not verify this delivery' };
      }
      task.approved = true;
    }
    return next(e);
  }).catch(($, e, next) =>
    current?.state === 'claimed' ? { block: 'VMax permission check failed' } : next(e),
  );
  on('turn.start', async ($, e, next) => {
    const task = current;
    // Ending the shells of a stopped task makes Claude start a turn to comment on it. The user
    // asked for silence, so only that automatic turn is ended, never a prompt they typed.
    if (
      stopped &&
      e.agentId === undefined &&
      (await $.clock.now()) - stopped < 30000 &&
      /^\s*<task-notification>/.test(e.text ?? '')
    ) {
      await $.turn.abort({ turnId: e.turnId });
      return next(e);
    }
    if (task?.state === 'claimed' && e.agentId === undefined && e.text.includes(task.text)) {
      if (!task.approved || !(await allowed($, task))) {
        await $.turn.abort({ turnId: e.turnId });
        await receipt($, task, 'refused', { reason: 'missing permission check' });
        return next(e);
      }
      task.turn = e.turnId;
      await receipt($, task, 'started', { model: await $.session.model() });
    }
    return next(e);
  });
  on('turn.step', async function* ($, e, next) {
    if (current?.state === 'started' && current.turn === e.turnId) {
      const task = current;
      task.steps++;
      await receipt($, task, 'started', { model: task.model });
      return yield* next({ ...e, ...(task.effort ? { effort: task.effort } : {}), model: task.model });
    }
    return yield* next(e);
  });
  on('classic.PreToolUse', async ($, e, next) => {
    if (current?.state === 'started') {
      const tool = e.tool_name,
        input = e.tool_input ?? {};
      const target = input.file_path ?? input.notebook_path ?? input.path;
      if (
        typeof target === 'string' &&
        !(await localToolPath($, target, current, /^(Write|Edit|MultiEdit|NotebookEdit)$/.test(tool)))
      )
        return { block: 'Use a permitted path in ' + cwd };
    }
    if (
      current?.state === 'started' &&
      (!['default', 'acceptEdits', 'plan'].includes(e.permission_mode) ||
        (!current.web && /^(WebFetch|WebSearch|mcp__)/.test(e.tool_name)) ||
        (current.readOnly && !['Read', 'Glob', 'Grep', 'WebFetch', 'WebSearch'].includes(e.tool_name)))
    )
      return { block: 'Outside VMax task permissions' };
    return next(e);
  }).catch(($, e, next) =>
    current?.state === 'started' ? { block: 'VMax could not check tool scope' } : next(e),
  );
  on('turn.complete', async ($, e, next) => {
    if (current && e.agentId === undefined && e.turnId === current.turn) {
      const u = e.usage;
      await receipt($, current, 'done', {
        reason: e.reason,
        usage: u,
        answer: e.answer ?? '',
        model: await $.session.model(),
      });
    }
    return next(e);
  });
}
