import { createServer } from 'node:http';
import { cancelOrder, createOrder, getOrder, listOrders, searchProducts } from './orders.mjs';

async function readJson(req) {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  return JSON.parse(raw);
}

export function createApp(db) {
  return createServer(async (req, res) => {
    const send = ({ status, body }) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    try {
      const url = new URL(req.url, 'http://local');
      if (req.method === 'GET' && url.pathname === '/products')
        return send({ status: 200, body: { items: searchProducts(db, url.searchParams.get('q') ?? '') } });

      const token = (req.headers.authorization ?? '').replace('Bearer ', '');
      const user = db.prepare('SELECT * FROM users WHERE token=?').get(token);
      if (!user) return send({ status: 401, body: { error: 'unauthorized' } });

      if (url.pathname === '/orders' && req.method === 'POST')
        return send(await createOrder(db, user, await readJson(req)));
      if (url.pathname === '/orders' && req.method === 'GET') {
        const page = Number(url.searchParams.get('page') ?? 1);
        const limit = Number(url.searchParams.get('limit') ?? 20);
        return send({ status: 200, body: listOrders(db, user, page, limit) });
      }
      const match = /^\/orders\/(\d+)(\/cancel)?$/.exec(url.pathname);
      if (match && req.method === 'GET' && !match[2]) return send(getOrder(db, user, Number(match[1])));
      if (match && req.method === 'POST' && match[2]) return send(cancelOrder(db, user, Number(match[1])));
      send({ status: 404, body: { error: 'not found' } });
    } catch (e) {
      send({ status: 500, body: { error: e.message } });
    }
  });
}
