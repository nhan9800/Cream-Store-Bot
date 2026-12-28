import fs from 'node:fs';
import express from 'express';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

const database = vi.hoisted(() => {
  const filename = './data/test-gemini-pause-' + process.pid + '-' + Date.now() + '.sqlite';
  Object.assign(process.env, {
    ENV_FILE: '.env.pause-test-absent', PAUSED_CATALOG_SERVICES: 'spotify', DATABASE_PATH: filename, WEB_CHECKOUT_ENABLED: 'true',
    BOT_API_KEY: 'gemini-local-test-api-key', GUILD_ID: '1282637033340403754', PAYMENT_PROVIDER: 'VIETQR',
  });
  return filename;
});
import { db, initDatabase } from '../src/database/db.js';
import { registerBotApiRoutes } from '../src/services/botApiRoutes.js';
import { createOrder } from '../src/services/orderService.js';
import { GEMINI_PRO_ANTIGRAVITY_KEYS, isPausedOrder } from '../src/config/geminiProAntigravity202611.js';

const customerId = '1555555555555555555';
let server, url;
const headers = { 'x-bot-api-key': process.env.BOT_API_KEY, 'x-discord-id': customerId,
  'x-user-id': 'paused-user', 'x-user-role': 'member', 'content-type': 'application/json' };
beforeAll(async () => {
  initDatabase();
  db.prepare("INSERT INTO web_users (id,email,discord_id,role) VALUES ('paused-user','paused@example.com',?,'member')").run(customerId);
  const app = express();
  app.use(express.json());
  registerBotApiRoutes(app);
  server = await new Promise(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  url = 'http://127.0.0.1:' + server.address().port + '/api/bot';
});
afterAll(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  db.close();
  for (const ext of ['', '-shm', '-wal']) fs.rmSync(database + ext, { force: true });
});

it('blocks stale checkout with PAUSED_CATALOG_SERVICES=spotify', async () => {
  const item = db.prepare("SELECT id, price FROM product_catalog WHERE product_key = 'spotify-premium-13-months' AND is_active = 1").get();
  const response = await fetch(url + '/web-orders', { method: 'POST',
    headers: { ...headers, 'x-idempotency-key': 'spotify_paused_request_' + item.id },
    body: JSON.stringify({ items: [{ id: String(item.id), quantity: 1, expected_price: item.price }],
      paymentProvider: 'WALLET', contact: 'local test' }) });
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({ ok: false, code: 'PRODUCT_TEMPORARILY_PAUSED' });
});

it('keeps both plans visible and prevents stale web, Discord and staff orders', async () => {
  const { data } = await (await fetch(url + '/products', { headers })).json();
  const query = db.prepare('SELECT * FROM product_catalog WHERE product_key = ? AND is_active = 1');
  const orderCount = () => db.prepare('SELECT count(*) AS n FROM orders').get().n;
  const before = orderCount();
  expect(data.filter(row => row.sale_paused)).toHaveLength(2);
  expect(data.some(row => row.is_active === 1 && row.price > 0)).toBe(true);
  for (const key of GEMINI_PRO_ANTIGRAVITY_KEYS) {
    const item = query.get(key);
    const detail = await (await fetch(url + '/products/' + item.id, { headers })).json();
    expect(detail.data).toMatchObject({ product_key: key, is_active: 0, price: 0, sale_paused: true });
    const response = await fetch(url + '/web-orders', { method: 'POST',
      headers: { ...headers, 'x-idempotency-key': 'gemini_paused_request_' + item.id },
      body: JSON.stringify({ items: [{ id: String(item.id), quantity: 1, expected_price: item.price }],
        paymentProvider: 'WALLET', contact: 'local test' }) });
    expect(await response.json()).toMatchObject({ ok: false, code: 'PRODUCT_PAUSED' });
    expect(response.status).toBe(409);
    for (const [productId, productName] of [[item.id, item.name], [null, 'gemini' + item.duration_months + 'm']]) {
      expect(() => createOrder({ guildId: process.env.GUILD_ID, customerId, productId, productName,
        totalAmount: item.price, quantity: 1, durationMonths: item.duration_months })).toThrow('tạm ngưng bán');
    }
    expect(query.get(key)).toEqual(item);
  }
  expect(isPausedOrder(null, 'Spotify Individual')).toBe(false);
  expect(orderCount()).toBe(before);
});
