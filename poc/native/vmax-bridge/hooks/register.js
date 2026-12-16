// Official Claude Code mod (plugins/mods API). Polls a local mailbox, so waiting costs no inference.
//   <VMAX_BRIDGE_DIR>/inbox/<session id>/<task>.json   task for one exact session
//   <VMAX_BRIDGE_DIR>/new/<task>.json                  task for a fresh session opened after it was written
//   <VMAX_BRIDGE_DIR>/cancel/<task>.json               asks the session to stop that task's turn
//   <VMAX_BRIDGE_DIR>/out/<task>.json                  receipt: claimed -> started -> done | held | refused
// A rename claims a task, so one task reaches one session even if two windows race for it.
const POLL = 2000;
let dir = null, id = '', root = '', status = 'idle', mode = null, current = null, polling = false;

const same = (a, b) => a.replace(/\\/g, '/').replace(/\/$/, '').toLowerCase() === b.replace(/\\/g, '/').replace(/\/$/, '').toLowerCase();
const receipt = async ($, task, patch) => {
  Object.assign(task.receipt, patch, { at: await $.clock.now() });
  await $.fs.write(`${dir}/out/${task.id}.json`, JSON.stringify(task.receipt));
};
const names = async ($, path) => {
  try { return (await $.fs.list(path)).filter((f) => f.name.endsWith('.json')).map((f) => f.name).sort(); }
  catch { return []; }
};

async function refuse($, task) {
  await receipt($, task, { state: 'refused', reason: `permission mode ${mode}` });
  current = null; $.ui.status('');
}

async function claim($, from, isNew) {
  for (const name of await names($, from)) {
    let task;
    try { task = JSON.parse(await $.fs.read(`${from}/${name}`)); } catch { continue; }
    const now = await $.clock.now();
    if (!same(task.cwd, root) || now > task.expires) continue;
    // Plan windows are reported on a subscription only, and only after this process has had a response.
    // Until then the Hub must vouch for billing (envChecked), or the task stays unclaimed.
    if (!task.envChecked && !(await $.session.usage()).rateLimits.some((w) => w.kind === 'five_hour')) continue;
    if (isNew && ((await $.session.turns()) > 0 || (await $.session.usage()).startedAt < task.created)) continue;
    try { await $.fs.rename(`${from}/${name}`, `${dir}/claimed/${name}`); } catch { continue; }
    task.receipt = { id: task.id, session: id, cwd: root, state: 'claimed' };
    await receipt($, task, {});
    return task;
  }
  return null;
}

async function poll($) {
  if (current?.receipt.state === 'started' && (await $.fs.exists(`${dir}/cancel/${current.id}.json`)))
    return $.turn.abort({ turnId: current.receipt.turn });
  if (polling || current || status !== 'idle') return;
  polling = true;
  try {
    const task = (await claim($, `${dir}/inbox/${id}`, false)) ?? (await claim($, `${dir}/new`, true));
    if (!task) return;
    current = task;
    $.ui.status(`VMax Hub: ${task.id}`);
    // Resolves when the turn starts; a Stop or a limit resolves it with { drop }.
    const r = await $.prompt.submit({ text: task.text });
    if (r?.drop && current === task) { await receipt($, task, { state: 'held', reason: r.drop }); current = null; $.ui.status(''); }
  } finally { polling = false; }
}

export function register(on) {
  on('session.start', async ($, e, next) => {
    const base = await $.env.get('VMAX_BRIDGE_DIR');
    if (base) {
      dir = base.replace(/\\/g, '/');
      id = await $.session.id(); root = await $.session.root();
      await $.fs.write(`${dir}/live/${id}.json`, JSON.stringify({ session: id, cwd: root, model: await $.session.model(), started: (await $.session.usage()).startedAt, limits: (await $.session.usage()).rateLimits }));
      $.clock.every(POLL, () => poll($));
    }
    return next(e);
  });
  on('session.state', ($, e, next) => { status = e.status; return next(e); });
  // The permission mode is only visible on the classic hook input. The Hub decides which modes a task accepts.
  on('classic.UserPromptSubmit', async ($, e, next) => {
    mode = e.permission_mode ?? null;
    const task = current?.receipt.state === 'claimed' && e.prompt?.includes(current.text) ? current : null;
    if (task && !task.modes.includes(mode)) {
      await refuse($, task);
      return { block: `VMax task not accepted in permission mode ${mode}` };
    }
    const r = await next(e);
    return task?.title ? { ...r, sessionTitle: task.title } : r;
  }).catch(($, e, next) => (current?.receipt.state === 'claimed' ? { block: 'vmax-bridge could not check this task' } : next(e)));
  on('turn.start', async ($, e, next) => {
    // The text check keeps a prompt the user sent in the same moment from being taken for the Hub's turn.
    if (current?.receipt.state === 'claimed' && e.agentId === undefined && e.text.includes(current.text)) {
      // Second fence: where classic hooks do not reach a mod, the mode stays unknown and the turn is stopped here.
      if (!current.modes.includes(mode)) { await refuse($, current); await $.turn.abort({ turnId: e.turnId }); return next(e); }
      await receipt($, current, { state: 'started', turn: e.turnId, mode, model: await $.session.model() });
    }
    return next(e);
  });
  on('turn.complete', async ($, e, next) => {
    if (current && e.agentId === undefined && e.turnId === current.receipt.turn) {
      await receipt($, current, { state: 'done', reason: e.reason, ms: e.durationMs, usage: e.usage, limits: (await $.session.usage()).rateLimits, answer: (e.answer ?? '').slice(0, 2000) });
      current = null; $.ui.status('');
    }
    return next(e);
  });
}
