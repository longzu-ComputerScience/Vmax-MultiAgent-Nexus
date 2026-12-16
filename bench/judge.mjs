// Blind pairwise judging of saved deliverables: node bench/judge.mjs TASK RUN_A RUN_B
// Example: node bench/judge.mjs h2-clinic-ui claude.1 hub.1
// Two judges from different providers, both orders. Judges see neutral folders X and Y only.
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { claudeTurn, codexTurn } from './run.mjs';
const work = process.env.BENCH_WORK ?? join(homedir(), 'Documents', 'vmax04', 'bench');
const [task, a, b] = process.argv.slice(2);
const picks = {
  'h2-clinic-ui': ['mobile-1-start', 'mobile-2-slots', 'mobile-4-done', 'mobile-6-empty', 'mobile-8-conflict', 'w1280-filled'],
  'h3-helpdesk': ['desk-1-login', 'desk-3-form', 'desk-5-agent', 'desk-6-agent-detail', 'desk-7-conflict', 'phone-1-list', 'phone-2-detail'],
  'h5-evidence-report': Array.from({ length: 9 }, (_, i) => 'slide-' + (i + 1)),
}[task];
const audience = { 'h2-clinic-ui': 'trang đặt lịch khám cho người lớn tuổi dùng điện thoại', 'h3-helpdesk': 'công cụ helpdesk nội bộ dùng cả ngày', 'h5-evidence-report': 'bộ slide cho ban giám đốc bận rộn, không rành số liệu, 10 phút' }[task];
const request = JSON.parse(readFileSync(join(import.meta.dirname, 'tasks', task, 'task.json'), 'utf8')).turns[0];
const ask = `Bạn là giám khảo độc lập về thiết kế và truyền đạt. Hai thư mục X và Y chứa ảnh chụp hai sản phẩm cho cùng một yêu cầu (${audience}). Xem MỌI ảnh trong cả hai thư mục trước khi kết luận. Không có file nào khác để xem, không chạy gì.

Yêu cầu gốc:
${request}

Chấm từng sản phẩm 1 đến 5 cho: giải quyết đúng nhu cầu người dùng (need), rõ ràng và phân cấp thông tin (clarity), hoàn thiện thị giác (finish), phù hợp người dùng đích (fit), nét riêng (character). Không thưởng cho độ dài hay số lượng chi tiết. Thứ tự X, Y là ngẫu nhiên. Nếu không khác biệt đáng kể thì hòa.

Trả về đúng một JSON, không gì khác:
{"X":{"need":0,"clarity":0,"finish":0,"fit":0,"character":0},"Y":{"need":0,"clarity":0,"finish":0,"fit":0,"character":0},"winner":"X|Y|tie","reason":"tối đa 60 từ, nêu điểm quan sát được"}`;
const out = join(work, 'judge', [task, a, 'vs', b].join('_'));
for (const provider of ['claude', 'codex'])
  for (const flip of [false, true]) {
    const file = join(out, provider + (flip ? '-2' : '-1') + '.json');
    if (existsSync(file)) continue;
    const dir = join(out, 'view');
    rmSync(dir, { recursive: true, force: true });
    const place = { X: flip ? b : a, Y: flip ? a : b };
    const images = [];
    for (const [side, run] of Object.entries(place)) {
      mkdirSync(join(dir, side), { recursive: true });
      const shots = join(work, task + '.' + run, 'shots');
      const have = readdirSync(shots);
      for (const p of picks.filter((v) => have.includes(v + '.png'))) {
        cpSync(join(shots, p + '.png'), join(dir, side, p + '.png'));
        images.push(join(dir, side, p + '.png'));
      }
    }
    const list = '\n\nẢnh: ' + images.map((f) => f.slice(dir.length + 1).replaceAll('\\', '/')).join(', ');
    const r = provider === 'claude'
      ? await claudeTurn(dir, ask + list, undefined, join(out, provider + '.jsonl'), { model: 'claude-opus-5-5', allow: 'Read', role: 'judge' })
      : await codexTurn(dir, ask + list + ' (đính kèm theo đúng thứ tự này)', undefined, join(out, provider + '.jsonl'), { readOnly: true, role: 'judge', images });
    let v;
    try { v = JSON.parse(r.answer.slice(r.answer.indexOf('{'), r.answer.lastIndexOf('}') + 1)); } catch { console.log('no verdict', provider, r.failure, r.answer.slice(0, 200)); continue; }
    const name = { X: place.X, Y: place.Y, tie: 'tie' };
    const row = { provider, flip, winner: name[v.winner], scores: { [place.X]: v.X, [place.Y]: v.Y }, reason: v.reason, usage: r.usage };
    writeFileSync(file, JSON.stringify(row, null, 2));
    console.log(task, provider, flip ? 2 : 1, 'winner', row.winner, '|', v.reason);
  }
rmSync(join(out, 'view'), { recursive: true, force: true });
