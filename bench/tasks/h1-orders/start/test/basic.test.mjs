import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.mjs';
import { openDb } from '../src/db.mjs';

test('place and read an order', async (t) => {
  const db = openDb();
  db.exec("INSERT INTO users VALUES(1,'An','an'); INSERT INTO products VALUES(1,'Bàn phím',500000,5)");
  const app = createApp(db).listen(0);
  t.after(() => app.close());
  const base = 'http://127.0.0.1:' + app.address().port;
  const headers = { authorization: 'Bearer an' };
  const created = await fetch(base + '/orders', {
    method: 'POST',
    headers,
    body: JSON.stringify({ items: [{ productId: 1, quantity: 2 }] }),
  });
  assert.equal(created.status, 201);
  const order = await created.json();
  assert.equal(order.total, 1000000);
  assert.equal((await fetch(base + '/orders/' + order.id, { headers })).status, 200);
});
