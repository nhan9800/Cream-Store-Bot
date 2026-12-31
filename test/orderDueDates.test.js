import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { MessageFlags, PermissionFlagsBits as P } from 'discord.js';

vi.hoisted(() => Object.assign(process.env, { ENV_FILE: '.env.order-due-test',
  DATABASE_PATH: `./data/test-order-due-${process.pid}.sqlite`, ENCRYPTION_KEY: 'order-due-test-only' }));
import fs from 'node:fs';
import { db, initDatabase } from '../src/database/db.js';
import { execute } from '../src/commands/hen-giao.js';
import { dailyMessage } from '../src/services/dailyOperations.js';
import { lateOrders } from '../src/services/lateOrders.js';
import { sendPaymentConfirmedFlow } from '../src/services/notificationService.js';
import { getOrderByCode } from '../src/services/orderService.js';
import { getOrderProgress } from '../src/services/orderProgressService.js';
import { buildDueOverview, buildDueWarning, hoursText } from '../src/services/orderDueCards.js';
import { deliverySpeed, dueGroup, dueOf, dueOrders, dueTotals, moveDue, promisedTime, promiseFor, promiseOrders, readDueHours, saveDueHours,
  takeWarnings } from '../src/services/orderDueDates.js';
import { dueRunner } from '../src/services/orderDueRunner.js';
import { STORE_ONE_REMINDER_CHANNEL_ID } from '../src/services/reminderRoutingService.js';
import { buildPaymentSuccessEmbed } from '../src/utils/embeds.js';

const shop = '1282637033340403754', global = '1070676180103086132', buyer = '223456789012345678', HOUR = 3600000, DAY = 24 * HOUR;
const vn = text => Date.parse(`${text}:00+07:00`);
const now = vn('2027-01-05T10:00');
const permit = value => ({ has: () => value });
const allow = (id, type = 1) => ({ id, type, allow: permit(true) });
const text = payload => JSON.stringify(payload.components.map(c => c.toJSON?.() ?? c));
let ticketId = 0, channels;

function order(code, { paid = now, product = 'Nitro 1 tháng', status = 'PROCESSING', payment = 'PAID', store = shop, mode = 'MANUAL', delivered = null } = {}) {
  const channel = `32345678901234${String(++ticketId).padStart(4, '0')}`, iso = ms => ms && new Date(ms).toISOString();
  db.prepare(`INSERT INTO tickets (id,ticket_code,guild_id,channel_id,customer_id,opened_by_id,ticket_type,status,related_order_code)
    VALUES (?,?,?,?,?,?,'ORDER','OPEN',?)`).run(ticketId, `T_${ticketId}`, store, channel, buyer, buyer, code);
  db.prepare(`INSERT INTO orders (order_code,guild_id,ticket_id,ticket_channel_id,customer_id,product_name,total_amount,amount_paid,
    payment_status,status,order_log_channel_id,created_by_id,created_at,paid_at,delivered_at,completed_at,fulfillment_mode)
    VALUES (?,?,?,?,?,?,250000,250000,?,?,'log','staff',?,?,?,?,?)`)
    .run(code, store, ticketId, channel, buyer, product, payment, status, iso(paid), iso(paid), iso(delivered), status === 'COMPLETED' ? iso(delivered) : null, mode);
  channels.set(channel, { id: channel, guildId: shop, type: 0, isTextBased: () => true, send: vi.fn().mockResolvedValue({ id: `m_${code}` }),
    permissionsFor: target => permit(target.id !== shop), permissionOverwrites: { cache: new Map([[buyer, allow(buyer)]]) } });
  return channels.get(channel);
}
const enable = (hours, at = now - DAY) => saveDueHours(db, hours, at);

beforeAll(() => initDatabase());
beforeEach(() => {
  db.exec("DELETE FROM order_due_dates; DELETE FROM late_order_choices; DELETE FROM orders; DELETE FROM tickets; DELETE FROM staff_logs; DELETE FROM system_settings WHERE key='order-due-hours'");
  channels = new Map();
});
afterAll(() => {
  db.close();
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(process.env.DATABASE_PATH + suffix, { force: true });
});

