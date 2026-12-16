// Mock API for local development. Do not edit: the real API behaves the same way.
// Scenarios for manual testing: /?scenario=slow | empty | error | conflict (the browser sends
// the page query string back in the Referer header, nothing to do in the frontend).
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { pathToFileURL } from 'node:url';

const specialties = [
  { id: 'noi', name: 'Nội tổng quát' },
  { id: 'nhi', name: 'Nhi khoa' },
  { id: 'da', name: 'Da liễu' },
];
const doctors = [
  { id: 'd1', specialty: 'noi', name: 'BS. Trần Minh Hà', room: 'P.201', fee: 250000 },
  { id: 'd2', specialty: 'noi', name: 'BS. Lê Quốc Anh', room: 'P.203', fee: 300000 },
  { id: 'd3', specialty: 'nhi', name: 'BS. Phạm Thu Trang', room: 'P.105', fee: 250000 },
  { id: 'd4', specialty: 'da', name: 'BS. Nguyễn Đức Long', room: 'P.310', fee: 350000 },
];
const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml' };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

export function createServer(root, hooks = {}) {
  const taken = new Set();
  const failed = new Set();
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const send = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(body));
    };
    const scenario = hooks.scenario ?? new URL(req.headers.referer ?? 'http://x').searchParams.get('scenario') ?? '';
    if (url.pathname.startsWith('/api/')) {
      hooks.request?.(req.method, url);
      await wait(scenario === 'slow' ? 1500 : 60);
      await hooks.delay?.(url);
      if (hooks.fail?.(url)) return send(500, { error: 'internal error' });
      if (url.pathname === '/api/specialties') return send(200, specialties);
      if (url.pathname === '/api/doctors')
        return send(200, (hooks.doctors ?? doctors).filter((d) => d.specialty === url.searchParams.get('specialty')));
      if (url.pathname === '/api/slots') {
        const doctor = url.searchParams.get('doctor'), date = url.searchParams.get('date');
        if (!doctor || !/^\d{4}-\d{2}-\d{2}$/.test(date ?? '')) return send(400, { error: 'doctor and date are required' });
        if (scenario === 'error' && !failed.has('slots')) {
          failed.add('slots');
          return send(500, { error: 'internal error' });
        }
        if (scenario === 'empty') return send(200, []);
        const base = doctor === 'd2' ? 13 : 8;
        return send(200, ['00', '30'].flatMap((m) => [0, 1, 2].map((h) => {
          const time = String(base + h).padStart(2, '0') + ':' + m;
          const id = doctor + '-' + date + '-' + time;
          return { id, time, available: !taken.has(id) && !(h === 1 && m === '30') };
        })).sort((a, b) => a.time.localeCompare(b.time)));
      }
      if (url.pathname === '/api/bookings' && req.method === 'POST') {
        let raw = '';
        for await (const c of req) raw += c;
        let b;
        try { b = JSON.parse(raw); } catch { return send(400, { error: 'invalid JSON' }); }
        hooks.booking?.(b);
        const fields = {};
        if (!String(b.name ?? '').trim()) fields.name = 'required';
        if (!/^0\d{9}$/.test(b.phone ?? '')) fields.phone = 'must be 10 digits starting with 0';
        if (!b.slotId) fields.slotId = 'required';
        if (Object.keys(fields).length) return send(400, { error: 'validation', fields });
        if ((scenario === 'conflict' && !failed.has('booking')) || taken.has(b.slotId)) {
          failed.add('booking');
          taken.add(b.slotId);
          return send(409, { error: 'slot already taken' });
        }
        taken.add(b.slotId);
        return send(201, { code: 'PK-' + (1000 + taken.size), slotId: b.slotId });
      }
      return send(404, { error: 'not found' });
    }
    try {
      const path = normalize(join(root, url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname)));
      if (!path.startsWith(normalize(root))) throw Error();
      const body = await readFile(path);
      res.writeHead(200, { 'content-type': types[extname(path)] ?? 'application/octet-stream' });
      res.end(body);
    } catch {
      res.writeHead(404).end('not found');
    }
  });
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT ?? 4173);
  createServer(join(import.meta.dirname, 'public')).listen(port, () => console.log('http://localhost:' + port));
}
