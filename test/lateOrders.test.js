import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PermissionFlagsBits as P } from 'discord.js';

vi.hoisted(() => Object.assign(process.env, { ENV_FILE: '.env.late-orders-test',
  DATABASE_PATH: `./data/test-late-orders-${process.pid}.sqlite`, ENCRYPTION_KEY: 'late-orders-test-only' }));
import fs from 'node:fs';
import { db, initDatabase } from '../src/database/db.js';
import { execute } from '../src/commands/don-tre.js';
import { handleLateOrderInteraction } from '../src/events/lateOrderHandlers.js';
import { buildLateCard, buildLateConfirm, buildLateOverview } from '../src/services/lateOrderCards.js';
import { lateOrders, lateTotals, offersFor, sendLateCard } from '../src/services/lateOrders.js';
import { dailyMessage } from '../src/services/dailyOperations.js';
import { formatCurrency } from '../src/utils/formatters.js';

const shop = '1282637033340403754', buyer = '223456789012345678', DAY = 86400000;
const now = Date.parse('2027-01-05T03:00:00Z');
const ago = days => new Date(now - days * DAY).toISOString();
const permit = value => ({ has: () => value });
const allow = (id, type = 1) => ({ id, type, allow: permit(true) });
let ticketId = 0, channels, guild;

function order(code, { days = 10, product = 'Spotify 13 tháng', status = 'PROCESSING', payment = 'PAID', customer = buyer, store = shop,
  mode = 'MANUAL', delivered = null, ticket = 'OPEN' } = {}) {
  const channel = `32345678901234${String(++ticketId).padStart(4, '0')}`;
  db.prepare(`INSERT INTO tickets (id,ticket_code,guild_id,channel_id,customer_id,opened_by_id,ticket_type,status,related_order_code)
    VALUES (?,?,?,?,?,?,'ORDER',?,?)`).run(ticketId, `T_${ticketId}`, store, channel, customer, customer, ticket, code);
  db.prepare(`INSERT INTO orders (order_code,guild_id,ticket_id,ticket_channel_id,customer_id,product_name,total_amount,amount_paid,
    payment_status,status,order_log_channel_id,created_by_id,paid_at,delivered_at,fulfillment_mode)
    VALUES (?,?,?,?,?,?,250000,250000,?,?,'log','staff',?,?,?)`)
    .run(code, store, ticketId, channel, customer, product, payment, status, ago(days), delivered, mode);
  channels.set(channel, { id: channel, guildId: shop, type: 0, send: vi.fn().mockResolvedValue({ id: `m_${code}` }),
    permissionsFor: target => permit(target.id !== shop), permissionOverwrites: { cache: new Map([[customer, allow(customer)]]) } });
  return channels.get(channel);
}
const send = (code, options = {}) => sendLateCard(db, { code, guild, guildConfig: {}, actorId: 'manager', now, ...options });
const saved = code => db.prepare('SELECT * FROM late_order_choices WHERE order_code=?').get(code);
const text = payload => JSON.stringify(payload.components.map(c => c.toJSON?.() ?? c));
function press(action, code, { user = buyer, message = `m_${code}`, modal = false, detail = '' } = {}) {
  return { customId: `late:${action}:${code}`, guildId: shop, user: { id: user }, message: { id: message }, client: {},
    isButton: () => !modal, isModalSubmit: () => modal, fields: { getTextInputValue: () => detail },
    reply: vi.fn(), update: vi.fn(), showModal: vi.fn() };
}

beforeAll(() => initDatabase());
beforeEach(() => {
  db.exec('DELETE FROM late_order_choices; DELETE FROM orders; DELETE FROM tickets; DELETE FROM staff_logs');
  channels = new Map();
  guild = { id: shop, client: { user: { id: 'bot' } }, roles: { everyone: { id: shop }, fetch: async () => null },
    members: { fetch: async id => ({ id, permissions: permit(false), roles: { cache: new Map() } }) },
    channels: { fetch: async id => channels.get(id) ?? null } };
});
afterAll(() => {
  db.close();
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(process.env.DATABASE_PATH + suffix, { force: true });
});

