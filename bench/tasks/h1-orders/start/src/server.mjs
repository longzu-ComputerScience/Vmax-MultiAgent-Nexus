import { createApp } from './app.mjs';
import { openDb } from './db.mjs';

createApp(openDb(process.env.DB_PATH ?? 'orders.db')).listen(Number(process.env.PORT ?? 3000));
