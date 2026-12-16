export type Measurement = {
  name: string;
  direction: 'minimize' | 'maximize' | 'boolean';
  value: number | boolean;
  target: number | boolean;
};
export type Verification = {
  id: string;
  candidate: string;
  passed: boolean;
  summary: string;
  measurements: Measurement[];
  details?: unknown[];
};
export function meets(m: Measurement) {
  if (m.direction === 'boolean') return m.value === true && m.target === true;
  if (!Number.isFinite(m.value) || !Number.isFinite(m.target)) return false;
  return m.direction === 'maximize' ? m.value >= m.target : m.direction === 'minimize' && m.value <= m.target;
}
export function validPass(v: Partial<Verification>) {
  return (
    !!v.id &&
    !!v.candidate &&
    v.passed === true &&
    !!v.summary?.trim() &&
    !!v.measurements?.length &&
    v.measurements.every(meets)
  );
}