describe('which orders count as late', () => {
  it('lists only paid, undelivered orders the shop delivers itself', () => {
    order('CN_000001');
    order('CN_000002', { days: 2 });
    order('CN_000003', { status: 'COMPLETED' });
    order('CN_000004', { payment: 'UNPAID' });
    order('CN_000005', { mode: 'SUPPLIER' });
    order('CN_000006', { delivered: ago(1) });
    order('CN_000007', { status: 'REFUND_PENDING' });
    order('CN_000008', { store: '1070676180103086132' });
    order('CN_000009', { product: 'ExitLag (ghép 5 người) 1 tháng', days: 6 });
    order('CN_000010', { product: 'ExitLag (ghép 5 người) 1 tháng', days: 8 });
    expect(lateOrders(db, { now }).map(row => row.code)).toEqual(['CN_000001', 'CN_000010']);
    expect(lateOrders(db, { now, days: 1 }).map(row => row.code)).toContain('CN_000002');
  });

  it('separates buyers that cannot get a card', () => {
    order('CN_000001', { customer: 'tg_12345' });
    order('CN_000002', { store: 'WEB', customer: 'web_1' });
    order('CN_000003', { ticket: 'CLOSED' });
    expect(lateOrders(db, { now }).map(row => row.group)).toEqual(['unreachable', 'unreachable', 'unreachable']);
  });

  it('leaves a swap or refund of Nitro, Decor and YouTube to a person', () => {
    expect(offersFor('Spotify 13 tháng')).toEqual(['wait', 'swap', 'refund']);
    for (const product of ['Nitro Boost 12 tháng', 'Decor 5$', 'YouTube Premium 6 tháng']) expect(offersFor(product)).toEqual(['wait', 'talk']);
  });
});

describe('sending the card', () => {
  it('mentions only the buyer, once, in their own ticket', async () => {
    const channel = order('CN_000001');
    expect(await send('CN_000001')).toMatchObject({ ok: true });
    const payload = channel.send.mock.lastCall[0];
    expect(payload.allowedMentions).toEqual({ users: [buyer], parse: [] });
    expect(text(payload)).toContain(`Hoàn đủ **${formatCurrency(250000)}**`);
    expect(await send('CN_000001')).toMatchObject({ ok: false });
    expect(channel.send).toHaveBeenCalledTimes(1);
    expect(saved('CN_000001')).toMatchObject({ state: 'SENT', message_id: 'm_CN_000001', choice: null });
  });

  it('claims once when two managers send at the same time', async () => {
    const channel = order('CN_000001');
    const results = await Promise.all([send('CN_000001'), send('CN_000001')]);
    expect(results.filter(result => result.ok)).toHaveLength(1);
    expect(channel.send).toHaveBeenCalledTimes(1);
  });

  it('refuses a ticket other people can read', async () => {
    const channel = order('CN_000001');
    channel.permissionOverwrites.cache.set('stranger', allow('stranger'));
    expect(await send('CN_000001')).toMatchObject({ ok: false });
    expect(channel.send).not.toHaveBeenCalled();
    expect(saved('CN_000001')).toBeUndefined();
  });

  it('may retry after Discord refused, never after an unclear result', async () => {
    const channel = order('CN_000001');
    channel.send.mockRejectedValueOnce(Object.assign(new Error('missing access'), { code: 50001 }));
    expect((await send('CN_000001')).message).toContain('50001');
    channel.send.mockRejectedValueOnce(new Error('socket'));
    expect((await send('CN_000001')).message).toContain('kiểm tra');
    await send('CN_000001');
    expect(channel.send).toHaveBeenCalledTimes(2);
    expect(lateOrders(db, { now })[0].group).toBe('check');
  });

  it('asks again a week after the buyer chose to wait, and the old card stops working', async () => {
    const channel = order('CN_000001');
    await send('CN_000001');
    db.prepare("UPDATE late_order_choices SET choice='wait',chosen_at=?").run(now);
    expect(await send('CN_000001', { now: now + 6 * DAY })).toMatchObject({ ok: false });
    channel.send.mockResolvedValueOnce({ id: 'm_new' });
    expect(await send('CN_000001', { now: now + 7 * DAY })).toMatchObject({ ok: true });
    expect(saved('CN_000001')).toMatchObject({ message_id: 'm_new', choice: null });
    const old = press('refund', 'CN_000001');
    await handleLateOrderInteraction(old);
    expect(old.reply.mock.lastCall[0].content).toContain('thẻ mới');
  });
});