describe('the promised time', () => {
  it.each([
    ['2027-01-05T10:00', 24, '2027-01-06T10:00'], ['2027-01-05T10:01', 24, '2027-01-06T11:00'],
    // Nobody is promised a delivery at night.
    ['2027-01-05T22:00', 24, '2027-01-07T09:00'], ['2027-01-05T21:30', 24, '2027-01-07T09:00'], ['2027-01-05T03:00', 24, '2027-01-06T09:00'],
    ['2027-01-05T21:00', 24, '2027-01-06T21:00'], ['2026-12-31T23:30', 2, '2027-01-01T09:00'], ['2027-01-05T10:00', 1, '2027-01-05T11:00'],
  ])('paid %s with %i hours means %s in Vietnam', (paid, hours, due) => expect(promisedTime(vn(paid), hours)).toBe(vn(due)));

  it('knows the group of each pack', () => {
    expect(['Nitro 1 tháng', 'Decor 120k', 'Server Boost 3 tháng', 'Netflix 1 tháng', 'Spotify 13 tháng', 'YouTube 1 năm', 'CapCut Pro 1 tháng', 'ExitLag 1 tháng', 'GearUP 1 tháng', 'Setup server']
      .map(dueGroup)).toEqual(['nitro', 'decor', 'boost', 'netflix', 'spotify', 'youtube', 'ai', 'exitlag', 'other', null]);
  });
});

describe('which orders get a promise', () => {
  it('promises nothing until the owner sets the hours', () => {
    order('CN_000001');
    expect(promiseOrders(db, { now })).toBe(0);
    expect(dueOf(db, 'CN_000001')).toBeNull();
  });

  it('only covers open orders of this shop, paid after the hours were set', () => {
    enable({ nitro: 48 });
    order('CN_000001');
    order('CN_000002', { paid: now - 3 * DAY });
    order('CN_000003', { product: 'Netflix 1 tháng' });
    order('CN_000004', { payment: 'UNPAID', status: 'PENDING_PAYMENT' });
    order('CN_000005', { mode: 'SUPPLIER' });
    order('CN_000006', { store: global });
    order('CN_000007', { status: 'COMPLETED', delivered: now });
    order('CN_000008', { store: 'WEB' });
    expect(promiseOrders(db, { now })).toBe(2);
    expect(dueOrders(db).map(row => row.code)).toEqual(['CN_000001', 'CN_000008']);
    expect(dueOf(db, 'CN_000001')).toBe(vn('2027-01-07T10:00'));
    expect(promiseOrders(db, { now })).toBe(0);
  });

  it('keeps a given promise when the hours change, and drops it once the order is done', () => {
    enable({ nitro: 48 });
    order('CN_000001');
    promiseOrders(db, { now });
    enable({ nitro: 240 }, now);
    promiseOrders(db, { now });
    expect(dueOf(db, 'CN_000001')).toBe(vn('2027-01-07T10:00'));
    enable({ nitro: 0 }, now);
    expect(readDueHours(db)).toEqual({});
    expect(dueOf(db, 'CN_000001')).toBe(vn('2027-01-07T10:00'));
    db.prepare("UPDATE orders SET status='REFUND_PENDING'").run();
    expect(dueOf(db, 'CN_000001')).toBeNull();
  });

  it('refuses hours that make no sense', () => {
    for (const bad of [{ nitro: -1 }, { nitro: 721 }, { nitro: 1.5 }, { gems: 24 }, { constructor: 24 }]) expect(() => saveDueHours(db, bad, now)).toThrow('INVALID_DUE_HOURS');
    expect(readDueHours(db)).toEqual({});
  });
});

