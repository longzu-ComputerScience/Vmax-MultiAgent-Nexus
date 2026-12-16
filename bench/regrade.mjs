// Grade saved deliverables again after a grader fix. No model is called: node bench/regrade.mjs TASK
import { readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { grade } from './run.mjs';
const work = process.env.BENCH_WORK ?? join(homedir(), 'Documents', 'vmax04', 'bench');
for (const name of readdirSync(work).filter((n) => n.startsWith(process.argv[2] + '.'))) {
  const file = join(work, name, 'result.json');
  if (!existsSync(file)) continue;
  const r = JSON.parse(readFileSync(file, 'utf8'));
  for (const t of r.turns) {
    const before = t.grade;
    t.grade = grade(r.task, join(work, name, 'out' + t.turn), t.turn, join(work, name, 'shots'));
    console.log(name, t.turn, before.pass, '>', t.grade.pass + '/' + (t.grade.pass + t.grade.fail), t.grade.failed.join(' | '));
  }
  writeFileSync(file, JSON.stringify(r, null, 2));
}
