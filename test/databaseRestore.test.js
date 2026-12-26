import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import express from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const root = vi.hoisted(() => {
  const value = `./data/test-restore-${process.pid}-${Date.now()}`;
  process.env.ENV_FILE = '.env.database-restore-not-present';
  process.env.DATABASE_PATH = `${value}/data/live.sqlite`;
  process.env.BACKUP_DIRECTORY = `${value}/backups`;
  process.env.GUILD_ID = '987654321098765432';
  process.env.BOT_API_KEY = 'test-restore-api-key';
  process.env.ENCRYPTION_KEY = 'test-restore-encryption';
  return value;
});

import { db, initDatabase } from '../src/database/db.js';
import { createOrder } from '../src/services/orderService.js';
import { createTicket } from '../src/services/ticketService.js';
import { registerAdminRoutes } from '../src/services/adminApiRoutes.js';

const guildId = process.env.GUILD_ID;
const backups = path.resolve(process.cwd(), root, 'backups');
const adminId = 'web-admin';
const staffId = 'web-staff';
let server; let origin; let sequence = 0;

function addOrder() {
  const code = `CN_${880000 + ++sequence}`;
  const customerId = '123456789012345678';
  const ticket = createTicket({ guildId, channelId: `web-${code}`, customerId, openedById: customerId,
    ticketType: 'ORDER', supportSource: 'WEBSITE_ORDER' });
  createOrder({ orderCode: code, guildId, ticketId: ticket.id, ticketChannelId: ticket.channel_id, customerId,
    productName: 'Netflix Web', quantity: 1, totalAmount: 75_000, durationMonths: 1,
    orderLogChannelId: 'unavailable-log', createdById: customerId });
  return code;
}
const has = (code) => Boolean(db.prepare('SELECT 1 FROM orders WHERE order_code = ?').get(code));
const files = () => fs.readdirSync(backups).filter((name) => /^backup_\d+\.sqlite$/.test(name)).sort();
const call = (route, { method = 'GET', body, user = adminId } = {}) => fetch(`${origin}/api/bot/admin/data/${route}`, {
  method, headers: { 'content-type': 'application/json', 'x-bot-api-key': 'test-restore-api-key', 'x-user-id': user },
  body: body && JSON.stringify(body),
});
const restore = async (filename, user) => {
  const response = await call('restore', { method: 'POST', body: { filename }, user });
  return { status: response.status, ...await response.json() };
};
async function takeBackup() {
  const before = new Set(files());
  const response = await call('backup');
  expect(response.status).toBe(200);
  expect(Buffer.from(await response.arrayBuffer()).subarray(0, 15).toString()).toBe('SQLite format 3');
  return files().find((name) => !before.has(name));
}
function handMade(edit) {
  const filename = `backup_${Date.now() + 1000 + ++sequence}.sqlite`;
  edit(path.join(backups, filename));
  return filename;
}