describe('the buyer chooses', () => {
  const orderRow = code => db.prepare('SELECT * FROM orders WHERE order_code=?').get(code);

  it('records the answer, shows it and changes nothing on the order', async () => {
    order('CN_000001');
    await send('CN_000001');
    const before = orderRow('CN_000001');
    const refund = press('refund', 'CN_000001');
    await handleLateOrderInteraction(refund);
    expect(text(refund.update.mock.lastCall[0])).toContain('Bạn đã chọn: Hoàn tiền');
    expect(refund.update.mock.lastCall[0].allowedMentions).toEqual({ users: [], parse: [] });
    expect(saved('CN_000001').choice).toBe('refund');
    expect(orderRow('CN_000001')).toEqual(before);
    expect(lateTotals(db)).toEqual({ refund: 1, swap: 0, talk: 0 });
    const wait = press('wait', 'CN_000001');
    await handleLateOrderInteraction(wait);
    expect(saved('CN_000001').choice).toBe('wait');
    expect(db.prepare("SELECT COUNT(*) n FROM staff_logs WHERE action='LATE_ORDER_CHOICE'").get().n).toBe(2);
  });

  it('asks which pack before a swap, and keeps the text harmless', async () => {
    order('CN_000001');
    await send('CN_000001');
    const open = press('swap', 'CN_000001');
    await handleLateOrderInteraction(open);
    expect(open.showModal).toHaveBeenCalledOnce();
    expect(saved('CN_000001').choice).toBeNull();
    const submit = press('swap-ok', 'CN_000001', { modal: true, detail: '  **Netflix** <@&1> @everyone  ' });
    await handleLateOrderInteraction(submit);
    expect(saved('CN_000001')).toMatchObject({ choice: 'swap', detail: '**Netflix** <@&1> @everyone' });
    const shown = text(submit.update.mock.lastCall[0]);
    expect(shown).not.toContain('<@&1>');
    expect(submit.update.mock.lastCall[0].allowedMentions.parse).toEqual([]);
  });

  it('refuses other people, finished orders and choices the order does not offer', async () => {
    order('CN_000001');
    order('CN_000002', { product: 'Nitro Boost 12 tháng' });
    await send('CN_000001');
    await send('CN_000002');
    const stranger = press('refund', 'CN_000001', { user: '999999999999999999' });
    const notOffered = press('refund', 'CN_000002');
    const skippedForm = press('swap-ok', 'CN_000001');
    db.prepare("UPDATE orders SET status='COMPLETED' WHERE order_code='CN_000001'").run();
    const finished = press('wait', 'CN_000001');
    for (const attempt of [stranger, notOffered, skippedForm, finished]) {
      await handleLateOrderInteraction(attempt);
      expect(attempt.reply).toHaveBeenCalledOnce();
      expect(attempt.update).not.toHaveBeenCalled();
    }
    expect(db.prepare('SELECT COUNT(*) n FROM late_order_choices WHERE choice IS NOT NULL').get().n).toBe(0);
  });
});

