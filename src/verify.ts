import { getQuickJS, shouldInterruptAfterDeadline } from 'quickjs-emscripten';
import type { Check, Files } from './contracts.ts';
import { meets, type Measurement, type Verification } from './gate.ts';
import { hash } from './policy.ts';
import { snapshot } from './workspace.ts';

type FunctionCheck = Extract<Check, { kind: 'function' }>;
// The test oracle stays in Node. Only the current input crosses into a new
// QuickJS/WASM context. The candidate receives no host functions or imports.
async function benchmark(source: string, check: FunctionCheck) {
  const engine = await getQuickJS();
  // Pay the WASM bridge's first-call cost before measuring either candidate.
  // Each measured input still evaluates the entire candidate in a fresh context.
  const warmup = engine.newContext();
  try {
    const fn = warmup.unwrapResult(warmup.evalCode('x => x'));
    warmup.unwrapResult(warmup.callFunction(fn, warmup.undefined, warmup.null)).dispose();
    fn.dispose();
  } finally {
    warmup.dispose();
  }
  const deadline = Date.now() + 1500;
  const cases = [];
  for (const { input, expected } of check.cases) {
    const vm = engine.newContext();
    vm.runtime.setMemoryLimit(16 * 1024 * 1024);
    vm.runtime.setMaxStackSize(512 * 1024);
    vm.runtime.setInterruptHandler(shouldInterruptAfterDeadline(deadline));
    const start = performance.now();
    let correct = true,
      coldMs = 0,
      warmMs = 0;
    try {
      const fn = vm.evalCode('(' + source + '\n)', 'candidate.js', { type: 'global' });
      if (fn.error) {
        fn.error.dispose();
        throw Error('invalid function expression');
      }
      try {
        if (vm.typeof(fn.value) !== 'function') throw Error('function required');
        for (let i = 0; i < 4; i++) {
          const arg = vm.unwrapResult(vm.evalCode(JSON.stringify(input)));
          const t = performance.now();
          const out = vm.callFunction(fn.value, vm.undefined, arg);
          arg.dispose();
          if (out.error) {
            out.error.dispose();
            throw Error('runtime error or resource limit');
          }
          try {
            const type = vm.typeof(out.value);
            if (
              type === 'object'
                ? !vm.eq(out.value, vm.null) || expected !== null
                : !['boolean', 'string', 'number'].includes(type) || vm.dump(out.value) !== expected
            )
              correct = false;
          } finally {
            out.value.dispose();
          }
          if (i === 0) coldMs = performance.now() - start;
          else warmMs = Math.max(warmMs, performance.now() - t);
          if (Date.now() > deadline) throw Error('time limit');
        }
      } finally {
        fn.value.dispose();
      }
    } finally {
      vm.dispose();
    }
    cases.push({ correct, coldMs, warmMs });
  }
  return cases;
}

export async function verify(files: Files, checks: Check[], scope: string): Promise<Verification> {
  if (!checks.length) throw Error('no acceptance checks');
  const measurements: Measurement[] = [],
    details: unknown[] = [];
  for (const [i, check] of checks.entries()) {
    const name = `${i}.${check.path}`;
    const source = Object.hasOwn(files, check.path) ? files[check.path] : undefined;
    if (check.kind !== 'function') {
      const value =
        source !== undefined &&
        (check.kind === 'equals' ? source === check.value : source.includes(check.value));
      measurements.push({ name, direction: 'boolean', value, target: true });
      continue;
    }
    let rows: Awaited<ReturnType<typeof benchmark>> = [];
    try {
      if (source === undefined) throw Error('missing candidate');
      rows = await benchmark(source, check);
      details.push({ name, rows });
    } catch {
      details.push({ name, error: 'missing/invalid function, exception or resource limit' });
    }
    measurements.push({
      name: name + '.runtime',
      direction: 'boolean',
      value: rows.length === check.cases.length,
      target: true,
    });
    measurements.push({
      name: name + '.accuracy',
      direction: 'maximize',
      value: rows.filter((r) => r.correct).length / check.cases.length,
      target: check.accuracy,
    });
    for (const [key, target] of [
      ['coldMs', check.maxColdMs],
      ['warmMs', check.maxWarmMs],
    ] as const)
      if (target !== undefined)
        measurements.push({
          name: name + '.' + key,
          direction: 'minimize',
          value: rows.length ? Math.max(...rows.map((r) => r[key])) : Number.MAX_VALUE,
          target,
        });
  }
  const candidate = snapshot(files);
  return {
    id: hash({ scope, candidate, checks, measurements, details }),
    candidate,
    measurements,
    details,
    passed: measurements.every(meets),
    summary: measurements.map((m) => `${m.name} ${m.value} / ${m.target}`).join(', '),
  };
}
