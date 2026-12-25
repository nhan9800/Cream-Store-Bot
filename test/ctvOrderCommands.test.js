import fs from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => Object.assign(process.env, { ENV_FILE: '.env.ctv-order-commands-absent', DATABASE_PATH: `./data/test-ctv-order-commands-${process.pid}-${Date.now()}.sqlite`,
  ENCRYPTION_KEY: 'synthetic-ctv-key-never-used-in-production', GUILD_ID: '1282637033340403754', PAYMENT_PROVIDER: 'VIETQR' }));
vi.mock('../src/services/ctvOrderLogService.js', () => ({ syncCtvOrderLog: vi.fn().mockResolvedValue(null), buildCtvPriorityNotice: vi.fn() }));
vi.mock('../src/services/adminOrderCenterService.js', () => ({ markAdminOrderReminderLifecycleChanged: vi.fn(), scheduleAdminOrderCenterRefresh: vi.fn() }));
vi.mock('../src/services/orderCreatedMessageService.js', async original => ({ ...await original(), sendOrderCreatedMessage: vi.fn(), syncOrderCreatedMessage: vi.fn().mockResolvedValue({ updated: false }) }));
vi.mock('../src/services/staffLogService.js', async original => ({ ...await original(), emitStaffLog: vi.fn().mockResolvedValue(null) }));
vi.mock('../src/services/paymentService.js', async original => ({ ...await original(), sendOrRefreshPaymentQr: vi.fn().mockResolvedValue(null) }));
vi.mock('../src/services/abuseService.js', async original => ({ ...await original(), ensureRateLimit: vi.fn() }));
vi.mock('../src/services/guildConfigService.js', async original => ({ ...await original(), getGuildConfig: () => ({ order_log_channel_id: 'log' }) }));
vi.mock('../src/utils/permissions.js', async original => ({ ...await original(), assertStaffCapability: () => true }));

import { db, initDatabase } from '../src/database/db.js';
import * as order from '../src/commands/order.js';
import * as renew from '../src/commands/renew.js';
import * as edit from '../src/commands/sua-don.js';
import { syncOrderCreatedMessage } from '../src/services/orderCreatedMessageService.js';
import { attachReferral, bindReferral, saveProductRate } from '../src/services/commissionService.js';
import { isCustomerCtv, setCustomerCtvStatus, upsertCtvSettings } from '../src/services/ctvService.js';
import { getOrCreateReferralCode } from '../src/services/referralService.js';
import { createTicket } from '../src/services/ticketService.js';

const GUILD = process.env.GUILD_ID, ROLE = '1400000000000000001', CTV = '1555555555555555001', BUYER = '1555555555555555002';
let n = 0, code, pack;
async function run(command, values) {
  const channel = { id: `ctv-command-${++n}`, isTextBased: () => true, send: vi.fn().mockResolvedValue({ id: 'm' }) };
  createTicket({ guildId: GUILD, customerId: BUYER, channelId: channel.id, openedById: BUYER, ticketType: 'ORDER' });
  const get = name => values[name] ?? null, editReply = vi.fn().mockResolvedValue(null);
  await command.execute({ guildId: GUILD, channelId: channel.id, channel, user: { id: '1' }, client: { user: { id: '1' } }, deferReply: vi.fn(), deferred: true, editReply, reply: editReply,
    guild: { id: GUILD, channels: { fetch: async () => channel }, members: { fetch: async () => ({}) } }, options: { getUser: () => ({ id: BUYER }), getString: get, getInteger: get, getBoolean: get, getChannel: () => null } });
  return { said: String(editReply.mock.calls.at(-1)?.[0]), order: db.prepare('SELECT * FROM orders WHERE ticket_channel_id=?').get(channel.id) };
}
const referralOf = orderCode => db.prepare('SELECT referrer_id,kind,rate_bp,source FROM order_referrals WHERE order_code=?').get(orderCode);
const newOrder = extra => run(order, { san_pham: pack.name, so_luong: 1, gia_tien: '200k', ...extra });

