import fs from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => Object.assign(process.env, { ENV_FILE: '.env.day-pack-absent', DATABASE_PATH: `./data/test-day-pack-${process.pid}-${Date.now()}.sqlite`,
  ENCRYPTION_KEY: 'synthetic-day-pack-key-never-used-in-production' }));
vi.mock('../src/services/ctvOrderLogService.js', () => ({ syncCtvOrderLog: vi.fn().mockResolvedValue(null), buildCtvPriorityNotice: vi.fn() }));
vi.mock('../src/services/adminOrderCenterService.js', () => ({ markAdminOrderReminderLifecycleChanged: vi.fn(), scheduleAdminOrderCenterRefresh: vi.fn() }));
vi.mock('../src/services/orderCreatedMessageService.js', async original => ({ ...await original(), sendOrderCreatedMessage: vi.fn() }));
vi.mock('../src/services/staffLogService.js', async original => ({ ...await original(), emitStaffLog: vi.fn() }));
vi.mock('../src/services/abuseService.js', async original => ({ ...await original(), ensureRateLimit: vi.fn() }));
vi.mock('../src/services/guildConfigService.js', async original => ({ ...await original(), getGuildConfig: () => ({ order_log_channel_id: 'log' }) }));

import { db, initDatabase } from '../src/database/db.js';
import * as order from '../src/commands/order.js';
import * as oder from '../src/commands/oder.js';
import * as renew from '../src/commands/renew.js';
import { markOrderCompleted } from '../src/services/orderService.js';
import { createTicket } from '../src/services/ticketService.js';
import { typedProductDays } from '../src/utils/aiProductFacts.js';
import { STORE_ONE_GUILD_ID } from '../src/utils/locale.js';

const WEEK = 'CapCut Pro 7 Ngày (2 Thiết Bị - Cấp Acc)', customer = { id: '1555555555555555555' };
let n = 0;
async function run(command, values) {
  const channel = { id: `day-pack-${++n}`, isTextBased: () => true, send: vi.fn().mockResolvedValue({ id: 'm' }) };
  createTicket({ guildId: STORE_ONE_GUILD_ID, customerId: customer.id, channelId: channel.id, openedById: customer.id, ticketType: 'ORDER' });
  const get = name => values[name] ?? null;
  const editReply = vi.fn().mockResolvedValue(null);
  await command.execute({ guildId: STORE_ONE_GUILD_ID, channelId: channel.id, channel, user: { id: '1' }, client: { user: { id: '1' } }, deferReply: vi.fn(), deferred: true, editReply, reply: editReply, followUp: vi.fn(),
    guild: { id: STORE_ONE_GUILD_ID, channels: { fetch: async () => channel } },
    options: { getUser: () => customer, getString: get, getInteger: get, getChannel: () => null } });
  const row = db.prepare('SELECT * FROM orders WHERE ticket_channel_id=?').get(channel.id);
  expect(row, JSON.stringify(editReply.mock.calls)).toBeTruthy();
  return row;
}
const days = row => (Date.parse(row.expiry_at) - Date.parse(row.completed_at)) / 86400_000;

beforeAll(() => { initDatabase(); });
afterAll(() => {
  db.close();
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(`${process.env.DATABASE_PATH}${suffix}`, { force: true });
});

