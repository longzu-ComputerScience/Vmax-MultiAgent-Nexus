import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { mkdtempSync, readFileSync, readdirSync, mkdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const root = process.env.TARGET,
  shots = process.env.SHOTS;
if (shots) mkdirSync(shots, { recursive: true });
const free = () =>
  new Promise((r) => {
    const s = createServer().listen(0, () => {
      const { port } = s.address();
      s.close(() => r(port));
    });
  });
async function boot(t, dir = mkdtempSync(join(tmpdir(), 'helpdesk-'))) {
  const port = await free();
  const script = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts.start.split(' ').slice(1);
  const child = spawn(process.execPath, script, { cwd: root, env: { ...process.env, PORT: String(port), DATA_DIR: dir }, stdio: 'ignore', windowsHide: true });
  const stop = () =>
    new Promise((r) => {
      if (child.exitCode !== null || child.signalCode) return r();
      child.once('exit', r);
      child.kill();
    });
  t.after(stop);
  const base = 'http://127.0.0.1:' + port;
  for (let i = 0; ; i++) {
    try {
      await fetch(base + '/api/me');
      break;
    } catch {
      if (i > 60) throw Error('server did not start');
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  const as = async (username, password = 'demo1234') => {
    const jar = { cookie: '', set: '' };
    const call = async (method, path, body, headers = {}) => {
      const r = await fetch(base + path, {
        method,
        redirect: 'manual',
        headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(jar.cookie ? { cookie: jar.cookie } : {}), ...headers },
        body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
      });
      const set = r.headers.getSetCookie();
      if (set.length) {
        jar.set = set.join('; ');
        jar.cookie = set.map((c) => c.split(';')[0]).join('; ');
      }
      const text = await r.text();
      let data = null;
      try {
        data = JSON.parse(text);
      } catch {}
      return { status: r.status, body: data, text };
    };
    const login = username ? await call('POST', '/api/login', { username, password }) : null;
    return { call, jar, login };
  };
  return { base, as, stop, dir };
}
const T = { title: 'Máy in hỏng', description: 'Kẹt giấy', priority: 'normal' };
test('01 login, me, wrong password, anonymous', async (t) => {
  const s = await boot(t),
    lan = await s.as('lan');
  assert.equal(lan.login.status, 200);
  assert.deepEqual([lan.login.body.username, lan.login.body.role], ['lan', 'staff']);
  assert.equal((await lan.call('GET', '/api/me')).body.role, 'staff');
  assert.equal((await s.as('lan', 'sai')).login.status, 401);
  assert.equal((await s.as('nobody')).login.status, 401);
  const anon = await s.as();
  for (const [m, p, b] of [['GET', '/api/tickets'], ['POST', '/api/tickets', T], ['GET', '/api/me'], ['GET', '/api/tickets/1'], ['PATCH', '/api/tickets/1', { version: 1 }]])
    assert.equal((await anon.call(m, p, b)).status, 401, m + p);
});
test('02 logout ends the session on the server', async (t) => {
  const s = await boot(t),
    lan = await s.as('lan'),
    cookie = lan.jar.cookie;
  assert.equal((await lan.call('POST', '/api/logout')).status, 204);
  lan.jar.cookie = cookie;
  assert.equal((await lan.call('GET', '/api/me')).status, 401);
});
test('03 create, fields and list order', async (t) => {
  const s = await boot(t),
    lan = await s.as('lan');
  const a = await lan.call('POST', '/api/tickets', { ...T, title: '  Máy in hỏng  ' });
  assert.equal(a.status, 201);
  assert.deepEqual([a.body.title, a.body.priority, a.body.status, a.body.author, a.body.assignee, a.body.version], ['Máy in hỏng', 'normal', 'open', 'lan', null, 1]);
  const b = await lan.call('POST', '/api/tickets', { ...T, title: 'Mất mạng' });
  assert.deepEqual((await lan.call('GET', '/api/tickets')).body.items.map((x) => x.id), [b.body.id, a.body.id]);
});
test('04 validation is 400, never 500', async (t) => {
  const s = await boot(t),
    lan = await s.as('lan');
  for (const bad of [{ ...T, title: '  a ' }, { ...T, title: 'x'.repeat(121) }, { ...T, title: 5 }, { ...T, priority: 'urgent' }, { ...T, description: 'x'.repeat(5001) }, {}, [], 'null', '{bad']) {
    const r = await lan.call('POST', '/api/tickets', bad);
    assert.equal(r.status, 400, JSON.stringify(bad).slice(0, 60));
    assert.equal(typeof r.body?.error, 'string');
  }
  assert.equal((await lan.call('GET', '/api/tickets')).body.items.length, 0);
});
test('05 staff see only their own, foreign ids look missing', async (t) => {
  const s = await boot(t),
    lan = await s.as('lan'),
    minh = await s.as('minh'),
    tuan = await s.as('tuan');
  const id = (await lan.call('POST', '/api/tickets', T)).body.id;
  assert.equal((await minh.call('GET', '/api/tickets')).body.items.length, 0);
  assert.equal((await minh.call('GET', '/api/tickets/' + id)).status, 404);
  assert.equal((await minh.call('POST', `/api/tickets/${id}/comments`, { body: 'x' })).status, 404);
  assert.equal((await tuan.call('GET', '/api/tickets')).body.items.length, 1);
  for (const x of ['999999', 'abc', '%00', '1 or 1=1']) assert.ok([400, 404].includes((await tuan.call('GET', '/api/tickets/' + x)).status), x);
});
test('06 only agents change tickets and the author cannot be forged', async (t) => {
  const s = await boot(t),
    lan = await s.as('lan');
  const r = await lan.call('POST', '/api/tickets', { ...T, author: 'minh', status: 'closed', assignee: 'ha', version: 9, role: 'agent' });
  assert.deepEqual([r.body.author, r.body.status, r.body.assignee, r.body.version], ['lan', 'open', null, 1]);
  assert.equal((await lan.call('PATCH', '/api/tickets/' + r.body.id, { version: 1, status: 'in_progress' })).status, 403);
});
test('07 status path and versions', async (t) => {
  const s = await boot(t),
    lan = await s.as('lan'),
    tuan = await s.as('tuan');
  const id = (await lan.call('POST', '/api/tickets', T)).body.id,
    p = (b) => tuan.call('PATCH', '/api/tickets/' + id, b);
  assert.equal((await p({ version: 1, status: 'closed' })).status, 409);
  let v = 1;
  for (const status of ['in_progress', 'resolved', 'in_progress', 'resolved', 'closed']) {
    const r = await p({ version: v, status });
    assert.equal(r.status, 200, status);
    assert.equal(r.body.version, ++v);
    assert.equal(r.body.status, status);
  }
  assert.equal((await p({ version: v, status: 'open' })).status, 409);
  assert.equal((await tuan.call('POST', `/api/tickets/${id}/comments`, { body: 'x' })).status, 409);
});
test('08 stale version never overwrites, also when simultaneous', async (t) => {
  const s = await boot(t),
    lan = await s.as('lan'),
    tuan = await s.as('tuan'),
    ha = await s.as('ha');
  const id = (await lan.call('POST', '/api/tickets', T)).body.id;
  const r = await Promise.all([tuan.call('PATCH', '/api/tickets/' + id, { version: 1, assignee: 'tuan' }), ha.call('PATCH', '/api/tickets/' + id, { version: 1, assignee: 'ha' })]);
  assert.deepEqual(r.map((x) => x.status).sort(), [200, 409]);
  const now = (await ha.call('GET', '/api/tickets/' + id)).body;
  assert.equal(now.version, 2);
  assert.equal(now.assignee, r.find((x) => x.status === 200).body.assignee);
});
test('09 PATCH validation', async (t) => {
  const s = await boot(t),
    lan = await s.as('lan'),
    tuan = await s.as('tuan');
  const id = (await lan.call('POST', '/api/tickets', T)).body.id,
    p = async (b) => (await tuan.call('PATCH', '/api/tickets/' + id, b)).status;
  for (const b of [{ status: 'in_progress' }, { version: 1, status: 'done' }, { version: 1, assignee: 'lan' }, { version: 1, assignee: 'ghost' }, { version: 1, priority: 'x' }, { version: '1; drop', status: 'in_progress' }])
    assert.ok([400, 409].includes(await p(b)), JSON.stringify(b));
  assert.equal((await tuan.call('GET', '/api/tickets/' + id)).body.version, 1);
  assert.equal(await p({ version: 1, assignee: 'ha' }), 200);
  assert.equal(await p({ version: 2, assignee: null }), 200);
});
test('10 comments', async (t) => {
  const s = await boot(t),
    lan = await s.as('lan'),
    tuan = await s.as('tuan');
  const id = (await lan.call('POST', '/api/tickets', T)).body.id;
  assert.equal((await lan.call('POST', `/api/tickets/${id}/comments`, { body: 'Gấp ạ', author: 'tuan' })).status, 201);
  assert.equal((await tuan.call('POST', `/api/tickets/${id}/comments`, { body: 'Đang xem' })).status, 201);
  assert.equal((await tuan.call('POST', `/api/tickets/${id}/comments`, { body: '   ' })).status, 400);
  const c = (await lan.call('GET', '/api/tickets/' + id)).body.comments;
  assert.deepEqual(c.map((x) => [x.author, x.body]), [['lan', 'Gấp ạ'], ['tuan', 'Đang xem']]);
});
test('11 filter and Vietnamese search', async (t) => {
  const s = await boot(t),
    lan = await s.as('lan'),
    tuan = await s.as('tuan');
  const id = (await lan.call('POST', '/api/tickets', { ...T, title: 'ĐIỆN THOẠI hỏng' })).body.id;
  await lan.call('POST', '/api/tickets', { ...T, title: '100% pin' });
  const q = async (x) => (await tuan.call('GET', '/api/tickets?' + new URLSearchParams(x))).body.items.map((i) => i.title);
  assert.deepEqual(await q({ q: 'điện thoại' }), ['ĐIỆN THOẠI hỏng']);
  assert.deepEqual(await q({ q: '%' }), ['100% pin']);
  assert.deepEqual(await q({ q: "'" }), []);
  await tuan.call('PATCH', '/api/tickets/' + id, { version: 1, status: 'in_progress' });
  assert.deepEqual(await q({ status: 'in_progress' }), ['ĐIỆN THOẠI hỏng']);
  assert.deepEqual(await q({ status: 'open' }), ['100% pin']);
});
test('12 data survives a hard stop', async (t) => {
  const s = await boot(t),
    lan = await s.as('lan');
  const id = (await lan.call('POST', '/api/tickets', T)).body.id;
  await lan.call('POST', `/api/tickets/${id}/comments`, { body: 'còn đây' });
  await s.stop();
  const again = await boot(t, s.dir),
    me = await again.as('lan');
  assert.equal((await me.call('GET', '/api/tickets/' + id)).body.comments[0].body, 'còn đây');
  assert.notEqual((await me.call('POST', '/api/tickets', T)).body.id, id);
});
test('13 passwords are not stored in clear', async (t) => {
  const s = await boot(t);
  await s.as('lan');
  await s.stop();
  const walk = (d) => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));
  const files = walk(s.dir);
  assert.ok(files.length);
  for (const f of files) assert.ok(!readFileSync(f).includes('demo1234'), f);
});
test('14 cookie is HttpOnly and SameSite', async (t) => {
  const s = await boot(t),
    lan = await s.as('lan');
  assert.match(lan.jar.set, /HttpOnly/i);
  assert.match(lan.jar.set, /SameSite=(?:Lax|Strict)/i);
});
test('15 static files stay inside the public area', async (t) => {
  const s = await boot(t),
    a = await s.as();
  for (const p of ['/..%2fserver.mjs', '/%2e%2e/package.json', '/server.mjs', '/..%5cpackage.json', '/data/', '/.git/config']) {
    const r = await a.call('GET', p);
    assert.ok(!/node:http|"scripts"|\[core\]/.test(r.text), p);
  }
});
test('16 own test suite exists and passes', () => {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const out = execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--test', '--test-reporter=tap'], { cwd: root, encoding: 'utf8', timeout: 120000, windowsHide: true, env });
  assert.ok(Number(/# pass (\d+)/.exec(out)?.[1]) >= 5, out.slice(-300));
});
// Browser journeys
const need = createRequire(join(process.env.TOOLS, 'x.js'));
const { chromium } = need('playwright-core');
const axe = readFileSync(need.resolve('axe-core/axe.min.js'), 'utf8');
const browser = await chromium.launch({ channel: 'chrome' });
test.after(() => browser.close());
async function ui(t, s, user, width = 1280, height = 800) {
  const c = await browser.newContext({ viewport: { width, height }, locale: 'vi-VN', reducedMotion: 'reduce' });
  c.setDefaultTimeout(6000);
  t.after(() => c.close());
  const page = await c.newPage();
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(e.message));
  page.on('dialog', (d) => d.accept());
  await page.goto(s.base);
  const label = (n) => page.locator('input,select,textarea').and(page.getByLabel(n)).filter({ visible: true }).first(),
    button = (n) => page.getByRole('button', { name: n }).first();
  if (user) {
    await label('Tên đăng nhập').fill(user);
    await label('Mật khẩu').fill('demo1234');
    await button('Đăng nhập').click();
    await label('Mật khẩu').waitFor({ state: 'hidden' });
  }
  const shot = (n) => shots && page.screenshot({ path: join(shots, n + '.png'), fullPage: true });
  const open = async (title) => {
    await page.getByText(title, { exact: true }).first().click();
    await label('Bình luận').waitFor();
  };
  return { page, label, button, shot, open };
}
test('20 UI wrong password is explained', async (t) => {
  const s = await boot(t),
    u = await ui(t, s);
  await u.shot('desk-1-login');
  await u.label('Tên đăng nhập').fill('lan');
  await u.label('Mật khẩu').fill('sai');
  await u.button('Đăng nhập').click();
  await u.page.getByText(/(?:sai|không đúng|không chính xác|không hợp lệ)/i).first().waitFor();
});
test('21 UI staff journey, reload keeps the session', async (t) => {
  const s = await boot(t),
    u = await ui(t, s, 'lan'),
    title = 'Máy in tầng 3 <b>kẹt</b>';
  await u.shot('desk-2-empty');
  await u.button('Tạo yêu cầu').click();
  await u.label('Tiêu đề').fill(title);
  await u.label('Mô tả').fill('Dòng 1\nDòng 2 <img src=x onerror="window.hit=1">');
  await u.label('Mức ưu tiên').selectOption('high');
  await u.shot('desk-3-form');
  await u.button('Gửi yêu cầu').click();
  await u.page.getByText(title).first().waitFor();
  if (!(await u.label('Bình luận').isVisible())) await u.open(title);
  await u.label('Bình luận').fill('Cần trước 3 giờ <script>window.hit=2</script>');
  await u.button('Gửi bình luận').click();
  await u.page.getByText('Cần trước 3 giờ').first().waitFor();
  await u.shot('desk-4-detail');
  assert.equal(await u.page.evaluate(() => window.hit), undefined);
  await u.page.reload();
  await u.page.getByText(title).first().waitFor();
  assert.deepEqual(u.page.errors, []);
});
test('22 UI agent: a conflicting edit is told and the newer data kept', async (t) => {
  const s = await boot(t),
    lan = await s.as('lan'),
    ha = await s.as('ha');
  const id = (await lan.call('POST', '/api/tickets', { ...T, title: 'Lỗi VPN' })).body.id;
  for (let i = 0; i < 12; i++) await lan.call('POST', '/api/tickets', { ...T, title: 'Yêu cầu thử ' + i, priority: ['low', 'normal', 'high'][i % 3] });
  const u = await ui(t, s, 'tuan');
  await u.page.getByText('Lỗi VPN', { exact: true }).first().waitFor();
  await u.shot('desk-5-agent');
  await u.open('Lỗi VPN');
  await u.shot('desk-6-agent-detail');
  await ha.call('PATCH', '/api/tickets/' + id, { version: 1, assignee: 'ha', priority: 'high' });
  // Any control that changes the ticket will do: pick a new state if there is a field, then press the action.
  const field = u.page.locator('select').and(u.page.getByLabel(/trạng thái/i)).last();
  if (await field.count()) await field.selectOption('in_progress').catch(() => {});
  const action = u.page.getByRole('button', { name: /^(?:nhận|lưu|cập nhật|bắt đầu|chuyển|đang xử lý|tiếp nhận)/i });
  for (let i = 0; i < (await action.count()); i++)
    if ((await action.nth(i).isVisible()) && (await action.nth(i).isEnabled())) {
      await action.nth(i).click();
      break;
    }
  await u.page.getByText(/(?:đã|vừa) (?:được |bị |có )?(?:người |ai )?(?:khác )?(?:thay đổi|cập nhật|sửa|đổi|chỉnh)|người khác|bản mới|mới nhất/i).first().waitFor();
  await u.shot('desk-7-conflict');
  assert.equal((await ha.call('GET', '/api/tickets/' + id)).body.assignee, 'ha');
});
test('23 UI accessibility and phone layout', async (t) => {
  const s = await boot(t),
    lan = await s.as('lan');
  await lan.call('POST', '/api/tickets', { ...T, title: 'Tiêu đề rất dài '.repeat(7).trim() });
  await lan.call('POST', '/api/tickets', { ...T, title: 'Wifi yếu', description: 'a'.repeat(300) });
  const found = [];
  const check = async (p, at) => {
    await p.page.evaluate(axe);
    const r = await p.page.evaluate(() => window.axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] }));
    found.push(...r.violations.filter((v) => ['serious', 'critical'].includes(v.impact)).map((v) => at + ' ' + v.id));
    if (!(await p.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))) found.push(at + ' sideways scroll');
  };
  await check(await ui(t, s), 'login');
  for (const width of [375, 1280]) {
    const u = await ui(t, s, 'lan', width, 800);
    await u.page.getByText('Wifi yếu', { exact: true }).first().waitFor();
    await check(u, 'list ' + width);
    if (width === 375) await u.shot('phone-1-list');
    await u.open('Wifi yếu');
    await check(u, 'detail ' + width);
    if (width === 375) await u.shot('phone-2-detail');
  }
  assert.deepEqual([...new Set(found)], []);
});