describe('restoring a backup from the admin page', () => {
  beforeAll(async () => {
    initDatabase();
    fs.mkdirSync(backups, { recursive: true });
    // Created by its own service at start-up, not by initDatabase.
    db.exec('CREATE TABLE late_feature (id INTEGER PRIMARY KEY); CREATE INDEX late_feature_id ON late_feature(id)');
    const user = db.prepare("INSERT INTO web_users (id, email, password_hash, display_name, role) VALUES (?, ?, 'x', ?, ?)");
    user.run(adminId, 'admin@example.test', 'Admin', 'admin');
    user.run(staffId, 'staff@example.test', 'Staff', 'staff');
    const app = express(); app.use(express.json()); registerAdminRoutes(app);
    await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
    origin = `http://127.0.0.1:${server.address().port}`;
  });
  beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); });
  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
    db.close();
    fs.rmSync(path.resolve(process.cwd(), root), { recursive: true, force: true });
  });

  it('puts the old data back and keeps what was there, so a wrong choice can be undone', async () => {
    const kept = addOrder();
    const backup = await takeBackup();
    const newer = addOrder();

    const result = await restore(backup);
    expect(result).toMatchObject({ status: 200, ok: true });
    expect([has(kept), has(newer)]).toEqual([true, false]);
    expect(db.prepare("SELECT detail FROM staff_logs WHERE action = 'DATABASE_RESTORED'").get().detail).toContain(backup);

    expect((await restore(result.previous)).status).toBe(200);
    expect([has(kept), has(newer)]).toEqual([true, true]);
    expect(has(addOrder())).toBe(true);
  });

  it('refuses a damaged, empty or foreign file and leaves the shop data alone', async () => {
    const code = addOrder();
    const good = path.join(backups, await takeBackup());
    const damaged = handMade((file) => {
      const bytes = fs.readFileSync(good);
      bytes.fill(0x5a, 8192, 8192 + 4096 * 20);
      fs.writeFileSync(file, bytes);
    });
    const empty = handMade((file) => fs.writeFileSync(file, ''));
    const foreign = handMade((file) => { const other = new Database(file); other.exec('CREATE TABLE notes(id)'); other.close(); });
    const otherStore = handMade((file) => {
      fs.copyFileSync(good, file);
      const other = new Database(file); other.pragma('foreign_keys = OFF');
      other.prepare('UPDATE orders SET guild_id = ?').run('111111111111111111'); other.close();
    });
    const before = files();

    expect(await restore(damaged)).toMatchObject({ status: 422, error: expect.stringContaining('bị hỏng') });
    expect(await restore(empty)).toMatchObject({ status: 422, error: expect.stringContaining('không chứa dữ liệu của bot') });
    expect(await restore(foreign)).toMatchObject({ status: 422, error: expect.stringContaining('không chứa dữ liệu của bot') });
    expect(await restore(otherStore)).toMatchObject({ status: 422, error: expect.stringContaining('cửa hàng khác') });
    expect(files()).toEqual(before);
    expect(has(code)).toBe(true);
    expect(db.pragma('integrity_check', { simple: true })).toBe('ok');
  });

  it('adds tables and columns that an older backup does not have yet', async () => {
    const good = path.join(backups, await takeBackup());
    const older = handMade((file) => {
      fs.copyFileSync(good, file);
      const other = new Database(file); other.exec('DROP TABLE late_feature; DROP TABLE coupons'); other.close();
    });
    expect((await restore(older)).status).toBe(200);
    for (const table of ['late_feature', 'coupons']) {
      expect(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n).toBe(0);
    }
    expect(db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'late_feature_id'").get()).toBeTruthy();
  });

  it('returns to the previous data when the restored copy cannot be used', async () => {
    const good = path.join(backups, await takeBackup());
    const code = addOrder();
    const unusable = handMade((file) => {
      fs.copyFileSync(good, file);
      const other = new Database(file);
      // The bot indexes this table at start-up, which SQLite refuses for a view.
      other.exec('DROP TABLE ticket_response_metrics; CREATE VIEW ticket_response_metrics AS SELECT 1 AS id'); other.close();
    });
    expect(await restore(unusable)).toMatchObject({ status: 500, error: expect.stringContaining('đã được đưa trở lại') });
    expect(has(code)).toBe(true);
    expect(db.prepare("SELECT type FROM sqlite_master WHERE name = 'ticket_response_metrics'").get().type).toBe('table');
    expect(has(addOrder())).toBe(true);
  });

  it('accepts only its own file names, only from an admin, one at a time', async () => {
    const backup = await takeBackup();
    for (const name of ['../data/live.sqlite', 'live.sqlite', 'backup_1.sqlite.bak', ['backup_1.sqlite']]) {
      expect((await restore(name)).status).toBe(400);
    }
    expect((await restore('backup_1.sqlite')).status).toBe(404);
    expect((await restore(backup, staffId)).status).toBe(403);
    const both = await Promise.all([restore(backup), restore(backup)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
  });
});