describe.each([['/order', order], ['/oder', oder]])('%s', (_, command) => {
  it('gives a seven-day pack seven days when staff choose no length', async () => {
    const row = await run(command, { san_pham: WEEK, so_luong: 1 });
    expect(row).toMatchObject({ duration_months: 0, duration_days: 7 });
    expect(days(markOrderCompleted(row.order_code, '1'))).toBeCloseTo(7, 3);
  });
  it('keeps the length staff choose, and the months of every other pack', async () => {
    expect(await run(command, { san_pham: WEEK, so_luong: 1, so_thang: 2 })).toMatchObject({ duration_months: 2, duration_days: null });
    expect(await run(command, { san_pham: WEEK, so_luong: 1, so_ngay: 14 })).toMatchObject({ duration_months: 0, duration_days: 14 });
    const long = db.prepare("SELECT name,duration_months AS months FROM product_catalog WHERE guild_id='WEB' AND is_active=1 AND name LIKE 'CapCut%12 Tháng%'").get();
    expect(await run(command, { san_pham: long.name, so_luong: 1 })).toMatchObject({ duration_months: 12, duration_days: null });
  });
  it('reads the short names staff type', async () => {
    const row = await run(command, { san_pham: '<:capcut:1481152550521536615> x1 cc7d', so_luong: 1 });
    expect(row).toMatchObject({ duration_months: 0, duration_days: 7 });
    expect(days(markOrderCompleted(row.order_code, '1'))).toBeCloseTo(7, 3);
    expect(await run(command, { san_pham: 'capcut7ngay', so_luong: 1 })).toMatchObject({ duration_months: 0, duration_days: 7 });
    expect(await run(command, { san_pham: 'cc7d', so_luong: 1, so_thang: 1 })).toMatchObject({ duration_months: 1, duration_days: null });
    expect(await run(command, { san_pham: 'cc1m', so_luong: 1 })).toMatchObject({ duration_months: 1, duration_days: null });
  });
  it('reads a name typed by hand, but not a delivery or mail note in it', async () => {
    expect(await run(command, { san_pham: 'capcut pro 7 ngày', so_luong: 1 })).toMatchObject({ duration_months: 0, duration_days: 7 });
    for (const san_pham of ['Nitro 1 tháng (giữ mail 7 ngày)', 'Bot riêng, giao trong 3 ngày', 'Netflix']) {
      expect(await run(command, { san_pham, so_luong: 1 }), san_pham).toMatchObject({ duration_months: 1, duration_days: null });
    }
  });
});

it('reads short day names and leaves look-alikes alone', () => {
  const read = name => typedProductDays({ name });
  for (const name of ['cc7d', 'CC7D', 'cc 7d', 'capcut 7d', 'capcut-7d', 'capcut7ngay', 'capcut7ngày', 'cc7 ngày', 'cc7day', 'cc7days x2', '2 cc7d', 'cc7d bh3d', 'capcut 7 ngày']) expect(read(name), name).toBe(7);
  expect([read('netflix 30d'), read('vpn3ngay'), read('yt1d')]).toEqual([30, 3, 1]);
  for (const name of ['cc1m', 'cc6m', 'Spline 3D', 'Live2D', 'cinema4d', 'capcut 50.000đ', 'capcut 50.000d', 'capcut 55đ', 'cc1m bh7d', 'cc1m 7d', 'netflix 1 tháng giữ mail 7d',
    'nitro bh 7d', 'giao 3-7d', 'capcut 3-7d', 'capcut 3 đến 7ngày', 'cc7d 14d', 'cc0d', 'cc7d vĩnh viễn', '<:cc_7d:1481152550521536615> capcut', 'capcut', '', 'support 24/7d']) expect(read(name), name).toBe(null);
});

it('/renew reads the real length of a day pack that an older order stored as one month', async () => {
  const old = await run(order, { san_pham: WEEK, so_luong: 1, so_thang: 1 });
  expect(old).toMatchObject({ duration_months: 1, duration_days: null });
  expect(await run(renew, { ma_don_cu: old.order_code })).toMatchObject({ duration_months: 0, duration_days: 7 });
  expect(await run(renew, { ma_don_cu: old.order_code, so_thang: 3 })).toMatchObject({ duration_months: 3, duration_days: null });
  expect(db.prepare('SELECT * FROM orders WHERE order_code=?').get(old.order_code)).toEqual(old);
  const short = await run(order, { san_pham: 'cc7d', so_luong: 1, so_thang: 1 });
  expect(await run(renew, { ma_don_cu: short.order_code })).toMatchObject({ duration_months: 0, duration_days: 7 });
});
