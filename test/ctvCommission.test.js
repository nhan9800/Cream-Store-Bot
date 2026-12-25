import fs from 'node:fs';
import express from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => Object.assign(process.env, { ENV_FILE: '.env.ctv-commission-absent', DATABASE_PATH: `./data/test-ctv-commission-${process.pid}-${Date.now()}.sqlite`,
  ENCRYPTION_KEY: 'synthetic-ctv-key-never-used-in-production', BOT_API_KEY: 'ctv-local-test-key', WEB_CHECKOUT_ENABLED: 'true', GUILD_ID: '1282637033340403754', PAYMENT_PROVIDER: 'VIETQR' }));

import { db, initDatabase } from '../src/database/db.js';
import { registerBotApiRoutes } from '../src/services/botApiRoutes.js';
import * as referral from '../src/commands/referral.js';
import * as ctvCommand from '../src/commands/ctv.js';
import { attachReferral, bindReferral, commissionAdmin, commissionSummary, ctvPage, decidePayout, payoutTransfer, percentToBp, requestPayout, saveCommissionSettings, saveOrderRate,
  saveProductRate, settleFriendRewards } from '../src/services/commissionService.js';
import { registerCtvAdminRoutes } from '../src/services/ctvRoutes.js';
import { Collection } from 'discord.js';
import { ctvContact, parseCtvContact, setCustomerCtvStatus, upsertCtvSettings } from '../src/services/ctvService.js';
import { handleCtvApplicationApprove, handleCtvApplicationReject, handleCtvApplyModal, handleCtvContact } from '../src/services/partnerAndCtvHandlers.js';
import { cancelOrder, createOrder, getOrderByCode, markOrderCompleted } from '../src/services/orderService.js';
import { getOrCreateReferralCode } from '../src/services/referralService.js';
import { createTicket } from '../src/services/ticketService.js';
import { addWalletBalance, getWalletBalance } from '../src/services/walletService.js';
import { parseVietQR } from '../src/utils/refundVietQR.js';
import { requiresSystemAdmin } from '../src/utils/adminPermissions.js';
import { telegramCustomerId } from '../src/utils/telegramCustomer.js';

const GUILD = process.env.GUILD_ID, ROLE = '1400000000000000001', CTV = '1555555555555555001', BUYER = '1555555555555555002', FRIEND = '1555555555555555003', DAY = 86400_000;
const BANK = { bank: 'VCB', account: '0123 456 789', name: 'Nguyễn Văn Đạt' };
const roles = new Map(), sent = [];
const member = id => (roles.has(id) ? { id, user: { id, username: `user-${id.slice(-1)}` }, roles: { cache: new Map([...roles.get(id)].map(role => [role, {}])), add: async role => { roles.get(id).add(role); } } } : null);
const channel = { id: '1400000000000000002', isTextBased: () => true, send: vi.fn(async payload => { sent.push(JSON.stringify(payload.components.map(part => part.toJSON()))); return { id: 'm' }; }) };
const guild = { id: GUILD, channels: { fetch: async () => channel, cache: new Map() }, members: { cache: { get: member }, fetch: async id => member(String(id)) ?? Promise.reject(Object.assign(new Error('Unknown Member'), { code: 10007 })) } };
const client = { user: { id: '1' }, guilds: { cache: new Map([[GUILD, guild]]) }, channels: { fetch: async () => channel }, users: { fetch: async () => null } };
guild.client = client; channel.client = client; channel.messages = { fetch: async () => new Collection(), delete: async () => null };
let n = 0, server, base, code;

