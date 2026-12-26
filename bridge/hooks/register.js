// Claude Code Mods API. This module runs in the native session, without Node APIs. It receives a
// message for the session, reports the answer and stops the turn on request. It never looks at what
// the agent does: tools, files, web, permissions, model and effort are the session's own.
const version = 9;
let dir = '',
  session = '',
  cwd = '',
  current = null,
  polling = false,
  status = 'idle',
  mode = null,
  // The main turn that runs now, whoever started it.
  running = null,
  // Set when the user pressed Stop. Claude Code then takes nothing from a plugin until the user sends something.
  stopped = false,
  served = 0,
  last = Promise.resolve();
const uid = (s) => typeof s === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(s);
const norm = (x) => x.replace(/\\/g, '/').replace(/\/$/, '').toLowerCase();
async function safe($, path, kind) {
  const stat = await $.fs.stat(path, { resolve: true });
  return stat?.kind === kind && !stat.isLink && stat.realPath && norm(stat.realPath) === norm(path) && (kind === 'dir' || stat.size < 2000000);
}
// One after the other: two hooks that write the same file at once would take the temp file from each other.
const write = ($, path, data) => (last = last.catch(() => {}).then(() => put($, path, data)));
async function put($, path, data) {
  if (!(await safe($, path.slice(0, path.lastIndexOf('/')), 'dir'))) throw Error('invalid mailbox');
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
    state,
    at: await $.clock.now(),
    steps: task.steps,
    ...extra,
  });
  if (!['claimed', 'started'].includes(state)) {
    current = null;
    $.ui.status('');
  }
}
async function live($) {
  await write($, dir + '/live/' + session + '.json', {
    session,
    cwd,
    model: await $.session.model(),
    mode,
    // A background agent keeps the session busy, but messages are taken as soon as no main turn runs.
    status: status === 'busy' && !running ? 'idle' : status,
    native: status,
    stopped,
    started: (await $.session.usage()).startedAt,
    turns: await $.session.turns(),
    at: await $.clock.now(),
    version,
  });
}
async function wanted($, task) {
  const now = await $.clock.now();
  return task.session === (await $.session.id()) && now < task.expires && !(await $.fs.exists(dir + '/cancel/' + task.key + '.json'));
}
// A message that cannot wait: Nexus asks for this session to be free. Over once such a message has started.
async function urgent($) {
  const path = dir + '/cancel/' + session + '.json';
  if (!(await $.fs.exists(path)) || !(await safe($, path, 'file'))) return;
  const mark = JSON.parse(await $.fs.read(path));
  return mark.at > served && (await $.clock.now()) < mark.expires ? mark : undefined;
}
// A command cut off by a stop goes on in the background, and its end starts a turn that takes up the old work again.
const automatic = (text) => /^\s*<task-notification>/.test(text ?? '');
async function send($, task) {
  let drop;
  try {
    drop = (await $.prompt.submit({ text: task.text }))?.drop;
  } catch (e) {
    drop = String(e?.message ?? e);
  }
  if (!drop || current !== task || task.state !== 'claimed') return;
  stopped = /\bstopped\b/.test(drop);
  await receipt($, task, 'refused', { reason: String(drop).slice(0, 300), stopped });
}
async function claim($, item) {
  const key = item.name.slice(0, -5);
  if (!uid(key) || item.name !== key + '.json') return;
  const path = dir + '/inbox/' + item.name,
    claimed = dir + '/claimed/' + item.name;
  if (!(await safe($, path, 'file')) || (await $.fs.exists(claimed)) || (await $.fs.exists(dir + '/out/' + item.name))) return;
  const task = JSON.parse(await $.fs.read(path));
  if (task.key !== key || !uid(task.nonce) || task.agent !== 'claude' || typeof task.text !== 'string' || !(await wanted($, task))) return;
  // Only one window can move the file, so a message is taken once.
  try {
    await $.fs.rename(path, claimed);
  } catch {
    return;
  }
  return task;
}
async function poll($) {
  if (polling) return;
  polling = true;
  try {
    await live($);
    if (current?.state === 'started' && (await $.fs.exists(dir + '/cancel/' + current.key + '.json')))
      return void (await $.turn.abort({ turnId: current.turn }));
    if (running && current?.state !== 'started') {
      const mark = await urgent($);
      // What the user typed after asking for this is newer and stays.
      if (mark && (running.at <= mark.at || running.automatic)) return void (await $.turn.abort({ turnId: running.id }));
    }
    if (current || running || stopped || status === 'waiting' || !(await safe($, dir + '/inbox', 'dir')) || !(await safe($, dir + '/claimed', 'dir'))) return;
    let task;
    for (const item of await $.fs.list(dir + '/inbox')) if ((task = await claim($, item))) break;
    if (!task) return;
    current = task;
    task.steps = 0;
    await receipt($, task, 'claimed');
    $.ui.status('VMax ' + task.key.slice(0, 8));
    // Not awaited: it can wait behind another turn, and the window has to stay reachable meanwhile.
    void send($, task);
  } finally {
    polling = false;
  }
}
export function register(on) {
  on('session.start', async ($, e, next) => {
    const base = await $.env.get('VMAX_BRIDGE_DIR');
    if (base) {
      dir = base.replace(/\\/g, '/');
      session = await $.session.id();
      cwd = await $.session.root();
      if (uid(session) && (await safe($, dir, 'dir'))) {
        await live($);
        $.clock.every(1800, () => poll($));
      }
    }
    return next(e);
  });
  on('session.state', ($, e, next) => {
    status = e.status;
    if (status === 'busy') stopped = false;
    if (status === 'idle') running = null;
    return next(e);
  });
  // Shown in the session list only.
  on('classic.UserPromptSubmit', ($, e, next) => {
    mode = e.permission_mode ?? mode;
    return next(e);
  });
  on('turn.start', async ($, e, next) => {
    if (e.agentId !== undefined) return next(e);
    const task = current;
    // Noted before anything is awaited, the turn can end meanwhile.
    const turn = (running = { id: e.turnId, at: Infinity, automatic: automatic(e.text) });
    stopped = false;
    turn.at = await $.clock.now();
    if (task?.state === 'claimed' && e.text?.includes(task.text)) {
      task.turn = e.turnId;
      await receipt($, task, 'started');
      if (!(await wanted($, { ...task, expires: Infinity }))) await $.turn.abort({ turnId: e.turnId });
      else served = turn.at;
    } else if (turn.automatic && (await urgent($))) await $.turn.abort({ turnId: e.turnId });
    return next(e);
  });
  on('turn.step', async function* ($, e, next) {
    const task = current;
    if (task?.state !== 'started' || task.turn !== e.turnId) return yield* next(e);
    task.steps++;
    await receipt($, task, 'started');
    // Only when the request names a model or effort for this work.
    return yield* next({ ...e, ...(task.effort ? { effort: task.effort } : {}), ...(task.model ? { model: task.model } : {}) });
  });
  on('turn.complete', async ($, e, next) => {
    if (running?.id === e.turnId) {
      running = null;
      // Nexus must not find the window busy once it knows that the turn has ended.
      if (dir) await live($).catch(() => {});
    }
    if (current && e.agentId === undefined && e.turnId === current.turn)
      await receipt($, current, 'done', { reason: e.reason, usage: e.usage, answer: e.answer ?? '', model: current.model ?? (await $.session.model()) });
    return next(e);
  });
}
