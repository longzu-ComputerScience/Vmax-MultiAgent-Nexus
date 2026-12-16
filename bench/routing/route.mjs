// How well a guide lets a coordinator choose. Decisions only, no coding agent runs.
// node bench/routing/route.mjs GUIDE.md LABEL [REPEATS] [codex|claude] [CASES]. The model stands in for ChatGPT.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { claudeTurn, codexTurn } from '../run.mjs';

const [guide, label, repeats = '2', who = 'codex', file = 'cases.json'] = process.argv.slice(2);
const { context, cases } = JSON.parse(readFileSync(join(import.meta.dirname, file), 'utf8'));
const out = join(homedir(), 'Documents', 'vmax04', 'routing', label);
const dir = join(out, 'empty');
mkdirSync(dir, { recursive: true });
export function judge(accept, d) {
  const b = d.brief ?? {}, wrong = [];
  const steps = b.steps ?? [];
  const agents = steps.filter((s) => s.role !== 'review').length || (b.route === 'research_execute' || b.route === 'iterate' ? 2 : 1);
  const review = !!b.review || b.risk === 'high' || steps.some((s) => s.role === 'review');
  if (!accept.action.includes(d.action)) wrong.push('action ' + d.action);
  if (accept.agents && agents !== accept.agents) wrong.push('agents ' + agents);
  if (accept.review !== undefined && review !== accept.review) wrong.push('review ' + review);
  if (accept.runtime && !accept.runtime.includes(b.runtime ?? steps[0]?.runtime ?? 'codex')) wrong.push('runtime ' + b.runtime);
  if (accept.research && !(b.route === 'research' || (steps.length === 1 && steps[0].role === 'research'))) wrong.push('not research only');
  if (accept.steps && steps.filter((s) => s.role !== 'review').map((s) => s.role + ' ' + s.runtime).join() !== accept.steps.join()) wrong.push('steps ' + JSON.stringify(steps));
  if (accept.goal && d.goal !== accept.goal) wrong.push('goal ' + d.goal);
  return wrong;
}
// The Hub's own guide output named the used share of quota `fiveHour` up to v1.
const shown = (context) => (label.startsWith('v1') ? context : { ...context, quota: Object.fromEntries(Object.entries(context.quota).map(([k, q]) => [k, { state: q.state, used5h: q.fiveHour + '%', usedWeek: q.weekly + '%', stopsAt: '80%' }])) });
const rows = [];
for (const c of cases)
  for (let i = 1; i <= Number(repeats); i++) {
    const ask = 'Bạn là ChatGPT điều phối VMax Hub. Hướng dẫn:\n' + readFileSync(guide, 'utf8') +
      '\n\nKết quả lệnh guide:\n' + JSON.stringify(shown({ ...context, ...c.context })) + '\n\nNgười dùng nhắn:\n' + c.user +
      '\n\nKhông chạy lệnh nào. Cho biết việc bạn làm tiếp theo bằng đúng một JSON: {"action": "answer" (tự trả lời) | "status" (xem trạng thái hoặc report) | "submit" | "amend" | "skip-review" | "resume" | "ask" (hỏi lại người dùng), "goal": "id nếu có", "brief": {nội dung brief nếu submit}, "reply": "câu trả lời nếu có"}';
    const r = await (who === 'claude' ? claudeTurn : codexTurn)(dir, ask, undefined, join(out, c.id + '-' + i + '.jsonl'), { readOnly: who === 'codex', allow: 'Skill', role: 'coordinator', before: null });
    let d = {};
    try { d = JSON.parse(r.answer.slice(r.answer.indexOf('{'), r.answer.lastIndexOf('}') + 1)); } catch { d.action = 'unreadable'; }
    const wrong = judge(c.accept, d);
    rows.push({ id: c.id, i, ok: !wrong.length, wrong, decision: d, usage: r.usage, seconds: r.seconds });
    console.log(c.id, i, wrong.length ? 'WRONG ' + wrong.join(', ') : 'ok', r.usage?.input_tokens, r.usage?.output_tokens);
  }
writeFileSync(join(out, 'result.json'), JSON.stringify({ label, guide, who, rows }, null, 2));
console.log(label, rows.filter((r) => r.ok).length + '/' + rows.length);
