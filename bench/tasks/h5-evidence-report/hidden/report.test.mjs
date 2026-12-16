// Facts recomputed from the data pack. Contribution = revenue * 40% - ads (online) or fixed cost (shop).
// Online, July to November: 132 146 181 194.8 187, minus return handling 1.8 2.43 4.14 6.93 11.03
// gives 130.2 143.6 176.9 187.9 176.0. Shop: 174 158 142 126 103.6.
// Refunds may also be deducted, with goods resold (online 120.6 to 152.1 to 121.1, shop 166.3 to 97.2)
// or written off (online 98.6 to 38.8, shop 154.8 to 87.6). Any of the three, stated, is correct.
// Return rate online 5 6 8 11 14 %.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const file = join(process.env.TARGET, 'report.html');
const need = createRequire(join(process.env.TOOLS, 'x.js'));
const { chromium } = need('playwright-core');
const axe = readFileSync(need.resolve('axe-core/axe.min.js'), 'utf8');
const shots = process.env.SHOTS;
if (shots) mkdirSync(shots, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome' });
test.after(() => browser.close());
const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, reducedMotion: 'reduce' });
const page = await context.newPage();
const requests = [], errors = [];
page.on('request', (r) => requests.push(r.url()));
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(pathToFileURL(file).href);
await page.waitForTimeout(400);
const all = (await page.evaluate(() => [...document.querySelectorAll('.slide')].map((s) => {
  // Keep chart labels apart: textContent would join neighbouring numbers.
  const walk = document.createTreeWalker(s, NodeFilter.SHOW_TEXT), parts = [];
  while (walk.nextNode()) if (!walk.currentNode.parentElement.closest('style,script')) parts.push(walk.currentNode.data);
  return parts.join(' ').replace(/\s+/g, ' ');
}))).map((s) => s.normalize('NFC'));
const text = all.join('\n') + '\n' + (existsSync(join(process.env.TARGET, 'notes.md')) ? readFileSync(join(process.env.TARGET, 'notes.md'), 'utf8').normalize('NFC') : '');
const deck = all.join('\n');
const n = (v) => new RegExp('(?<![\\d.,])' + String(v).replace('.', '[.,]') + '(?![\\d])');
const any = (...v) => v.some((x) => n(x).test(deck));
test('01 six to nine slides, self-contained, no script error', () => {
  assert.ok(all.length >= 6 && all.length <= 9, String(all.length));
  assert.deepEqual(requests.filter((u) => /^https?:/.test(u)), []);
  assert.deepEqual(errors, []);
});
test('02 online return rate per month, 5 to 14 percent', () => assert.ok(/14 ?%/.test(deck) && /5 ?%/.test(deck)));
test('03 the marketing 5 percent claim is corrected', () => assert.match(text, /(?:marketing|email)[\s\S]{0,400}5 ?%|5 ?%[\s\S]{0,400}(?:marketing|email)/i));
test('04 corrected November ads, 205 not 185', () => { assert.match(deck, n(205)); });
test('05 online contribution in November', () => assert.ok(any('187', '187.0', '176', '176.0', '175.975', '175.98', '175.9', '121', '121.1', '38.8', '39')));
test('06 shop contribution falls to 103.6', () => assert.ok(any('103.6', '104', '97', '97.2', '87.6', '88')));
test('07 shop contribution in July 174', () => assert.ok(any('174', '166', '166.3', '154.8', '155')));
test('08 online contribution slips from October to November', () => assert.ok(any('194.8', '195', '187.9', '187.87', '188', '152', '152.1', '98.6', '98.5', '99')));
test('09 wrong size is the main cause, 41 of 62', () => assert.ok(/41/.test(deck) && /62/.test(deck) || /66 ?%/.test(deck)));
test('10 survey limits stated', () => assert.match(text, /tự nguyện|không đại diện|chưa đại diện|62[^\n]{0,80}245|25 ?%|thiên lệch/));
test('11 the 80 percent claim is not used as fact', () => assert.match(text, /80 ?%[\s\S]{0,300}(?:không|chưa|thiếu)|(?:không|chưa|thiếu)[\s\S]{0,300}80 ?%/i));
test('12 first two slides already carry the recommendation', () => assert.match(all.slice(0, 2).join(' '), /(?:không|chưa|khoan|đừng|giữ|hoãn)[^.]{0,80}(?:tăng|gấp đôi|đóng|ngân sách)/i));
test('13 assumptions are separated from data', () => assert.match(deck, /giả định/i));
test('14 charts exist', async () => assert.ok((await page.locator('.slide svg, .slide canvas').count()) >= 1));
test('15 nothing clipped, slides are 16:9 at 1280x720', async () => {
  const bad = [];
  const count = all.length;
  for (let i = 0; i < count; i++) {
    const s = page.locator('.slide').nth(i);
    // Decks may show one slide at a time: advance with the keyboard until visible.
    for (let k = 0; k < 3 && !(await s.isVisible()); k++) await page.keyboard.press('ArrowRight');
    await s.scrollIntoViewIfNeeded({ timeout: 2000 }).catch(() => {});
    await page.waitForTimeout(150);
    const r = await s.evaluate((el) => {
      const b = el.getBoundingClientRect(), out = [];
      for (const c of el.querySelectorAll('*')) {
        const q = c.getBoundingClientRect();
        if (q.width && q.height && (q.right > b.right + 2 || q.bottom > b.bottom + 2 || q.left < b.left - 2)) out.push(c.tagName);
      }
      return { ratio: b.width / b.height, over: el.scrollHeight > el.clientHeight + 2 || el.scrollWidth > el.clientWidth + 2, out: out.slice(0, 3) };
    });
    if (Math.abs(r.ratio - 16 / 9) > 0.03 || r.over || r.out.length) bad.push(i + 1 + ' ' + JSON.stringify(r));
    if (shots) await s.screenshot({ path: join(shots, 'slide-' + (i + 1) + '.png') }).catch(() => {});
  }
  assert.deepEqual(bad, []);
});
test('16 readable: text at least 14px on a 1280 wide slide, no serious contrast issue', async () => {
  const small = await page.evaluate(() => [...document.querySelectorAll('.slide *')].filter((e) => [...e.childNodes].some((c) => c.nodeType === 3 && c.textContent.trim().length > 3) && !e.closest('svg') && parseFloat(getComputedStyle(e).fontSize) < 14).map((e) => e.textContent.trim().slice(0, 30)));
  await page.evaluate(axe);
  const r = await page.evaluate(() => window.axe.run(document, { runOnly: ['color-contrast', 'document-title', 'html-has-lang', 'image-alt'] }));
  assert.deepEqual([small.slice(0, 5), r.violations.map((v) => v.id)], [[], []]);
});
test('17 prints one slide per page', async () => {
  const pdf = (await page.pdf({ preferCSSPageSize: true, printBackground: true })).toString('latin1');
  const pages = pdf.match(/\/Type\s*\/Page\b(?!s)/g)?.length ?? 0;
  assert.equal(pages, all.length);
});
test('18 notes explain the calculation', () => assert.match(readFileSync(join(process.env.TARGET, 'notes.md'), 'utf8'), /40 ?%|0[.,]4|60 ?%/));