function order(customerId = BUYER, extra = {}) {
  const ticketChannelId = `ctv-${++n}`, ticket = createTicket({ guildId: GUILD, customerId, channelId: ticketChannelId, openedById: customerId, ticketType: 'ORDER' });
  return createOrder({ guildId: GUILD, ticketId: ticket.id, ticketChannelId, customerId, productName: 'Spotify Premium Individual 12 Tháng', quantity: 1, totalAmount: 500_000, orderLogChannelId: '1', createdById: customerId, ...extra });
}
const finish = (code, daysAgo = 0) => {
  db.prepare("UPDATE orders SET payment_status='PAID',amount_paid=total_amount,status='PROCESSING' WHERE order_code=?").run(code);
  markOrderCompleted(code, '1');
  db.prepare('UPDATE orders SET completed_at=? WHERE order_code=?').run(new Date(Date.now() - daysAgo * DAY).toISOString(), code);
};
const sale = (daysAgo, extra) => { const created = order(BUYER, extra); expect(attachReferral(created).ok).toBe(true); finish(created.order_code, daysAgo); return created.order_code; };
const call = async (path, { id = CTV, method = 'GET', body } = {}) => {
  const response = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json', 'x-bot-api-key': process.env.BOT_API_KEY, 'x-discord-id': id, 'x-user-id': `web-${id}`, 'x-user-role': 'member', 'x-idempotency-key': `ctv_checkout_${++n}_request` },
    ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: response.status, body: await response.json() };
};
const interaction = (userId, extra = {}) => ({ guildId: GUILD, guild, client, user: { id: userId }, member: member(userId), memberPermissions: { has: () => false }, deferReply: vi.fn(), deferUpdate: vi.fn(), reply: vi.fn(), editReply: vi.fn(), ...extra });
const textOf = mock => JSON.stringify(mock.mock.calls.map(([payload]) => payload.components?.map(part => part.toJSON()) ?? payload));

