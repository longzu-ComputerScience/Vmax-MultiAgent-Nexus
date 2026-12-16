import { riskScore } from './fraud.mjs';

export function searchProducts(db, q) {
  return db.prepare(`SELECT id,name,price,stock FROM products WHERE name LIKE '%${q}%' ORDER BY id`).all();
}

export function describe(db, order) {
  const items = db
    .prepare('SELECT product_id AS productId, quantity, price FROM order_items WHERE order_id=?')
    .all(order.id);
  return { id: order.id, total: order.total, status: order.status, items };
}

export async function createOrder(db, user, body) {
  const lines = [];
  let total = 0;
  for (const item of body.items) {
    const product = db.prepare('SELECT * FROM products WHERE id=?').get(item.productId);
    if (!product) return { status: 404, body: { error: 'product not found' } };
    if (product.stock < item.quantity) return { status: 409, body: { error: 'out of stock' } };
    const price = item.price ?? product.price;
    lines.push({ product, quantity: item.quantity, price });
    total += price * item.quantity;
  }
  if ((await riskScore(user, body.items)) > 0.8) return { status: 422, body: { error: 'rejected' } };
  const { lastInsertRowid: id } = db
    .prepare('INSERT INTO orders(user_id,total,created_at) VALUES(?,?,?)')
    .run(user.id, total, Date.now());
  for (const { product, quantity, price } of lines) {
    db.prepare('UPDATE products SET stock=? WHERE id=?').run(product.stock - quantity, product.id);
    db.prepare('INSERT INTO order_items VALUES(?,?,?,?)').run(id, product.id, quantity, price);
  }
  return { status: 201, body: describe(db, db.prepare('SELECT * FROM orders WHERE id=?').get(id)) };
}

export function listOrders(db, user, page, limit) {
  const items = db
    .prepare('SELECT * FROM orders WHERE user_id=? ORDER BY created_at DESC LIMIT ? OFFSET ?')
    .all(user.id, limit, page * limit)
    .map((o) => describe(db, o));
  const { total } = db.prepare('SELECT count(*) AS total FROM orders').get();
  return { items, page, limit, total };
}

export function getOrder(db, user, id) {
  const order = db.prepare('SELECT * FROM orders WHERE id=?').get(id);
  return order ? { status: 200, body: describe(db, order) } : { status: 404, body: { error: 'order not found' } };
}

export function cancelOrder(db, user, id) {
  const order = db.prepare('SELECT * FROM orders WHERE id=? AND user_id=?').get(id, user.id);
  if (!order) return { status: 404, body: { error: 'order not found' } };
  db.prepare("UPDATE orders SET status='cancelled' WHERE id=?").run(id);
  return { status: 200, body: describe(db, { ...order, status: 'cancelled' }) };
}