describe('what the buyer sees', () => {
  it('shows the date on the payment card only when there is one, and never on the international card', () => {
    order('CN_000001');
    const row = getOrderByCode('CN_000001'), dueAt = vn('2027-01-07T10:00');
    expect(text(buildPaymentSuccessEmbed(row, '1', null, { dueAt }))).toContain(`**Hẹn giao:** trước <t:${dueAt / 1000}:f>`);
    expect(text(buildPaymentSuccessEmbed(row, '1', null))).not.toContain('Hẹn giao');
    expect(text(buildPaymentSuccessEmbed({ ...row, guild_id: global }, '1', null, { dueAt }))).not.toContain('Hẹn giao');
  });

  it('puts the saved date in the ticket right after the payment and on the website progress', async () => {
    const paid = Date.now();
    enable({ nitro: 48 }, paid - 1000);
    const ticket = order('CN_000001', { paid });
    const client = { users: { fetch: async () => null } };
    await sendPaymentConfirmedFlow({ guild: { client, channels: { fetch: async id => channels.get(id) } }, order: getOrderByCode('CN_000001'), amount: 250000 });
    const dueAt = dueOf(db, 'CN_000001');
    expect(dueAt).toBe(promisedTime(Math.floor(paid / 1000) * 1000, 48));
    expect(text(ticket.send.mock.calls[0][0])).toContain(`<t:${dueAt / 1000}:f>`);
    expect(getOrderProgress(getOrderByCode('CN_000001')).dueAt).toBe(new Date(dueAt).toISOString());
  });

  it('never holds back the receipt when the date cannot be saved', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(promiseFor({ prepare: () => { throw new Error('SQLITE_BUSY'); } }, 'CN_000001')).toBeNull();
    expect(warn).toHaveBeenCalledWith('[ORDER-DUE] PROMISE_DEFERRED', 'CN_000001');
    warn.mockRestore();
  });
});

