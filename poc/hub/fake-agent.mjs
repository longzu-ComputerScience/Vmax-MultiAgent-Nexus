// Deterministic stand-in for an agent CLI, used only for crash/recovery/cancel tests (no inference, no quota).
// Emits Codex-exec-like JSONL. Usage: node fake-agent.mjs <steps> <ms-per-step> [fail]
const [steps = '5', ms = '500', mode = ''] = process.argv.slice(2);
const sid = 'fake-' + process.pid;
console.log(JSON.stringify({ type: 'thread.started', thread_id: sid }));
let i = 0;
const t = setInterval(() => {
  i++;
  console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: `step ${i}` } }));
  if (i >= Number(steps)) {
    clearInterval(t);
    if (mode === 'fail') { console.error('simulated failure'); process.exit(3); }
    console.log(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 0, output_tokens: 0 } }));
    process.exit(0);
  }
}, Number(ms));