describe('what the shop sees', () => {
  it('fits a long list on one Discord card and offers at most 25 orders', () => {
    const rows = Array.from({ length: 60 }, (_, i) => ({ code: `CN_${100000 + i}`, product: 'Gói rất dài '.repeat(12), quantity: 1, paid: 1, since: now - 9 * DAY,
      channelId: '323456789012345678', detail: '_'.repeat(200), group: ['refund', 'swap', 'talk', 'check', 'sent', 'wait', 'ask', 'unreachable'][i % 8] }));
    const size = payload => { let total = 0; JSON.stringify(payload.components.map(c => c.toJSON()), (key, value) => { if (key === 'content') total += value.length; return value; }); return total; };
    expect(size(buildLateOverview(rows, { id: '1', days: 3, now }))).toBeLessThan(4000);
    expect(size(buildLateConfirm(rows.slice(0, 25), { id: '1', now }))).toBeLessThan(4000);
    const menu = buildLateOverview(rows.map(row => ({ ...row, group: 'ask' })), { id: '1', days: 3, now });
    expect(JSON.parse(text(menu))[0].components.find(c => c.type === 1).components[0].options).toHaveLength(25);
  });

  it('stops promising a date once Tết has passed', () => {
    const row = { code: 'CN_1', customerId: buyer, product: 'Spotify', quantity: 1, paid: 250000, since: now, offers: ['wait', 'swap', 'refund'] };
    expect(text(buildLateCard(row, { now }))).toContain('sau Tết Âm lịch 2027');
    expect(text(buildLateCard(row, { now: Date.parse('2027-02-10T00:00:00Z') }))).not.toContain('Tết');
  });

  it('adds the answers to the morning card only when there are any', () => {
    const report = { at: now, processing: 1, aged: 0, oldest: null, refunds: 0, work: null, sources: [{ provider: 'cdkvietnam', status: 'DISABLED' }] };
    expect(text(dailyMessage({ ...report, late: { refund: 2, swap: 0, talk: 1 } }))).toContain('2 muốn hoàn tiền · 1 nhắn shop');
    expect(text(dailyMessage({ ...report, late: { refund: 0, swap: 0, talk: 0 } }))).not.toContain('Khách đơn trễ');
  });

  it('sends only after the manager picked orders and confirmed', async () => {
    const channel = order('CN_000001', { days: 400 });
    let collect;
    const replies = [];
    const member = { permissions: permit(true), roles: { cache: new Map() } };
    guild.members.fetch = async id => (typeof id === 'object' ? member : { id, permissions: permit(false), roles: { cache: new Map() } });
    const collector = { on: (event, run) => { if (event === 'collect') collect = run; }, stop: vi.fn() };
    const interaction = { id: '77', guildId: shop, guild, user: { id: 'manager' }, client: {}, deferReply: vi.fn(), options: { getInteger: () => null },
      editReply: vi.fn(async payload => { replies.push(text(payload)); return { createMessageComponentCollector: () => collector }; }) };
    await execute(interaction);
    expect(replies[0]).toContain('CN_000001');
    const act = (action, values) => ({ customId: `late-staff-77-${action}`, values, deferUpdate: vi.fn(), update: vi.fn(), reply: vi.fn() });
    const pick = act('pick', ['CN_000001']);
    await collect(pick);
    expect(text(pick.update.mock.lastCall[0])).toContain('Gửi thẻ cho 1 đơn?');
    await collect(act('view'));
    expect(channel.send).not.toHaveBeenCalled();
    await collect(act('send'));
    expect(channel.send).toHaveBeenCalledTimes(1);
    expect(replies.at(-1)).toContain('Đã gửi 1/1 thẻ');
  });

  it('keeps the list from staff without the manager role', async () => {
    order('CN_000001');
    guild.members.fetch = async () => ({ permissions: { has: flag => flag === P.ViewChannel }, roles: { cache: new Map() } });
    const editReply = vi.fn();
    await execute({ id: '1', guildId: shop, guild, user: { id: 'x' }, deferReply: vi.fn(), editReply, options: { getInteger: () => null } });
    expect(text(editReply.mock.lastCall[0])).not.toContain('CN_000001');
  });
});