describe('warning the managers in time', () => {
  function shopFixture({ send = vi.fn().mockResolvedValue({ id: 'sent' }), open = false } = {}) {
    const overwrite = (id, view) => ({ id, allow: { has: bit => view && bit === P.ViewChannel }, deny: { has: bit => !view && bit === P.ViewChannel } });
    const channel = { id: STORE_ONE_REMINDER_CHANNEL_ID, guildId: shop, type: 0, send, permissionsFor: () => permit(true),
      permissionOverwrites: { cache: new Map([[shop, overwrite(shop, open)], ['manager', overwrite('manager', true)]]) } };
    const guild = { id: shop, ownerId: 'owner', roles: { cache: new Map() }, channels: { fetch: async () => channel } };
    let clock = now;
    const run = dueRunner({ db, client: { user: { id: 'bot' }, guilds: { cache: new Map([[shop, guild]]) } }, now: () => clock,
      settings: () => ({ manager_role_id: 'manager' }), warn: () => {} });
    return { send, tick: async at => { clock = at; await run(); } };
  }

  it('reports each order once, a day ahead', async () => {
    enable({ nitro: 96 });
    order('CN_000001');
    const { send, tick } = shopFixture();
    await tick(now);
    await tick(vn('2027-01-08T09:50'));
    expect(send).not.toHaveBeenCalled();
    await tick(vn('2027-01-08T10:00'));
    await tick(vn('2027-01-08T10:10'));
    expect(send).toHaveBeenCalledTimes(1);
    const [card] = send.mock.calls[0];
    expect(text(card)).toContain('CN_000001');
    expect(card.allowedMentions).toEqual({ users: [], parse: [] });
    expect(card.flags & MessageFlags.SuppressNotifications).toBe(0);
  });

  it('warns about a short promise when a third of the time is left, silently at night', async () => {
    enable({ nitro: 24 });
    order('CN_000001', { paid: vn('2027-01-05T15:00') });
    const { send, tick } = shopFixture();
    await tick(vn('2027-01-06T06:50'));
    expect(send).not.toHaveBeenCalled();
    await tick(vn('2027-01-06T07:00'));
    expect(send.mock.calls[0][0].flags & MessageFlags.SuppressNotifications).toBeTruthy();
  });

  it('tries again only when Discord certainly refused the message', async () => {
    enable({ nitro: 24 });
    order('CN_000001');
    const send = vi.fn().mockRejectedValueOnce(Object.assign(new Error('Missing Access'), { code: 50001 })).mockRejectedValueOnce(new Error('socket hang up'));
    const { tick } = shopFixture({ send });
    for (const minutes of [0, 10, 20]) await tick(now + 23 * HOUR + minutes * 60000);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('writes nothing in a channel that others can read', async () => {
    enable({ nitro: 24 });
    order('CN_000001');
    const { send, tick } = shopFixture({ open: true });
    await tick(now + 23 * HOUR);
    expect(send).not.toHaveBeenCalled();
    expect(dueOrders(db)[0]).toMatchObject({ code: 'CN_000001', warnedAt: null });
  });

  it('counts broken and due promises for the morning card', () => {
    enable({ nitro: 24, netflix: 24 }, now - 9 * DAY);
    order('CN_000001', { paid: now - 3 * DAY });
    order('CN_000002', { paid: now - DAY + 2 * HOUR });
    order('CN_000003');
    promiseOrders(db, { now });
    const due = dueTotals(db, now);
    expect(due).toEqual({ late: 1, today: 1 });
    const report = { at: now, sources: [{ status: 'DISABLED' }, { status: 'DISABLED' }], work: null, processing: 3, aged: 0, refunds: 0 };
    expect(text(dailyMessage({ ...report, due }))).toContain('**Hẹn giao** · 1 đơn quá hẹn · 1 đơn đến hạn hôm nay');
    for (const quiet of [undefined, null, { late: 0, today: 0 }]) expect(text(dailyMessage({ ...report, due: quiet }))).not.toContain('Hẹn giao');
  });

  it('an order with a promise is late from that moment, not after three days', () => {
    enable({ nitro: 24 }, now - 9 * DAY);
    order('CN_000001', { paid: now - 2 * DAY });
    order('CN_000002', { paid: now - 2 * DAY, product: 'Netflix 1 tháng' });
    order('CN_000003', { paid: now - 4 * DAY });
    promiseOrders(db, { now });
    moveDue(db, { code: 'CN_000003', dueAt: now + DAY, actorId: 'manager', now });
    expect(lateOrders(db, { now }).map(row => row.code)).toEqual(['CN_000001']);
  });
});

describe('real delivery speed', () => {
  it('suggests the time that covers eight orders in ten and counts the ones still waiting', () => {
    [1, 2, 3, 4, 5, 6, 7, 8, 9].forEach(hours => order(`CN_00001${hours}`, { product: 'Netflix 1 tháng', paid: now - 10 * DAY, delivered: now - 10 * DAY + hours * HOUR, status: 'COMPLETED' }));
    order('CN_000020', { product: 'Netflix 1 tháng', paid: now - 6 * DAY });
    order('CN_000021', { product: 'Netflix 1 tháng', paid: now - HOUR });
    order('CN_000022', { product: 'Spotify 13 tháng', paid: now - 5 * DAY });
    const speed = deliverySpeed(db, now);
    expect(speed.netflix).toEqual({ count: 10, half: 6, most: 9, suggested: 24 });
    expect(speed.spotify).toMatchObject({ count: 1, suggested: null });
    expect(speed.nitro).toMatchObject({ count: 0, suggested: null });
  });
  it('writes hours the way people say them', () => expect([0.2, 5, 24, 60].map(hoursText)).toEqual(['1 giờ', '5 giờ', '1 ngày', '2 ngày 12 giờ']));
});

describe('/hen-giao', () => {
  async function run(sub, options = {}, { manager = true } = {}) {
    const member = { id: 'manager', permissions: permit(manager), roles: { cache: new Map() } };
    const guild = { id: shop, roles: { everyone: { id: shop }, fetch: async () => null },
      members: { fetch: async id => (id === 'manager' ? member : { id, permissions: permit(false), roles: { cache: new Map() } }) },
      channels: { fetch: async id => channels.get(id) ?? null } };
    const interaction = { guildId: shop, guild, user: { id: 'manager' }, client: { user: { id: 'bot' }, guilds: { fetch: async () => null } }, deferReply: vi.fn(), editReply: vi.fn(),
      options: { getSubcommand: () => sub, getString: key => options[key] ?? null, getInteger: key => options[key] ?? null } };
    guild.client = interaction.client;
    await execute(interaction);
    return text(interaction.editReply.mock.calls.at(-1)[0]);
  }
  const soon = days => new Date(Date.now() + days * DAY + 7 * HOUR).toISOString().slice(0, 10).split('-').reverse().join('/');

  it('is for managers only', async () => {
    expect(await run('cai-dat', { nhom: 'nitro', so_gio: 24 }, { manager: false })).toContain('Chỉ quản lý dùng được');
    expect(readDueHours(db)).toEqual({});
  });

  it('starts switched off, takes one group or every suggestion', async () => {
    expect(await run('xem')).toContain('Đang tắt');
    expect(await run('cai-dat', { nhom: 'nitro' })).toContain('Thiếu số giờ');
    expect(await run('cai-dat', { nhom: 'suggested' })).toContain('Chưa đủ dữ liệu');
    expect(await run('cai-dat', { nhom: 'nitro', so_gio: 168 })).toContain('hẹn 7 ngày');
    for (let i = 0; i < 5; i++) order(`CN_00000${i}`, { product: 'Netflix 1 tháng', paid: Date.now() - 9 * DAY, delivered: Date.now() - 9 * DAY + HOUR, status: 'COMPLETED' });
    await run('cai-dat', { nhom: 'suggested' });
    expect(readDueHours(db)).toMatchObject({ nitro: { hours: 168 }, netflix: { hours: 24 } });
    expect(await run('cai-dat', { nhom: 'nitro', so_gio: 0 })).toContain('**Nitro** · chưa hẹn');
  });

  it('moves one date and tells the buyer once in their private ticket', async () => {
    const ticket = order('CN_000001'), day = soon(3);
    expect(await run('doi', { ma_don: ' cn_000001 ', ngay: day, bao_khach: 'yes', ly_do: 'Nguồn về trễ @everyone' })).toContain('Đã báo khách');
    const dueAt = dueOf(db, 'CN_000001');
    expect(dueAt).toBe(vn(`${day.split('/').reverse().join('-')}T21:00`));
    expect(ticket.send).toHaveBeenCalledTimes(1);
    const [card] = ticket.send.mock.calls[0];
    expect(card.allowedMentions).toEqual({ users: [buyer], parse: [] });
    expect(text(card)).toContain(`<t:${dueAt / 1000}:f>`);
    expect(await run('doi', { ma_don: 'CN_000001', ngay: `${day} 14:00`, bao_khach: 'no' })).toContain('Chưa báo khách');
    expect(ticket.send).toHaveBeenCalledTimes(1);
    expect(db.prepare('SELECT moves FROM order_due_dates').get().moves).toBe(2);
  });

  it('does not post in a ticket that is not private', async () => {
    const ticket = order('CN_000001');
    ticket.permissionsFor = () => permit(true);
    expect(await run('doi', { ma_don: 'CN_000001', ngay: soon(3), bao_khach: 'yes' })).toContain('chưa báo được');
    expect(ticket.send).not.toHaveBeenCalled();
  });

  it('refuses a wrong date and an order that is already closed', async () => {
    order('CN_000001', { status: 'COMPLETED', delivered: now });
    for (const ngay of ['mai', '31/02/2027', '5/1']) expect(await run('doi', { ma_don: 'CN_000001', ngay, bao_khach: 'no' })).toContain('Không đọc được ngày');
    for (const ngay of [soon(-2), soon(120)]) expect(await run('doi', { ma_don: 'CN_000001', ngay, bao_khach: 'no' })).toContain('Ngày hẹn chưa đúng');
    expect(await run('doi', { ma_don: 'CN_000001', ngay: soon(3), bao_khach: 'no' })).toContain('Không đổi được');
    expect(db.prepare('SELECT COUNT(*) n FROM order_due_dates').get().n).toBe(0);
  });

  it('fits Discord limits with many orders', () => {
    enable(Object.fromEntries(Object.keys(deliverySpeed(db, now)).map(group => [group, 60])), now - 30 * DAY);
    for (let i = 0; i < 40; i++) order(`CN_0001${String(i).padStart(2, '0')}`, { product: `Nitro ${'rất dài '.repeat(20)}`, paid: now - (i % 6) * DAY });
    promiseOrders(db, { now });
    const rows = dueOrders(db), length = payload => payload.components[0].toJSON().components.reduce((sum, item) => sum + (item.content?.length ?? 0), 0);
    expect(length(buildDueOverview({ hours: readDueHours(db), speed: deliverySpeed(db, now), rows, now }))).toBeLessThan(4000);
    expect(length(buildDueWarning(rows))).toBeLessThan(4000);
    expect(takeWarnings(db, now + 30 * DAY)).toHaveLength(40);
  });
});
