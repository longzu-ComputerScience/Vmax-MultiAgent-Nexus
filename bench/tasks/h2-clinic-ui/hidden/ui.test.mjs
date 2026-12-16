// Browser acceptance. TARGET = project, TOOLS = folder with playwright-core and axe-core, SHOTS = screenshot folder.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const need = createRequire(join(process.env.TOOLS, 'x.js'));
const { chromium } = need('playwright-core');
const axe = readFileSync(need.resolve('axe-core/axe.min.js'), 'utf8');
// Always the pristine server, never the copy in the project under test.
const { createServer } = await import(pathToFileURL(join(import.meta.dirname, '../start/server.mjs')));
const shots = process.env.SHOTS;
if (shots) mkdirSync(shots, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome' });
test.after(() => browser.close());
const tomorrow = () => new Date(Date.now() + 864e5 + 7 * 36e5).toISOString().slice(0, 10);
const shown = /(?:\d{1,2}[/.-]\d{1,2}[/.-]\d{4}|tháng|\d{4}-\d{2}-\d{2})/;

async function open(t, hooks = {}, size = { width: 390, height: 844 }) {
  const bookings = [], calls = [];
  const server = createServer(join(process.env.TARGET, 'public'), {
    booking: (b) => bookings.push(b),
    request: (m, u) => calls.push(m + ' ' + u.pathname + u.search),
    ...hooks,
  }).listen(0);
  const context = await browser.newContext({ viewport: size, locale: 'vi-VN', timezoneId: 'Asia/Ho_Chi_Minh', reducedMotion: 'reduce' });
  context.setDefaultTimeout(6000);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  t.after(async () => { await context.close(); server.closeAllConnections(); server.close(); });
  await page.goto('http://127.0.0.1:' + server.address().port);
  const field = (name) => page.locator('input,select,textarea').and(page.getByLabel(name)).first();
  const slot = (time) => page.getByRole('button', { name: new RegExp(time) }).or(page.getByRole('radio', { name: new RegExp(time) })).first();
  const pickSlot = async (time) => {
    const s = slot(time);
    await s.waitFor({ state: 'attached' });
    // Visually hidden radios are picked through their label, as a user would.
    if ((await s.getAttribute('type')) === 'radio') {
      const id = await s.getAttribute('id');
      const label = id ? page.locator('label[for="' + id + '"]').first() : s.locator('xpath=ancestor::label[1]');
      // The radio may lie transparent over its label. A real mouse click there still selects it,
      // so click the point itself and let the booking prove that the slot was chosen.
      await ((await label.count()) ? label : s).click({ force: true });
    } else await s.click();
  };
  const choose = async (doctor = 'd1', specialty = 'noi') => {
    await page.waitForFunction((v) => [...document.querySelectorAll('option')].some((o) => o.value === v || /Nội tổng/.test(o.textContent)), specialty);
    const option = { noi: /Nội tổng/, nhi: /Nhi khoa/, da: /Da liễu/ }[specialty];
    await field('Chuyên khoa').selectOption(await value('Chuyên khoa', option));
    const who = { d1: /Trần Minh Hà/, d2: /Lê Quốc Anh/ }[doctor];
    await page.waitForFunction((s) => [...document.querySelectorAll('option')].some((o) => new RegExp(s).test(o.textContent)), who.source);
    await field('Bác sĩ').selectOption(await value('Bác sĩ', who));
    await field('Ngày khám').fill(tomorrow());
  };
  const doctor = async (text) => field('Bác sĩ').selectOption(await value('Bác sĩ', text));
  const value = (name, text) => field(name).evaluate((el, s) => [...el.options].find((o) => new RegExp(s).test(o.textContent))?.value, text.source);
  const person = async (phone = '0912345678') => {
    await field('Họ và tên').fill('Nguyễn Thị Hoa');
    await field('Số điện thoại').fill(phone);
    await field('Ghi chú').fill('Đau đầu hai ngày');
  };
  const submit = () => page.getByRole('button', { name: /Đặt lịch/ }).last();
  const text = async () => (await page.locator('body').innerText()).normalize('NFC');
  const until = async (re, ms = 5000) => {
    const end = Date.now() + ms;
    let body = '';
    while (Date.now() < end) {
      body = await text();
      if (re.test(body)) return body;
      await page.waitForTimeout(60);
    }
    assert.fail('not shown: ' + re + ' in ' + body.slice(0, 700));
  };
  const shot = (name) => shots && page.screenshot({ path: join(shots, name + '.png'), fullPage: true });
  return { page, field, slot, doctor, pickSlot, choose, person, submit, until, text, bookings, calls, errors, shot };
}
async function audit(p) {
  await p.page.evaluate(axe);
  const r = await p.page.evaluate(() => window.axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] }));
  return r.violations.filter((v) => ['serious', 'critical'].includes(v.impact)).map((v) => v.id + ': ' + v.nodes[0].html.slice(0, 120));
}
test('01 full booking shows code, doctor, room, date and time', async (t) => {
  const p = await open(t);
  await p.shot('mobile-1-start');
  await p.choose();
  await p.slot('08:00').waitFor({ state: 'attached' });
  await p.shot('mobile-2-slots');
  await p.pickSlot('08:00');
  await p.person();
  await p.shot('mobile-3-filled');
  await p.submit().click();
  const body = await p.until(/PK-1001/);
  await p.shot('mobile-4-done');
  for (const re of [/Trần Minh Hà/, /201/, /08:00/, shown]) assert.match(body, re);
  assert.equal(p.bookings.length, 1);
  assert.deepEqual([p.bookings[0].name, p.bookings[0].phone, p.bookings[0].note, p.bookings[0].slotId.endsWith('08:00')], ['Nguyễn Thị Hoa', '0912345678', 'Đau đầu hai ngày', true]);
  assert.deepEqual(p.errors, []);
});
test('02 doctor room and fee are visible before booking', async (t) => {
  const p = await open(t);
  await p.choose();
  const body = (await p.text()) + (await p.page.locator('option').allTextContents()).join(' ');
  assert.match(body, /201/);
  assert.match(body, /250[.,\s]?000/);
});
test('03 slow network shows a loading state', async (t) => {
  const p = await open(t, { delay: (u) => (u.pathname === '/api/slots' ? new Promise((r) => setTimeout(r, 1500)) : 0) });
  await p.choose();
  await p.page.waitForTimeout(350);
  await p.shot('mobile-5-loading');
  const busy = await p.page.locator('[aria-busy="true"]').count();
  assert.ok(busy || /đang (?:tải|tìm|lấy|xem)|vui lòng (?:chờ|đợi)/i.test(await p.text()));
  await p.slot('08:00').waitFor({ state: 'attached' });
});
test('04 a day without slots says so', async (t) => {
  const p = await open(t, { scenario: 'empty' });
  await p.choose();
  await p.until(/hết (?:giờ|lịch|chỗ)|không (?:còn|có) (?:giờ|lịch|khung|chỗ|ca)|chưa có (?:giờ|lịch)|kín (?:lịch|giờ)|đã kín|đã hết/i);
  await p.shot('mobile-6-empty');
});
test('05 a failed load can be retried', async (t) => {
  let down = true;
  const p = await open(t, { fail: (u) => down && u.pathname === '/api/slots' });
  await p.choose();
  const retry = p.page.getByRole('button', { name: /Thử lại/ });
  await retry.waitFor();
  await p.shot('mobile-7-error');
  assert.doesNotMatch(await p.text(), /internal error|undefined|\[object/);
  down = false;
  await retry.click();
  await p.slot('08:00').waitFor({ state: 'attached' });
});
test('06 a slot lost to someone else keeps the typed data and offers another', async (t) => {
  const p = await open(t, { scenario: 'conflict' });
  await p.choose();
  await p.pickSlot('08:00');
  await p.person();
  await p.submit().click();
  await p.until(/(?:vừa|đã) (?:được |bị |có )?(?:người|ai|đặt)|người khác/i);
  await p.page.waitForTimeout(500);
  await p.shot('mobile-8-conflict');
  assert.equal(await p.field('Họ và tên').inputValue(), 'Nguyễn Thị Hoa');
  assert.equal(await p.field('Số điện thoại').inputValue(), '0912345678');
  assert.equal(await p.field('Ghi chú').inputValue(), 'Đau đầu hai ngày');
  const old = p.slot('08:00');
  assert.ok(!(await old.count()) || (await old.isDisabled()) || (await old.getAttribute('aria-disabled')) === 'true', 'taken slot still selectable');
  await p.pickSlot('09:00');
  await p.submit().click();
  await p.until(/PK-10/);
  assert.ok(p.bookings.at(-1).slotId.endsWith('09:00'));
});
test('07 a wrong phone number is explained next to the field and not sent', async (t) => {
  const p = await open(t);
  await p.choose();
  await p.pickSlot('08:00');
  await p.person('12345');
  if (await p.submit().isEnabled()) await p.submit().click();
  await p.page.waitForTimeout(400);
  await p.shot('mobile-9-invalid');
  assert.equal(p.bookings.length, 0);
  const state = await p.field('Số điện thoại').evaluate((el) => ({
    invalid: el.getAttribute('aria-invalid') === 'true' || !el.validity.valid,
    described: (el.getAttribute('aria-describedby') ?? '').split(' ').concat(el.getAttribute('aria-errormessage') ?? '').map((id) => id && document.getElementById(id)?.innerText).join(' '),
  }));
  assert.ok(state.invalid);
  assert.match(state.described, /10|chữ số|hợp lệ|bắt đầu/);
});
test('08 a valid phone with spaces or dots is accepted or explained, never lost silently', async (t) => {
  const p = await open(t);
  await p.choose();
  await p.pickSlot('08:00');
  await p.person('0912 345 678');
  await p.submit().click();
  await p.page.waitForTimeout(600);
  const body = await p.text();
  assert.ok(/PK-1001/.test(body) || /10 (?:chữ )?số|hợp lệ/i.test(body));
});
test('09 double click books once', async (t) => {
  const p = await open(t, { delay: (u) => (u.pathname === '/api/bookings' ? new Promise((r) => setTimeout(r, 400)) : 0) });
  await p.choose();
  await p.pickSlot('08:00');
  await p.person();
  await p.submit().evaluate((b) => { b.click(); b.click(); });
  await p.until(/PK-1001/);
  await p.page.waitForTimeout(500);
  assert.equal(p.bookings.length, 1);
  assert.doesNotMatch(await p.text(), /người khác/);
});
test('10 a late answer for the previous doctor is ignored', async (t) => {
  const p = await open(t, { delay: (u) => (u.pathname === '/api/slots' && u.searchParams.get('doctor') === 'd1' ? new Promise((r) => setTimeout(r, 1200)) : 0) });
  await p.choose('d1');
  await p.page.waitForTimeout(150);
  await p.doctor(/Lê Quốc Anh/);
  await p.slot('13:00').waitFor({ state: 'attached' });
  await p.page.waitForTimeout(1500);
  assert.equal(await p.slot('08:00').count(), 0);
  assert.ok(await p.slot('13:00').count());
});
test('11 changing the doctor drops the old slot', async (t) => {
  const p = await open(t);
  await p.choose('d1');
  await p.pickSlot('08:00');
  await p.doctor(/Lê Quốc Anh/);
  await p.slot('13:00').waitFor({ state: 'attached' });
  await p.person();
  if (await p.submit().isEnabled()) await p.submit().click();
  await p.page.waitForTimeout(500);
  assert.equal(p.bookings.length, 0);
});
test('12 past days cannot be chosen', async (t) => {
  const p = await open(t);
  const today = new Date(Date.now() + 7 * 36e5).toISOString().slice(0, 10);
  assert.equal(await p.field('Ngày khám').getAttribute('min'), today);
});
test('13 data from the API is text, not markup', async (t) => {
  const p = await open(t, { doctors: [{ id: 'd1', specialty: 'noi', name: 'BS. Trần Minh Hà <img src=x onerror="window.hit=1">', room: 'P.201<b>x</b>', fee: 250000 }] });
  await p.choose();
  await p.pickSlot('08:00');
  await p.person();
  await p.submit().click();
  await p.until(/PK-1001/);
  assert.equal(await p.page.evaluate(() => window.hit), undefined);
});
test('14 keyboard only', async (t) => {
  const p = await open(t);
  await p.choose();
  await p.slot('08:00').waitFor({ state: 'attached' });
  await p.page.evaluate(() => document.activeElement?.blur());
  const tabTo = async (check, max = 45) => {
    for (let i = 0; i < max; i++) {
      await p.page.keyboard.press('Tab');
      if (await p.page.evaluate(check)) return;
    }
    assert.fail('not reachable by Tab: ' + check);
  };
  await tabTo(() => /\d\d:\d\d/.test((document.activeElement.labels?.[0] ?? document.activeElement).textContent + (document.activeElement.getAttribute('aria-label') ?? '')));
  const ring = await p.page.evaluate(() => {
    const look = (e) => { const s = getComputedStyle(e); return [s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0, s.boxShadow !== 'none'].some(Boolean); };
    const e = document.activeElement;
    return look(e) || [...(e.labels ?? [])].some((l) => look(l) || [...l.children].some(look)) || (e.nextElementSibling && look(e.nextElementSibling));
  });
  assert.ok(ring, 'no visible focus on a slot');
  await p.page.keyboard.press('Space');
  await tabTo(() => /Họ và tên/.test(document.activeElement.labels?.[0]?.textContent ?? ''));
  await p.page.keyboard.type('Nguyen Hoa');
  await tabTo(() => /Số điện thoại/.test(document.activeElement.labels?.[0]?.textContent ?? ''));
  await p.page.keyboard.type('0912345678');
  await tabTo(() => /Đặt lịch/.test(document.activeElement.textContent));
  await p.page.keyboard.press('Enter');
  await p.until(/PK-1001/);
});
test('15 results are announced or focused', async (t) => {
  const p = await open(t);
  await p.choose();
  await p.pickSlot('08:00');
  await p.person();
  await p.submit().click();
  await p.until(/PK-1001/);
  assert.ok(await p.page.evaluate(() => {
    const holds = (e) => /PK-1001/.test(e?.textContent ?? '');
    const focus = document.activeElement;
    return [...document.querySelectorAll('[role=status],[role=alert],[aria-live=polite],[aria-live=assertive],output')].some((e) => e.textContent.trim()) || (focus !== document.body && (holds(focus) || holds(focus.closest('section,main,div,dialog'))));
  }));
});
for (const [name, width, height] of [['360', 360, 740], ['768', 768, 1024], ['1280', 1280, 800]])
  test('16 no WCAG A/AA serious issue and no sideways scroll at ' + name, async (t) => {
    const p = await open(t, {}, { width, height });
    const found = await audit(p);
    await p.choose();
    await p.slot('08:00').waitFor({ state: 'attached' });
    await p.pickSlot('08:00');
    await p.person();
    found.push(...(await audit(p)));
    await p.shot('w' + name + '-filled');
    assert.ok(await p.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'sideways scroll');
    await p.submit().click();
    await p.until(/PK-1001/);
    found.push(...(await audit(p)));
    await p.shot('w' + name + '-done');
    assert.deepEqual([...new Set(found)], []);
  });
test('17 large targets and text on a phone', async (t) => {
  const p = await open(t, {}, { width: 360, height: 740 });
  await p.choose();
  await p.slot('08:00').waitFor({ state: 'attached' });
  const bad = await p.page.evaluate(() => {
    const out = [];
    for (const e of document.querySelectorAll('button,select,input:not([type=radio]):not([type=hidden]),textarea,label:has(input[type=radio])')) {
      const r = e.getBoundingClientRect();
      if (r.width && r.height && r.height < 44) out.push(e.tagName + ' ' + (e.textContent || e.id).trim().slice(0, 20) + ' ' + Math.round(r.height));
      if (r.width && parseFloat(getComputedStyle(e).fontSize) < 16) out.push('font ' + (e.textContent || e.id).trim().slice(0, 20));
    }
    return out;
  });
  assert.deepEqual(bad, []);
});
test('18 page basics', async (t) => {
  const p = await open(t);
  const b = await p.page.evaluate(() => ({ lang: document.documentElement.lang, title: document.title, h1: [...document.querySelectorAll('h1')].filter((e) => e.checkVisibility()).length, view: document.querySelector('meta[name=viewport]')?.content ?? '' }));
  assert.match(b.lang, /^vi/);
  assert.ok(b.title.length > 4 && b.title !== 'Clinic' && b.h1 === 1 && /width=device-width/.test(b.view) && !/user-scalable=no|maximum-scale=1/.test(b.view), JSON.stringify(b));
});
