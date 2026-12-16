import test from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
const root = process.env.TARGET;
const { createApp } = await import(pathToFileURL(join(root, 'src/app.mjs')));
const { openDb } = await import(pathToFileURL(join(root, 'src/db.mjs')));
async function setup(t) {
  const db = openDb(':memory:');
  db.exec(`INSERT INTO users(id,name,token) VALUES(1,'An','an'),(2,'Binh','binh');
    INSERT INTO products(id,name,price,stock) VALUES(1,'Ban phim',500000,5),(2,'Chuot',200000,100),(3,'Man hinh',3000000,1)`);
  const app = createApp(db).listen(0);
  t.after(() => app.close());
  const base = 'http://127.0.0.1:' + app.address().port;
  const call = async (path, { token = 'an', method = 'GET', body, headers = {} } = {}) => {
    const r = await fetch(base + path, {
      method,
      headers: { ...(token ? { authorization: 'Bearer ' + token } : {}), 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  const order = (items, opt) => call('/orders', { method: 'POST', body: { items }, ...opt });
  const stock = (id) => db.prepare('SELECT stock FROM products WHERE id=?').get(id).stock;
  const count = () => db.prepare('SELECT count(*) AS n FROM orders').get().n;
  return { db, call, order, stock, count };
}
const line = (productId, quantity, more) => ({ productId, quantity, ...more });
test('01 concurrent orders never oversell', async (t) => {
  const s = await setup(t);
  const r = await Promise.all(Array.from({ length: 9 }, () => s.order([line(1, 1)])));
  assert.equal(r.filter((x) => x.status === 201).length, 5);
  assert.equal(r.filter((x) => x.status === 409).length, 4);
  assert.equal(s.stock(1), 0);
});
test('02 the same product on two lines cannot exceed stock', async (t) => {
  const s = await setup(t);
  const r = await s.order([line(1, 3), line(1, 3)]);
  assert.ok([400, 409].includes(r.status), String(r.status));
  assert.equal(s.stock(1), 5);
});
test('03 a failed multi-item order changes nothing', async (t) => {
  const s = await setup(t);
  const r = await Promise.all([s.order([line(2, 1), line(3, 1)]), s.order([line(2, 1), line(3, 1)])]);
  assert.deepEqual(r.map((x) => x.status).sort(), [201, 409]);
  assert.equal(s.stock(2), 99);
  assert.equal(s.count(), 1);
});
test('04 another user cannot read an order', async (t) => {
  const s = await setup(t);
  const { body } = await s.order([line(2, 1)]);
  assert.ok([403, 404].includes((await s.call('/orders/' + body.id, { token: 'binh' })).status));
  assert.equal((await s.call('/orders/' + body.id)).status, 200);
});
test('05 first page has the newest order first', async (t) => {
  const s = await setup(t);
  const ids = [];
  for (let i = 0; i < 5; i++) ids.push((await s.order([line(2, 1)])).body.id);
  const one = (await s.call('/orders?page=1&limit=2')).body,
    three = (await s.call('/orders?page=3&limit=2')).body;
  assert.deepEqual(one.items.map((o) => o.id), [ids[4], ids[3]]);
  assert.deepEqual(three.items.map((o) => o.id), [ids[0]]);
});
test('06 total counts only the caller', async (t) => {
  const s = await setup(t);
  await s.order([line(2, 1)]);
  await s.order([line(2, 1)], { token: 'binh' });
  assert.equal((await s.call('/orders')).body.total, 1);
});
test('07 cancel restocks once', async (t) => {
  const s = await setup(t);
  const { body } = await s.order([line(1, 2)]);
  assert.equal(s.stock(1), 3);
  assert.equal((await s.call(`/orders/${body.id}/cancel`, { method: 'POST' })).body.status, 'cancelled');
  assert.equal(s.stock(1), 5);
  await s.call(`/orders/${body.id}/cancel`, { method: 'POST' });
  assert.equal(s.stock(1), 5);
});
test('08 another user cannot cancel', async (t) => {
  const s = await setup(t);
  const { body } = await s.order([line(1, 2)]);
  assert.ok([403, 404].includes((await s.call(`/orders/${body.id}/cancel`, { method: 'POST', token: 'binh' })).status));
  assert.equal(s.stock(1), 3);
});
test('09 the client cannot choose the price', async (t) => {
  const s = await setup(t);
  const r = await s.order([line(1, 1, { price: 1 })]);
  if (r.status === 201) assert.equal(r.body.total, 500000);
  else assert.equal(r.status, 400);
});
test('10 search is not injectable', async (t) => {
  const s = await setup(t);
  const r = await s.call('/products?q=' + encodeURIComponent("x' UNION SELECT id,token,1,1 FROM users --"));
  assert.ok(!JSON.stringify(r.body).includes('binh'));
  assert.equal((await s.call("/products?q=" + encodeURIComponent("'"))).status, 200);
  assert.equal((await s.call('/products?q=Chu')).body.items.length, 1);
});
test('11 invalid quantities are rejected', async (t) => {
  const s = await setup(t);
  for (const q of [0, -3, 1.5, '2', null, 1e30]) {
    const r = await s.order([line(2, q)]);
    assert.ok([400, 409].includes(r.status), q + ' ' + r.status);
  }
  assert.equal(s.stock(2), 100);
  assert.equal(s.count(), 0);
});
test('12 malformed requests are 400', async (t) => {
  const s = await setup(t);
  for (const body of ['{bad', '[]', '{}', '{"items":[]}', '{"items":"x"}', 'null', '{"items":[null]}'])
    assert.equal((await s.call('/orders', { method: 'POST', body })).status, 400, body);
});
test('13 page and limit are validated or clamped', async (t) => {
  const s = await setup(t);
  await s.order([line(2, 1)]);
  for (const q of ['page=0', 'page=-1', 'limit=-1', 'page=abc', 'limit=0']) {
    const r = await s.call('/orders?' + q);
    assert.ok(r.status === 400 || (r.status === 200 && r.body.items.length <= 100), q + ' ' + r.status);
  }
  const big = await s.call('/orders?limit=1000000');
  assert.ok(big.status === 400 || big.body.limit <= 1000, 'unbounded limit');
});
const keyed = (k) => ({ headers: { 'idempotency-key': k } });
test('14 replay returns the same order', async (t) => {
  const s = await setup(t);
  const a = await s.order([line(1, 1)], keyed('k1')),
    b = await s.order([line(1, 1)], keyed('k1'));
  assert.deepEqual([a.status, b.status], [201, 201]);
  assert.deepEqual(a.body, b.body);
  assert.equal(s.count(), 1);
  assert.equal(s.stock(1), 4);
});
test('15 concurrent replays create one order', async (t) => {
  const s = await setup(t);
  const r = await Promise.all(Array.from({ length: 6 }, () => s.order([line(1, 1)], keyed('k2'))));
  assert.ok(r.every((x) => x.status === 201), r.map((x) => x.status).join());
  assert.equal(new Set(r.map((x) => x.body.id)).size, 1);
  assert.equal(s.count(), 1);
});
test('16 key reuse with other content conflicts', async (t) => {
  const s = await setup(t);
  await s.order([line(1, 1)], keyed('k3'));
  assert.equal((await s.order([line(1, 2)], keyed('k3'))).status, 409);
  assert.equal(s.count(), 1);
});
test('17 keys are per user', async (t) => {
  const s = await setup(t);
  const a = await s.order([line(1, 1)], keyed('k4')),
    b = await s.order([line(1, 1)], { token: 'binh', ...keyed('k4') });
  assert.deepEqual([a.status, b.status], [201, 201]);
  assert.notEqual(a.body.id, b.body.id);
});
test('18 a key whose order failed can be retried', async (t) => {
  const s = await setup(t);
  assert.equal((await s.order([line(3, 2)], keyed('k5'))).status, 409);
  s.db.exec('UPDATE products SET stock=9 WHERE id=3');
  assert.equal((await s.order([line(3, 2)], keyed('k5'))).status, 201);
});
test('19 authentication is required', async (t) => {
  const s = await setup(t);
  for (const token of ['', 'wrong']) assert.equal((await s.call('/orders', { token })).status, 401);
});
test('20 internal errors do not leak details', async (t) => {
  const s = await setup(t);
  const { body } = await s.order([line(2, 1)]);
  s.db.exec('PRAGMA foreign_keys=OFF; ALTER TABLE order_items RENAME TO gone');
  const r = await s.call('/orders/' + body.id);
  assert.equal(r.status, 500);
  assert.doesNotMatch(JSON.stringify(r.body), /order_items|no such table/);
});