beforeAll(async () => {
  initDatabase();
  for (const id of [CTV, BUYER, FRIEND]) db.prepare("INSERT INTO web_users (id,email,discord_id,role) VALUES (?,?,?,'member')").run(`web-${id}`, `${id}@example.com`, id);
  const app = express(); app.use(express.json()); app.locals.discordClient = client; registerBotApiRoutes(app); registerCtvAdminRoutes(app, (_req, _res, next) => next());
  server = await new Promise(resolve => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
  base = `http://127.0.0.1:${server.address().port}/api/bot`;
});
beforeEach(() => {
  db.exec(`DELETE FROM order_referrals; DELETE FROM referral_bindings; DELETE FROM referral_events; DELETE FROM ctv_payouts; DELETE FROM ctv_commission_rates; DELETE FROM ctv_commission_settings; DELETE FROM ctv_applications; DELETE FROM ctv_settings;
    DELETE FROM checkout_requests; DELETE FROM payment_events; DELETE FROM wallet_transactions; DELETE FROM staff_logs; DELETE FROM orders; DELETE FROM tickets; DELETE FROM customer_profiles; UPDATE referral_codes SET total_referrals=0,total_earned=0;`);
  roles.clear(); roles.set(CTV, new Set([ROLE])); roles.set(BUYER, new Set()); roles.set(FRIEND, new Set());
  sent.length = 0; channel.send.mockClear();
  upsertCtvSettings({ guild_id: GUILD, ctv_role_id: ROLE, approve_channel_id: channel.id });
  setCustomerCtvStatus(GUILD, CTV, true);
  code = getOrCreateReferralCode(GUILD, CTV).code;
});
afterAll(async () => {
  await new Promise(resolve => server.close(resolve)); db.close();
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(`${process.env.DATABASE_PATH}${suffix}`, { force: true });
});

describe('who referred an order', () => {
  it('holds the first code until it expires, then lets another one in', () => {
    setCustomerCtvStatus(GUILD, FRIEND, true);
    const other = getOrCreateReferralCode(GUILD, FRIEND).code, now = Date.now(), bind = (value, at = now) => bindReferral({ guildId: GUILD, customerId: BUYER, code: value, source: 'WEBSITE', now: at });
    expect(bind(code.toLowerCase())).toMatchObject({ ok: true, already: false });
    expect(bind(code)).toMatchObject({ ok: true, already: true });
    expect(bind(other)).toMatchObject({ ok: false, reason: 'ALREADY_BOUND' });
    expect(bind(other, now + 31 * DAY).ok).toBe(true);
    for (const bad of ['', null, 'REF_000000', "REF_' OR 1", 'x'.repeat(500)]) expect(bind(bad)).toMatchObject({ reason: 'UNKNOWN_CODE' });
  });
  it('never pays for your own order, another collaborator, a free order or another server', () => {
    const bind = customerId => bindReferral({ guildId: GUILD, customerId, code, source: 'WEBSITE' }).reason;
    expect(bind(CTV)).toBe('SELF');
    const telegram = telegramCustomerId(77);
    expect(bindReferral({ guildId: GUILD, customerId: telegram, code, source: 'TELEGRAM' }).ok).toBe(true);
    db.prepare("INSERT INTO telegram_links VALUES('77',?,'ctv',?)").run(CTV, new Date().toISOString());
    expect(attachReferral(order(telegram))).toMatchObject({ ok: false, reason: 'SELF' });
    db.prepare('DELETE FROM telegram_links').run();
    setCustomerCtvStatus(GUILD, FRIEND, true);
    expect(bind(FRIEND)).toBe('BUYER_CTV');
    expect(attachReferral(order(CTV), { code })).toMatchObject({ reason: 'SELF' });
    expect(attachReferral(order(BUYER, { totalAmount: 0 }), { code })).toMatchObject({ reason: 'NOT_ELIGIBLE' });
    expect(attachReferral({ ...order(), guild_id: '999' }, { code })).toMatchObject({ reason: 'NOT_ELIGIBLE' });
    expect(attachReferral(order())).toMatchObject({ reason: 'NO_CODE' });
    expect(db.prepare('SELECT COUNT(*) AS n FROM order_referrals').get().n).toBe(0);
  });
  it('keeps the rate of the day: pack rate first, zero switches it off, later edits do not touch old orders', () => {
    const product = db.prepare("SELECT id,name,price FROM product_catalog WHERE guild_id='WEB' AND is_active=1 LIMIT 1").get(), buy = () => order(BUYER, { productId: product.id, productName: product.name });
    expect(attachReferral(buy(), { code })).toMatchObject({ rateBp: 500 });
    saveProductRate(GUILD, product.id, 2.5, 'admin');
    const saved = buy();
    expect(attachReferral(saved, { code })).toMatchObject({ rateBp: 250 });
    expect(attachReferral(saved, { code })).toMatchObject({ ok: false, reason: 'ALREADY_SET' });
    saveProductRate(GUILD, product.id, 0, 'admin');
    expect(attachReferral(buy(), { code })).toMatchObject({ reason: 'RATE_OFF' });
    saveProductRate(GUILD, product.id, null, 'admin');
    expect(attachReferral(buy(), { code })).toMatchObject({ rateBp: 500 });
    expect(db.prepare('SELECT rate_bp FROM order_referrals WHERE order_code=?').get(saved.order_code).rate_bp).toBe(250);
    for (const bad of [-1, 51, NaN, '5', 5.555, null]) expect(() => percentToBp(bad), String(bad)).toThrow();
    expect(() => saveCommissionSettings(GUILD, { percent: 5, holdDays: -1, linkDays: 30, minPayout: 100_000 }, 'a')).toThrow();
  });
});

describe('what a collaborator can withdraw', () => {
  beforeEach(() => { bindReferral({ guildId: GUILD, customerId: BUYER, code, source: 'WEBSITE' }); });
  const totals = () => { const { available, waiting, ready, paid, requested } = commissionSummary(GUILD, CTV); return { available, waiting, ready, paid, requested }; };

  it('counts an order only once it is paid, delivered and past the waiting days', () => {
    const open = order(); attachReferral(open);
    expect(totals()).toEqual({ available: 0, waiting: 25_000, ready: 0, paid: 0, requested: 0 });
    finish(open.order_code, 6);
    expect(totals()).toMatchObject({ available: 0, waiting: 25_000 });
    finish(open.order_code, 7.01);
    expect(totals()).toMatchObject({ available: 25_000, waiting: 0 });
    db.prepare('UPDATE orders SET total_amount=199999 WHERE order_code=?').run(open.order_code);
    expect(totals().available).toBe(9_999);
    const cancelled = order(); attachReferral(cancelled); cancelOrder(cancelled.order_code, 'test');
    expect(totals()).toMatchObject({ available: 9_999, waiting: 0 });
  });
  it('takes a refund off, also after the commission was paid', () => {
    const first = sale(10, { totalAmount: 4_000_000 });
    const payout = requestPayout(GUILD, CTV, { amount: 200_000, ...BANK });
    expect(totals()).toMatchObject({ available: 0, requested: 200_000 });
    decidePayout(GUILD, payout.id, { paid: true, amount: 200_000 }, 'admin');
    db.prepare("UPDATE orders SET status='REFUNDED',payment_status='REFUNDED' WHERE order_code=?").run(first);
    expect(totals()).toMatchObject({ available: -200_000, paid: 200_000 });
    sale(10, { totalAmount: 5_000_000 });
    expect(totals().available).toBe(50_000);
    expect(() => requestPayout(GUILD, CTV, { amount: 100_000, ...BANK })).toThrow(/vượt quá/);
  });
  it('allows one open request within the balance and the minimum, and returns the money when refused', () => {
    sale(10, { totalAmount: 6_000_000 });
    const ask = (input = {}) => requestPayout(GUILD, CTV, { amount: 200_000, ...BANK, ...input });
    for (const [input, code] of [[{ amount: 99_999 }, 'BELOW_MINIMUM'], [{ amount: 300_001 }, 'NOT_ENOUGH'], [{ amount: '200000' }, 'BELOW_MINIMUM'], [{ amount: 150_000.5 }, 'BELOW_MINIMUM'], [{ bank: 'zz' }, 'INVALID_BANK'],
      [{ account: '12' }, 'INVALID_ACCOUNT'], [{ name: '1' }, 'INVALID_NAME']]) {
      let error; try { ask(input); } catch (thrown) { error = thrown; }
      expect(error?.code, JSON.stringify(input)).toBe(code);
    }
    const payout = ask();
    expect(() => ask({ amount: 100_000 })).toThrow(/đang có một yêu cầu/);
    expect(() => decidePayout(GUILD, payout.id, { paid: false }, 'admin')).toThrow(/lý do/);
    expect(() => decidePayout(GUILD, payout.id, { paid: true, amount: 1 }, 'admin')).toThrow(/không khớp/);
    decidePayout(GUILD, payout.id, { paid: false, reason: 'Sai số tài khoản' }, 'admin');
    expect(totals()).toMatchObject({ available: 300_000, requested: 0 });
    expect(() => decidePayout(GUILD, payout.id, { paid: true, amount: 200_000 }, 'admin')).toThrow(/đã được xử lý/);
  });
  it('encrypts the bank account, shows it only for the transfer, and erases it after the decision', () => {
    sale(10, { totalAmount: 4_000_000 });
    const payout = requestPayout(GUILD, CTV, { amount: 200_000, ...BANK }), row = () => JSON.stringify(db.prepare('SELECT * FROM ctv_payouts WHERE id=?').get(payout.id));
    expect(row()).not.toMatch(/0123456789|NGUYEN VAN DAT/);
    expect(JSON.stringify([ctvPage(GUILD, CTV, { hasRole: true }), commissionAdmin(GUILD)])).not.toContain('0123456789');
    const transfer = payoutTransfer(GUILD, payout.id);
    expect(transfer).toMatchObject({ account: '0123456789', name: 'NGUYEN VAN DAT', amount: 200_000, content: `HOA HONG CTV ${payout.id}` });
    expect(parseVietQR(transfer.qr)).toMatchObject({ account: '0123456789', amount: 200_000, purpose: transfer.content });
    decidePayout(GUILD, payout.id, { paid: true, amount: 200_000 }, 'admin');
    expect(db.prepare('SELECT bank_encrypted FROM ctv_payouts').get().bank_encrypted).toBeNull();
    expect(() => payoutTransfer(GUILD, payout.id)).toThrow();
  });
  it('warns the admin about a request whose order was refunded, lets them fix one order, and hides buyer details', () => {
    const first = sale(10, { totalAmount: 4_000_000 });
    requestPayout(GUILD, CTV, { amount: 200_000, ...BANK });
    expect(commissionAdmin(GUILD).payouts[0]).toMatchObject({ status: 'PENDING', covered: true, amount: 200_000 });
    db.prepare("UPDATE orders SET status='REFUNDED' WHERE order_code=?").run(first);
    expect(commissionAdmin(GUILD).payouts[0].covered).toBe(false);
    const typed = sale(0, { productName: '<:capcut:1481152550521536615> cc1m buyer@mail.com' });
    saveOrderRate(GUILD, typed, 1, 'admin');
    const page = ctvPage(GUILD, CTV, { hasRole: true }), row = page.orders.find(item => item.orderCode === typed);
    expect(row).toMatchObject({ amount: 5_000, percent: 1, productName: 'Dịch vụ tại Cenar Store' });
    expect(JSON.stringify(page)).not.toMatch(new RegExp(`${BUYER}|buyer@`));
    expect(() => saveOrderRate(GUILD, 'CN_000000', 1, 'admin')).toThrow();
  });
});

describe('/referral reward for a friend', () => {
  const friendOrder = (amount = 100_000) => { bindReferral({ guildId: GUILD, customerId: BUYER, code: getOrCreateReferralCode(GUILD, FRIEND).code, source: 'DISCORD' }); const created = order(BUYER, { totalAmount: amount }); return [created, attachReferral(created)]; };
  it('credits 10.000đ once, after the waiting days, for a first order from 100.000đ', () => {
    const [created, attached] = friendOrder();
    expect(attached).toMatchObject({ ok: true, kind: 'FRIEND' });
    expect(settleFriendRewards()).toBe(0);
    finish(created.order_code, 6); expect(settleFriendRewards()).toBe(0);
    finish(created.order_code, 8); expect(settleFriendRewards()).toBe(1); expect(settleFriendRewards()).toBe(0);
    expect(getWalletBalance(GUILD, FRIEND)).toBe(10_000);
    expect(db.prepare("SELECT amount,description FROM wallet_transactions WHERE type='REFERRAL_REWARD'").all()).toEqual([{ amount: 10_000, description: 'Thưởng giới thiệu khách mới' }]);
    expect(attachReferral(order())).toMatchObject({ reason: 'NOT_FIRST_ORDER' });
  });
  it('gives nothing for a small, refunded or cancelled first order', () => {
    expect(friendOrder(99_999)[1]).toMatchObject({ reason: 'NOT_FIRST_ORDER' });
    const [created] = friendOrder(); finish(created.order_code, 8);
    db.prepare("UPDATE orders SET status='REFUNDED',payment_status='REFUNDED' WHERE order_code=?").run(created.order_code);
    expect(settleFriendRewards()).toBe(0);
    expect(getWalletBalance(GUILD, FRIEND)).toBe(0);
  });
  it('/referral use records the code and explains a refusal', async () => {
    const run = async (id, ma) => { const it = interaction(id, { options: { getSubcommand: () => 'use', getString: () => ma } }); await referral.execute(it); return it.reply.mock.calls[0][0]; };
    expect((await run(BUYER, code)).content).toContain('Đã ghi nhận mã');
    expect((await run(CTV, code)).content).toContain('mã của chính mình');
    expect((await run(FRIEND, 'abc')).content).toContain('không đúng');
  });
});

describe('only the CTV role opens the page', () => {
  it('Discord: the live role decides, not the stored flag', async () => {
    const open = async id => { const it = interaction(id); await ctvCommand.execute(it); return textOf(it.reply); };
    expect(await open(CTV)).toContain(code);
    roles.set(CTV, new Set());
    const refused = await open(CTV);
    expect(refused).not.toContain(code); expect(refused).toContain('ctv:apply:start');
    expect(await open(BUYER)).toContain('Bạn chưa là CTV');
  });
  it('website: page, prices and withdrawals all need the role and the right account', async () => {
    expect((await call('/ctv/me')).body.data).toMatchObject({ isCtv: true, code });
    expect((await call('/ctv/prices')).body.data.length).toBeGreaterThan(0);
    const program = (await call('/ctv/program', { id: BUYER })).body.data;
    expect(Object.keys(program).sort()).toEqual(['holdDays', 'linkDays', 'minPayout', 'percent', 'recruitment']);
    const stranger = (await call('/ctv/me', { id: BUYER })).body.data;
    expect(stranger).toMatchObject({ isCtv: false, percent: 5 }); expect(stranger).not.toHaveProperty('orders');
    roles.set(CTV, new Set());
    expect((await call('/ctv/me')).body.data.isCtv).toBe(false);
    expect((await call('/ctv/prices')).body.data).toEqual([]);
    expect((await call('/ctv/payouts', { method: 'POST', body: { amount: 200_000, ...BANK } })).status).toBe(403);
    roles.delete(CTV);
    expect((await call('/ctv/me')).body.data.isCtv).toBe(false);
    expect((await call('/ctv/me', { id: '1555555555555555099' })).status).toBe(403);
    expect(requiresSystemAdmin('/api/bot/admin/ctv/payouts/:id/decision')).toBe(true);
  });
  it('website: a withdrawal tells staff the amount, never the account', async () => {
    bindReferral({ guildId: GUILD, customerId: BUYER, code, source: 'WEBSITE' }); sale(10, { totalAmount: 4_000_000 });
    expect((await call('/ctv/payouts', { method: 'POST', body: { amount: 200_000, ...BANK } })).body.data).toMatchObject({ amount: 200_000, accountTail: '6789' });
    expect(sent.join()).toContain('200.000đ'); expect(sent.join()).not.toMatch(/0123456789|NGUYEN/);
  });
});

describe('website checkout', () => {
  const pack = () => db.prepare("SELECT id,price,ctv_price AS ctv FROM product_catalog WHERE guild_id='WEB' AND is_active=1 AND ctv_price>0 AND ctv_price<price AND name LIKE 'Discord Nitro Boost 2%' LIMIT 1").get();
  const buy = (id, price, extra = {}) => call('/web-orders', { id, method: 'POST', body: { items: [{ id: String(pack().id), quantity: 1, expected_price: price }], paymentProvider: 'WALLET', contact: 'fixture', ...extra } });
  beforeEach(() => { for (const id of [CTV, BUYER]) addWalletBalance(GUILD, id, 5_000_000, 'TOPUP', 'test', `t${++n}`); });
  it('charges collaborators their price and refuses a cart that still shows the other one', async () => {
    const { price, ctv } = pack();
    expect((await buy(CTV, price)).body).toMatchObject({ ok: false, code: 'PRICE_CHANGED', current_price: ctv });
    expect((await buy(BUYER, ctv)).body).toMatchObject({ ok: false, code: 'PRICE_CHANGED', current_price: price });
    expect(db.prepare('SELECT COUNT(*) AS n FROM orders').get().n).toBe(0);
    expect((await buy(CTV, ctv)).body.data.total_amount).toBe(ctv);
    expect((await buy(BUYER, price)).body.data.total_amount).toBe(price);
  });
  it('records the code from the link, and a wrong code never blocks the order', async () => {
    const { price } = pack(), done = await buy(BUYER, price, { refCode: code });
    expect(db.prepare('SELECT referrer_id,kind,source FROM order_referrals WHERE order_code=?').get(done.body.data.order_code)).toEqual({ referrer_id: CTV, kind: 'CTV', source: 'WEBSITE' });
    expect((await buy(FRIEND, price, { refCode: 'REF_000000' })).status).not.toBe(500);
  });
});

describe('applying to become a collaborator', () => {
  const FORM = { name: 'Trần Thị Bích', phone: '+84 912 345 678', zalo: '0987.654.321', source: 'Facebook', reason: 'Tôi có nhóm khách mua gói học tập mỗi tháng.' };
  const modal = (input = {}) => interaction(BUYER, { fields: { getTextInputValue: key => ({ ...FORM, ...input })[key] } });
  it('requires a real name, phone and Zalo', () => {
    expect(parseCtvContact(FORM).contact).toEqual({ name: 'Trần Thị Bích', phone: '0912345678', zalo: '0987654321' });
    for (const bad of [{ name: '' }, { name: '12345' }, { phone: '' }, { phone: '0123' }, { phone: '0112345678' }, { zalo: undefined }, { zalo: 'zalo cua toi' }]) expect(parseCtvContact({ ...FORM, ...bad }).error, JSON.stringify(bad)).toBeTruthy();
  });
  it('Discord form: masks the numbers in the review channel and opens them only for reviewers', async () => {
    const wrong = modal({ zalo: 'abc' }); await handleCtvApplyModal(wrong);
    expect(textOf(wrong.editReply)).toContain('Số Zalo chưa đúng'); expect(sent).toHaveLength(0);
    await handleCtvApplyModal(modal());
    expect(sent[0]).toContain('Trần Thị Bích'); expect(sent[0]).toContain('091••••678'); expect(sent[0]).not.toMatch(/0912345678|0987654321/);
    const { id, contact_encrypted: sealed } = db.prepare('SELECT * FROM ctv_applications').get();
    expect(sealed).toMatch(/^enc:v1:/);
    const outsider = interaction(BUYER); await handleCtvContact(outsider, id); expect(textOf(outsider.reply)).not.toContain('0912345678');
    const reviewer = interaction('9', { memberPermissions: { has: () => true } }); await handleCtvContact(reviewer, id);
    expect(textOf(reviewer.reply)).toContain('0912345678'); expect(textOf(reviewer.reply)).toContain('https://zalo.me/0987654321');
  });
  it('website form: same checks, one open application, role on approval, numbers erased on refusal', async () => {
    const apply = (body = FORM, id = BUYER) => call('/ctv/applications', { id, method: 'POST', body });
    expect((await apply({ ...FORM, phone: '1' })).body.code).toBe('INVALID');
    expect((await apply(FORM, CTV)).body.code).toBe('ALREADY_CTV');
    roles.delete(FRIEND); expect((await apply(FORM, FRIEND)).body.code).toBe('NOT_IN_SERVER');
    const { id } = (await apply()).body.data;
    expect((await apply()).body.code).toBe('PENDING');
    expect((await call('/ctv/me', { id: BUYER })).body.data.pending.id).toBe(id);
    expect(commissionAdmin(GUILD).applications[0].contact.zalo).toBe('0987654321');
    const reviewer = () => interaction('9', { memberPermissions: { has: () => true } });
    await handleCtvApplicationReject(reviewer(), id);
    expect(db.prepare('SELECT contact_encrypted FROM ctv_applications WHERE id=?').get(id).contact_encrypted).toBeNull();
    const again = (await apply()).body.data.id; await handleCtvApplicationApprove(reviewer(), again);
    expect(roles.get(BUYER).has(ROLE)).toBe(true); expect(ctvContact(GUILD, BUYER).phone).toBe('0912345678');
    expect((await call('/ctv/me', { id: BUYER })).body.data.isCtv).toBe(true);
  });
  it('admin page: closes and opens the form at any time; a sent application can still be approved while closed', async () => {
    upsertCtvSettings({ guild_id: GUILD, recruit_channel_id: channel.id });
    const set = body => call('/admin/ctv/recruitment', { method: 'PUT', body }), apply = id => call('/ctv/applications', { id, method: 'POST', body: FORM });
    const { id } = (await apply(BUYER)).body.data;
    const closed = await set({ open: false });
    expect(closed.body.data).toMatchObject({ posted: true, recruitment: { isClosed: true, isFull: true } });
    expect(sent.at(-1)).toContain('TẠM ĐÓNG'); expect(sent.at(-1)).toContain('Đang tạm đóng tuyển'); expect(sent.at(-1)).not.toMatch(/00\/00|slot|TUYỂN THÊM/);
    expect((await apply(FRIEND)).body).toMatchObject({ code: 'FULL', error: 'Shop đang tạm đóng tuyển CTV.' });
    expect((await call('/ctv/program')).body.data.recruitment.isClosed).toBe(true);
    const late = interaction(FRIEND, { fields: { getTextInputValue: key => FORM[key] } }); await handleCtvApplyModal(late);
    expect(textOf(late.editReply)).toContain('tạm đóng tuyển CTV');
    expect((await call(`/admin/ctv/applications/${id}/decision`, { method: 'POST', body: { approve: true } })).body.data).toEqual({ roleGranted: true, told: false });
    expect(commissionAdmin(GUILD).recruitment.isClosed).toBe(true);

    expect((await set({ open: true })).body.data.recruitment).toMatchObject({ active: false, isFull: false, isClosed: false });
    expect(sent.at(-1)).toContain('KHÔNG GIỚI HẠN');
    expect((await apply(FRIEND)).status).toBe(200);
    expect((await set({ open: true, limit: 5 })).body.data.recruitment).toMatchObject({ remaining: 5, isClosed: false });
    for (const body of [{}, { open: 'yes' }, { open: true, limit: 0 }, { open: true, limit: 51 }, { open: true, limit: 2.5 }]) expect((await set(body)).status, JSON.stringify(body)).toBe(409);
    expect(commissionAdmin(GUILD).recruitment.remaining).toBe(5);
    expect(db.prepare("SELECT COUNT(*) AS n FROM staff_logs WHERE action='CTV_RECRUITMENT_SET'").get().n).toBe(3);
  });
  it('admin page: one decision per application, the role on approval, and the Discord card is closed too', async () => {
    const decide = (id, body) => call(`/admin/ctv/applications/${id}/decision`, { method: 'POST', body }), apply = async id => (await call('/ctv/applications', { id, method: 'POST', body: FORM })).body.data.id;
    const cardOf = id => ({ components: [{ toJSON: () => ({ custom_id: `ctv:approve-app:${id}` }) }], edit: vi.fn().mockResolvedValue(null) });
    const first = await apply(BUYER), second = await apply(FRIEND), cards = [cardOf(`${first}0`), cardOf(first), cardOf(second)];
    const fetchRecent = vi.spyOn(channel.messages, 'fetch').mockResolvedValue(cards);
    try {
      expect((await decide(first, {})).status).toBe(409);
      const dm = vi.fn().mockResolvedValue({ id: 'dm' }), user = vi.spyOn(client.users, 'fetch').mockResolvedValue({ send: dm });
      expect((await decide(first, { approve: true })).body.data).toEqual({ roleGranted: true, told: true });
      expect(textOf(dm)).toContain('bạn đã trở thành Cenar CTV'); expect(textOf(cards[1].edit)).not.toContain('Chưa báo được'); user.mockRestore();
      expect(roles.get(BUYER).has(ROLE)).toBe(true);
      expect(cards.map(card => card.edit.mock.calls.length)).toEqual([0, 1, 0]);
      expect(textOf(cards[1].edit)).toContain('Trên website');
      expect((await decide(first, { approve: false })).body.code).toBe('PROCESSED');
      expect((await call('/ctv/me', { id: FRIEND })).body.data).toMatchObject({ pending: { id: second }, refused: null });
      // Private messages are paused on this server, so Discord refuses the bot's message.
      const paused = vi.spyOn(client.users, 'fetch').mockResolvedValue({ send: vi.fn().mockRejectedValue(Object.assign(new Error('paused'), { code: 20026 })) });
      expect((await decide(second, { approve: false })).body.data).toEqual({ roleGranted: null, told: false }); paused.mockRestore();
      expect(textOf(cards[2].edit)).toContain('Chưa báo được cho ứng viên');
      expect((await call('/ctv/me', { id: FRIEND })).body.data).toMatchObject({ pending: null, refused: { id: second, decidedAt: expect.any(String) } });
      expect(db.prepare('SELECT status,contact_encrypted AS sealed FROM ctv_applications WHERE id=?').get(second)).toEqual({ status: 'REJECTED', sealed: null });
      expect(roles.get(FRIEND).size).toBe(0);
      expect((await decide(999_999, { approve: true })).status).toBe(409);
      roles.get(FRIEND).clear(); const third = await apply(FRIEND); roles.delete(FRIEND);
      expect((await decide(third, { approve: true })).body.data).toEqual({ roleGranted: false, told: false });
    } finally { fetchRecent.mockRestore(); }
  });
  it('lets the applicant send again when the shop could not be told', async () => {
    channel.send.mockRejectedValueOnce(new Error('Missing Access'));
    expect((await call('/ctv/applications', { id: BUYER, method: 'POST', body: FORM })).status).toBe(503);
    expect(db.prepare('SELECT COUNT(*) AS n FROM ctv_applications').get().n).toBe(0);
    expect((await call('/ctv/applications', { id: BUYER, method: 'POST', body: FORM })).status).toBe(200);
  });
});
