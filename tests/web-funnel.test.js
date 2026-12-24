import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const original = { ...process.env };
const NOW = Date.parse('2026-12-25T01:00:00+07:00');
let root, db, server, base, record, read, guild, product, other;

const order = (code, { productId = product, paid = 'UNPAID', paidAt = null, web = true, at = '2026-12-24T18:30:00.000Z', guildId = guild } = {}) => {
  db.prepare(`INSERT INTO orders(order_code,guild_id,ticket_id,ticket_channel_id,customer_id,product_id,product_name,status,payment_status,paid_at,created_by_id,order_log_channel_id)
    VALUES (?,?,1,'c','123456789012345678',?,'x','PROCESSING',?,?,'x','log')`).run(code, guildId, productId, paid, paidAt);
  if (web) db.prepare('INSERT INTO checkout_requests VALUES (?,?,?,?,?)').run('123456789012345678', code, 'h', code, at);
};

beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'cenar-funnel-'));
  Object.assign(process.env, { ENV_FILE: path.join(root, 'none'), DATABASE_PATH: path.join(root, 'db.sqlite'), BOT_API_KEY: 'funnel-test', ENCRYPTION_KEY: 'funnel-test-key' });
  const database = await import('../src/database/db.js');
  db = database.db; database.initDatabase();
  ({ recordFunnel: record, readFunnel: read } = await import('../src/services/webFunnel.js'));
  guild = (await import('../src/utils/locale.js')).STORE_ONE_GUILD_ID;
  [product, other] = db.prepare("SELECT id FROM product_catalog WHERE guild_id='WEB' ORDER BY id LIMIT 2").pluck().all();
  db.prepare("INSERT INTO tickets(id,ticket_code,guild_id,channel_id,customer_id,opened_by_id) VALUES (1,'T',?,'c','1','1')").run(guild);
  const app = express(); app.locals.discordClient = { isReady: () => true }; app.use(express.json());
  (await import('../src/services/botApiRoutes.js')).registerBotApiRoutes(app);
  (await import('../src/services/adminApiRoutes.js')).registerAdminRoutes(app);
  server = app.listen(0, '127.0.0.1'); await new Promise((done) => server.once('listening', done));
  base = `http://127.0.0.1:${server.address().port}/api/bot`;
}, 30_000);
beforeEach(() => { for (const t of ['web_funnel_daily', 'checkout_requests', 'orders']) db.prepare(`DELETE FROM ${t}`).run(); });
afterAll(async () => {
  await new Promise((done) => server.close(done));
  db.close(); fs.rmSync(root, { recursive: true, force: true }); process.env = original;
});

describe('website funnel', () => {
  it('adds batches to the Vietnam day and ignores unknown products', () => {
    expect(record(db, [{ step: 'view', product, count: 3 }, { step: 'view', product: 999_999, count: 9 }], NOW)).toBe(1);
    record(db, [{ step: 'view', product, count: 2 }], NOW);
    expect(db.prepare('SELECT * FROM web_funnel_daily').all()).toEqual([{ day: '2026-12-25', product_id: product, step: 'view', hits: 5 }]);
  });

  it('refuses a malformed batch as a whole', () => {
    const ok = { step: 'view', product, count: 1 };
    for (const bad of [null, [], [ok, { ...ok, step: 'paid' }], [{ ...ok, count: 0 }], [{ ...ok, count: 1e9 }], [{ ...ok, product: '1' }], Array(201).fill(ok)]) {
      expect(record(db, bad, NOW)).toBeNull();
    }
    expect(db.prepare('SELECT COUNT(*) FROM web_funnel_daily').pluck().get()).toBe(0);
  });

  it('drops counters older than the retention window', () => {
    record(db, [{ step: 'view', product, count: 1 }], NOW - 200 * 86_400_000);
    record(db, [{ step: 'view', product, count: 1 }], NOW);
    expect(db.prepare('SELECT day FROM web_funnel_daily').pluck().all()).toEqual(['2026-12-25']);
  });

  it('joins counters with website orders only', () => {
    record(db, [{ step: 'view', product, count: 40 }, { step: 'cart', product, count: 8 }, { step: 'view', product: other, count: 50 }], NOW);
    order('CN_1', { paid: 'PAID' });
    order('CN_2');
    order('CN_3', { paid: 'REFUNDED' });
    order('CN_4', { paid: 'PAID', productId: null });
    order('CN_DISCORD', { paid: 'PAID', web: false });
    order('CN_OLD', { paid: 'PAID', at: '2026-10-01T00:00:00.000Z' });
    order('CN_ELSEWHERE', { paid: 'PAID', guildId: 'other-store' });
    const report = read(db, 30, NOW);
    expect(report.total).toEqual({ view: 90, cart: 8, orders: 4, paid: 3 });
    expect(report.since).toBe('2026-12-25');
    expect(report.products.map((p) => p.id)).toEqual([other, product]);
    expect(report.products[1]).toMatchObject({ view: 40, cart: 8, orders: 3, paid: 2 });
    expect(read(db, 1, NOW).total.orders).toBe(4);
  });

  it('needs the website key to write and a staff account to read', async () => {
    const post = (key, body) => fetch(`${base}/funnel`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Bot-Api-Key': key }, body: JSON.stringify(body) });
    const body = { events: [{ step: 'cart', product, count: 1 }] };
    expect((await post('wrong', body)).status).toBe(401);
    expect((await post('funnel-test', { events: 'x' })).status).toBe(400);
    expect(await (await post('funnel-test', body)).json()).toEqual({ ok: true, data: { saved: 1 } });
    expect((await fetch(`${base}/admin/funnel`, { headers: { 'X-Bot-Api-Key': 'funnel-test' } })).status).toBe(401);
  });
});