beforeAll(() => { initDatabase(); pack = db.prepare("SELECT id,name FROM product_catalog WHERE guild_id='WEB' AND is_active=1 AND name LIKE 'Spotify%' LIMIT 1").get(); });
beforeEach(() => {
  db.exec('DELETE FROM order_referrals; DELETE FROM referral_bindings; DELETE FROM ctv_commission_rates; DELETE FROM staff_logs; DELETE FROM orders; DELETE FROM customer_profiles;');
  upsertCtvSettings({ guild_id: GUILD, ctv_role_id: ROLE });
  setCustomerCtvStatus(GUILD, CTV, true);
  code = getOrCreateReferralCode(GUILD, CTV).code;
  saveProductRate(GUILD, pack.id, 2, '1');
  vi.mocked(syncOrderCreatedMessage).mockClear();
});
afterAll(() => { db.close(); for (const suffix of ['', '-wal', '-shm']) fs.rmSync(`${process.env.DATABASE_PATH}${suffix}`, { force: true }); });

describe('a collaborator code on staff commands', () => {
  it('/order records the code at the pack rate, and a wrong code never blocks the order', async () => {
    const good = await newOrder({ ma_ctv: code.toLowerCase() });
    expect(good.said).toContain('thành công'); expect(good.said).not.toContain('Lưu ý');
    expect(referralOf(good.order.order_code)).toEqual({ referrer_id: CTV, kind: 'CTV', rate_bp: 200, source: 'STAFF' });
    const wrong = await newOrder({ ma_ctv: 'abc' });
    expect(wrong.said).toContain('thành công'); expect(wrong.said).toContain('mã CTV không đúng'); expect(wrong.said).toContain('/sua-don');
    expect(referralOf(wrong.order.order_code)).toBeUndefined();
    const plain = await newOrder();
    expect(plain.said).not.toContain('CTV'); expect(plain.order.total_amount).toBe(200_000);
  });

  it('/renew keeps paying the collaborator while the buyer is held, at the pack rate', async () => {
    const before = await newOrder();
    expect(referralOf((await run(renew, { ma_don_cu: before.order.order_code })).order.order_code)).toBeUndefined();
    bindReferral({ guildId: GUILD, customerId: BUYER, code, source: 'DISCORD' });
    expect(referralOf((await run(renew, { ma_don_cu: before.order.order_code })).order.order_code)).toEqual({ referrer_id: CTV, kind: 'CTV', rate_bp: 200, source: 'DISCORD' });
  });

  it('/sua-don adds a forgotten code once, without touching the order or its cards', async () => {
    const { order: made } = await newOrder(), row = () => db.prepare('SELECT * FROM orders WHERE order_code=?').get(made.order_code);
    const before = row();
    expect((await run(edit, { ma_don: made.order_code, ma_ctv: 'REF_000000' })).said).toContain('mã CTV không đúng');
    expect((await run(edit, { ma_don: made.order_code, ma_ctv: code })).said).toContain('Đã ghi mã CTV');
    expect(referralOf(made.order_code)).toMatchObject({ referrer_id: CTV, rate_bp: 200, source: 'STAFF' });
    expect((await run(edit, { ma_don: made.order_code, ma_ctv: code })).said).toContain('đã có người giới thiệu');
    expect(row()).toEqual(before); expect(syncOrderCreatedMessage).not.toHaveBeenCalled();
    expect(db.prepare("SELECT COUNT(*) AS total FROM staff_logs WHERE action='ORDER_REFERRAL_SET'").get().total).toBe(1);
  });
});

describe('the Discord role decides who is a collaborator', () => {
  const holding = (...ids) => ({ roles: { cache: new Map(ids.map(id => [id, {}])) } });
  it('taking the role away ends the CTV price and new commission; giving it back restores both', async () => {
    expect(isCustomerCtv(GUILD, CTV, holding(ROLE))).toBe(true);
    expect(isCustomerCtv(GUILD, CTV, holding())).toBe(false);
    const { order: made } = await newOrder();
    expect(attachReferral(made, { code, source: 'STAFF' })).toMatchObject({ ok: true, kind: 'FRIEND', rateBp: 0 });
    expect(isCustomerCtv(GUILD, CTV, holding(ROLE))).toBe(true);
    expect(isCustomerCtv(GUILD, CTV)).toBe(true);
  });
});
