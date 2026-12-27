import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const databasePath = vi.hoisted(() => {
  const value = `./data/test-customer-role-sync-${process.pid}-${Date.now()}.sqlite`;
  process.env.ENV_FILE = '.env.customer-role-sync-not-present';
  process.env.DATABASE_PATH = value;
  process.env.GUILD_ID = '987654321098765432';
  process.env.BOT_API_KEY = 'test-customer-role-api-key';
  process.env.ENCRYPTION_KEY = 'test-customer-role-encryption';
  process.env.WEB_CHECKOUT_ENABLED = 'true';
  return value;
});

import { db, initDatabase, nowIso } from '../src/database/db.js';
import { createOrder, markOrderPaid, payOrderWithWallet, recordOrderPayment, setOrderStatus } from '../src/services/orderService.js';
import { createTicket } from '../src/services/ticketService.js';
import { upsertGuildConfig } from '../src/services/guildConfigService.js';
import { applyCustomerRoles, resolveCustomerRoleTiers } from '../src/services/roleService.js';
import { backfillCustomerRoleSync, getCustomerRoleSyncState, processPendingCustomerRoles, queueCustomerRoleSync, retryDelayMinutes, syncCustomerRolesNow } from '../src/services/customerRoleSyncService.js';
import { getCustomerPurchaseSummary, qualifiesForPayLater } from '../src/services/customerActivityService.js';
import { addWalletBalance, getWalletBalance } from '../src/services/walletService.js';
import { finalizePaidOrder } from '../src/services/paymentService.js';
import { registerBotApiRoutes } from '../src/services/botApiRoutes.js';

const guildId = process.env.GUILD_ID;
const customerId = '123456789012345678';
const patronId = '222222222222222222';
const vipId = '333333333333333333';
let sequence = 0;

function pendingOrder(amount = 75_000, customer = customerId) {
  const code = `CN_${930000 + ++sequence}`;
  const ticket = createTicket({ guildId, channelId: `web-${code}`, customerId: customer,
    openedById: customer, ticketType: 'ORDER', supportSource: 'WEBSITE_ORDER' });
  return createOrder({ orderCode: code, guildId, ticketId: ticket.id, ticketChannelId: ticket.channel_id,
    customerId: customer, productName: 'Netflix Web', quantity: 1, totalAmount: amount,
    durationMonths: 1, orderLogChannelId: 'unavailable-log', createdById: customer });
}

function paidOrder(amount = 75_000, customer = customerId) {
  const order = pendingOrder(amount, customer);
  return markOrderPaid(order.order_code, { amountPaid: amount, transactionId: `TX_${sequence}` });
}

function mockDiscord() {
  const roleCache = new Map([[patronId, { id: patronId, name: 'Customer' }], [vipId, { id: vipId, name: 'VIP' }]]);
  const member = { user: { username: 'test buyer' }, roles: { cache: new Map() }, send: vi.fn().mockResolvedValue({ id: 'dm' }) };
  member.roles.add = vi.fn(async (id) => { member.roles.cache.set(id, roleCache.get(id)); return member; });
  member.roles.remove = vi.fn(async (id) => { member.roles.cache.delete(id); return member; });
  const client = { guilds: { cache: new Map(), fetch: vi.fn() }, users: { fetch: vi.fn().mockRejectedValue(new Error('DM unavailable')) } };
  const guild = { id: guildId, name: 'Test Store', client,
    roles: { cache: roleCache, everyone: { id: guildId } },
    members: { fetch: vi.fn().mockResolvedValue(member) },
    channels: { fetch: vi.fn().mockResolvedValue(null), create: vi.fn().mockRejectedValue(new Error('channel unavailable')) } };
  client.guilds.cache.set(guildId, guild);
  client.guilds.fetch.mockResolvedValue(guild);
  return { client, guild, member };
}

const job = () => db.prepare('SELECT * FROM customer_role_sync_jobs WHERE guild_id = ? AND customer_id = ?').get(guildId, customerId);

describe('paid website purchaser role synchronization', () => {
  beforeAll(() => {
    initDatabase();
    db.prepare(`INSERT INTO web_users (id, email, discord_id, role)
      VALUES ('web-test', 'role-customer@example.com', ?, 'member')`).run(customerId);
  });
  beforeEach(() => {
    db.exec(`DELETE FROM order_delivery_items; DELETE FROM order_fulfillments; DELETE FROM checkout_requests;
      DELETE FROM payment_events; DELETE FROM staff_logs; DELETE FROM wallet_transactions; DELETE FROM orders;
      DELETE FROM customer_role_sync_jobs; DELETE FROM customer_profiles; DELETE FROM product_catalog;
      DELETE FROM viotp_orders; DELETE FROM card_charging_orders; DELETE FROM card_buy_orders; DELETE FROM guild_settings;
      DELETE FROM system_settings WHERE key LIKE 'customer-role-sync-policy:%';`);
    upsertGuildConfig({ guild_id: guildId, customer_role_id: patronId, vip_role_id: vipId,
      ticket_category_id: '444444444444444444', order_log_channel_id: '555555555555555555', feedback_channel_id: '666666666666666666' });
  });
  afterAll(() => {
    db.close();
    for (const suffix of ['', '-wal', '-shm']) fs.rmSync(`${path.resolve(databasePath)}${suffix}`, { force: true });
  });

  it('prioritizes new Cenar orders using paid history and removes the benefit after refund', () => {
    const cenar = '1282637033340403754';
    const createCenar = (amount) => {
      const code = `CN_${930000 + ++sequence}`;
      const ticket = createTicket({ guildId: cenar, channelId: `web-${code}`, customerId,
        openedById: customerId, ticketType: 'ORDER', supportSource: 'WEBSITE_ORDER' });
      return createOrder({ orderCode: code, guildId: cenar, ticketId: ticket.id, ticketChannelId: ticket.channel_id,
        customerId, productName: 'Netflix Web', quantity: 1, totalAmount: amount,
        orderLogChannelId: 'unavailable-log', createdById: customerId });
    };
    createCenar(8_000_000); // Unpaid checkouts never grant priority.
    const partial = createCenar(5_000_000);
    db.prepare("UPDATE orders SET payment_status='PAID',amount_paid=1 WHERE id=?").run(partial.id);
    const purchase = createCenar(1_000_000);
    expect(purchase.priority_rank).toBe(0);
    markOrderPaid(purchase.order_code, { amountPaid: 1_000_000, transactionId: 'MEMBER_PRIORITY_PAID' });
    expect(createCenar(75_000).priority_rank).toBe(100);
    db.prepare("UPDATE orders SET status='REFUNDED' WHERE id=?").run(purchase.id);
    expect(createCenar(75_000).priority_rank).toBe(0);
  });

  it('grants the configured guild customer role immediately after paid checkout, before delivery', async () => {
    paidOrder();
    const { client, guild, member } = mockDiscord();
    expect(job().status).toBe('PENDING');
    expect(await syncCustomerRolesNow(client, guildId, customerId)).toMatchObject({ synced: true, applied: [patronId] });
    expect(guild.members.fetch).toHaveBeenCalledWith({ user: customerId, force: true });
    expect(member.roles.cache.has(patronId)).toBe(true);
    expect(member.roles.add).not.toHaveBeenCalledWith('1282637103045279820', expect.anything());
    expect(job().status).toBe('SYNCED');
    await syncCustomerRolesNow(client, guildId, customerId);
    expect(member.roles.add).toHaveBeenCalledOnce();
    expect(member.send).toHaveBeenCalledOnce();
  });

  it('does not award customer/VIP roles for unpaid, partially paid, cancelled or refunded orders', async () => {
    pendingOrder(8_000_000);
    const cancelled = paidOrder();
    db.prepare("UPDATE orders SET status = 'CANCELLED' WHERE order_code = ?").run(cancelled.order_code);
    const refunded = paidOrder();
    db.prepare("UPDATE orders SET status = 'REFUNDED' WHERE order_code = ?").run(refunded.order_code);
    const partial = pendingOrder(3_000_000);
    db.prepare("UPDATE orders SET payment_status = 'PAID', amount_paid = 1 WHERE order_code = ?").run(partial.order_code);
    const { guild, member } = mockDiscord();
    expect(await applyCustomerRoles(guild, customerId)).toMatchObject({ synced: true, applied: [], spent: 0 });
    expect(member.roles.add).not.toHaveBeenCalled();
    expect(getCustomerPurchaseSummary(guildId, customerId).paidOrders).toBe(0);
  });

  it('keeps role failures pending and never DMs during a background retry', async () => {
    paidOrder();
    const { client, member } = mockDiscord();
    member.roles.add.mockRejectedValueOnce(Object.assign(new Error('Missing permissions'), { code: 50013 }));
    expect(await syncCustomerRolesNow(client, guildId, customerId)).toMatchObject({ synced: false, applied: [] });
    expect(job()).toMatchObject({ status: 'PENDING', last_error: '50013', attempts: 1 });
    expect(getCustomerRoleSyncState().queue).toMatchObject({ pending: 1, failed: 1, errors: [{ code: '50013', count: 1 }] });
    expect(JSON.stringify(getCustomerRoleSyncState())).not.toContain(customerId);
    expect(member.send).not.toHaveBeenCalled();
    expect(await processPendingCustomerRoles(client)).toMatchObject({ scanned: 0 });
    db.prepare('UPDATE customer_role_sync_jobs SET retry_at = ?').run(nowIso());
    expect(await processPendingCustomerRoles(client)).toMatchObject({ scanned: 1, synced: 1, pending: 0 });
    expect(member.send).not.toHaveBeenCalled();
  });

  it('coalesces overlapping background scans so startup and scheduler do not duplicate Discord reads', async () => {
    paidOrder();
    backfillCustomerRoleSync();
    const { client, guild, member } = mockDiscord();
    let releaseFetch;
    const fetchGate = new Promise((resolve) => { releaseFetch = resolve; });
    guild.members.fetch.mockImplementation(async () => {
      await fetchGate;
      return member;
    });

    const first = processPendingCustomerRoles(client, { limit: 1 });
    const second = processPendingCustomerRoles(client, { limit: 1 });
    try {
      await vi.waitFor(() => expect(guild.members.fetch).toHaveBeenCalledTimes(1), { timeout: 1000 });
    } finally {
      releaseFetch();
    }
    await expect(first).resolves.toMatchObject({ scanned: 1, synced: 1, pending: 0 });
    await expect(second).resolves.toMatchObject({ scanned: 1, synced: 1, pending: 0 });
  });

  it('uses Store 1 canonical fallback but never applies Store 1 IDs to another guild', () => {
    const { guild } = mockDiscord();
    const canonicalId = '1282637103045279820';
    guild.id = '1282637033340403754';
    expect(resolveCustomerRoleTiers(guild).find((tier) => tier.requireActivity)?.id).toBe(canonicalId);
    guild.id = '1070676180103086132';
    expect(resolveCustomerRoleTiers(guild)).toEqual([]);
    expect(resolveCustomerRoleTiers(guild, { customer_role_id: patronId }).at(-1).id).toBe(patronId);
  });

  it('keeps guild jobs isolated and reports an absent purchaser role configuration for retry', async () => {
    paidOrder();
    const { client, member } = mockDiscord();
    db.prepare('UPDATE guild_settings SET customer_role_id = NULL WHERE guild_id = ?').run(guildId);
    expect(await processPendingCustomerRoles(client)).toMatchObject({ pending: 1, synced: 0 });
    expect(job().last_error).toBe('CUSTOMER_ROLE_NOT_CONFIGURED');
    expect(member.roles.add).not.toHaveBeenCalled();
    queueCustomerRoleSync('1070676180103086132', customerId);
    expect(await processPendingCustomerRoles(client)).toMatchObject({ scanned: 0 });
    expect(db.prepare('SELECT status FROM customer_role_sync_jobs WHERE guild_id = ?').get('1070676180103086132').status).toBe('PENDING');
  });

  it('restores missing roles when a paid customer joins the server later', async () => {
    paidOrder();
    const { client, guild, member } = mockDiscord();
    guild.members.fetch.mockRejectedValueOnce(Object.assign(new Error('Unknown member'), { code: 10007 }));
    expect(await syncCustomerRolesNow(client, guildId, customerId)).toMatchObject({ synced: false, error: 'MEMBER_NOT_FOUND' });
    expect(job().status).toBe('AWAITING_MEMBER');
    expect(getCustomerRoleSyncState().queue).toMatchObject({ pending: 0, synced: 0, failed: 0, awaitingMember: 1, errors: [] });
    const before = job();
    backfillCustomerRoleSync();
    expect(job()).toEqual(before);
    expect(await processPendingCustomerRoles(client)).toMatchObject({ scanned: 0 });
    expect(guild.members.fetch).toHaveBeenCalledTimes(1);
    queueCustomerRoleSync(guildId, customerId);
    expect(await syncCustomerRolesNow(client, guildId, customerId)).toMatchObject({ synced: true });
    expect(member.roles.cache.has(patronId)).toBe(true);
  });

  it('parks legacy misses once, never loses a newer refund and checks just one missed join behind live work', async () => {
    const { client, guild, member } = mockDiscord();
    const order = paidOrder();
    for (let id = 0; id < 139; id++) queueCustomerRoleSync(guildId, '10000000000000' + String(id).padStart(3, '0'));
    db.exec("UPDATE customer_role_sync_jobs SET attempts = 6, last_error = 'MEMBER_NOT_FOUND'");
    db.prepare("UPDATE orders SET status = 'REFUNDED' WHERE order_code = ?").run(order.order_code);
    expect(backfillCustomerRoleSync()).toMatchObject({ pending: 1, awaitingMember: 139, queued: 0 });
    expect(getCustomerRoleSyncState().queue).toMatchObject({ pending: 1, failed: 0, awaitingMember: 139, errors: [] });
    expect(await processPendingCustomerRoles(client)).toMatchObject({ scanned: 1, synced: 1 });
    expect(member.roles.add).not.toHaveBeenCalled();
    expect(guild.members.fetch).toHaveBeenCalledTimes(1);
    db.exec("UPDATE customer_role_sync_jobs SET retry_at = '2001-01-01' WHERE status = 'AWAITING_MEMBER'");
    backfillCustomerRoleSync();
    expect(await processPendingCustomerRoles(client)).toMatchObject({ scanned: 1, synced: 1 });
    expect(getCustomerRoleSyncState().queue.awaitingMember).toBe(138);
    expect(member.send).not.toHaveBeenCalled();
  });

  it('keeps ambiguous member reads and missing access retryable', async () => {
    const { client, guild } = mockDiscord();
    paidOrder();
    guild.members.fetch.mockResolvedValueOnce(null).mockRejectedValueOnce({ code: 50001 });
    for (const last_error of ['MEMBER_FETCH_FAILED', '50001']) {
      await syncCustomerRolesNow(client, guildId, customerId);
      expect(job()).toMatchObject({ status: 'PENDING', last_error });
    }
  });

  it('backfills old web purchases and preserves pending retries across startup', async () => {
    paidOrder();
    db.exec('DELETE FROM customer_role_sync_jobs');
    expect(backfillCustomerRoleSync()).toMatchObject({ scanned: 1, queued: 1 });
    const revision = job().revision;
    expect(backfillCustomerRoleSync()).toMatchObject({ queued: 0, pending: 1 });
    expect(job().revision).toBe(revision);
    expect(await processPendingCustomerRoles(mockDiscord().client)).toMatchObject({ synced: 1 });
  });

  it('keeps recent successes across a fresh service instance and repairs stale roles after 24 hours', async () => {
    paidOrder();
    backfillCustomerRoleSync();
    const { client, guild, member } = mockDiscord();
    await processPendingCustomerRoles(client);
    const successfulJob = job();
    const restarted = await import('../src/services/customerRoleSyncService.js?restart');
    expect(restarted.backfillCustomerRoleSync()).toMatchObject({ queued: 0, unchanged: 1, policyChanged: false });
    expect(job()).toEqual(successfulJob);
    expect(await restarted.processPendingCustomerRoles(client)).toMatchObject({ scanned: 0 });
    expect(guild.members.fetch).toHaveBeenCalledOnce();

    member.roles.cache.clear(); // Drift outside the payment/rejoin event paths.
    db.prepare('UPDATE customer_role_sync_jobs SET updated_at = ?').run(new Date(Date.now() - 25 * 60 * 60_000).toISOString());
    expect(restarted.backfillCustomerRoleSync()).toMatchObject({ queued: 1, unchanged: 0 });
    expect(await restarted.processPendingCustomerRoles(client)).toMatchObject({ synced: 1 });
    expect(member.roles.cache.has(patronId)).toBe(true);
    expect(member.send).not.toHaveBeenCalled();
  });

  it('does not delay a new paid milestone, refund or member rejoin after skipping a recent success', async () => {
    paidOrder();
    backfillCustomerRoleSync();
    const { client, member } = mockDiscord();
    await processPendingCustomerRoles(client);
    expect(backfillCustomerRoleSync()).toMatchObject({ queued: 0, unchanged: 1 });
    const upgrade = paidOrder(1_000_000);
    expect(job().status).toBe('PENDING');
    expect(await syncCustomerRolesNow(client, guildId, customerId, { notify: false })).toMatchObject({ synced: true });
    expect(member.roles.cache.has(vipId)).toBe(true);

    db.prepare("UPDATE orders SET status = 'REFUNDED' WHERE id = ?").run(upgrade.id);
    expect(await processPendingCustomerRoles(client)).toMatchObject({ synced: 1 });
    expect(member.roles.cache.has(vipId)).toBe(false);
    member.roles.cache.clear();
    expect(queueCustomerRoleSync(guildId, customerId)).toBe(true);
    expect(await syncCustomerRolesNow(client, guildId, customerId, { notify: false })).toMatchObject({ synced: true });
    expect([...member.roles.cache.keys()]).toEqual([patronId]);
    expect(member.send).not.toHaveBeenCalled();
  });

  it('invalidates recent success when role policy changes and preserves pending retry backoff', async () => {
    paidOrder(1_000_000);
    backfillCustomerRoleSync();
    const { client, guild, member } = mockDiscord();
    await processPendingCustomerRoles(client);
    const absent = '888888888888888888';
    queueCustomerRoleSync(guildId, absent);
    db.prepare(`UPDATE customer_role_sync_jobs SET attempts = 4, retry_at = '2099-01-01T00:00:00.000Z',
      last_error = 'MEMBER_NOT_FOUND' WHERE customer_id = ?`).run(absent);
    const before = db.prepare('SELECT * FROM customer_role_sync_jobs WHERE customer_id = ?').get(absent);
    const newVip = '999999999999999999';
    guild.roles.cache.set(newVip, { id: newVip });
    upsertGuildConfig({ guild_id: guildId, vip_role_id: newVip, ticket_category_id: '444444444444444444' });
    expect(backfillCustomerRoleSync()).toMatchObject({ queued: 1, pending: 0, awaitingMember: 1, policyChanged: true });
    expect(db.prepare('SELECT * FROM customer_role_sync_jobs WHERE customer_id = ?').get(absent))
      .toEqual({ ...before, status: 'AWAITING_MEMBER', revision: before.revision + 1 });
    expect(await processPendingCustomerRoles(client)).toMatchObject({ scanned: 1, synced: 1 });
    expect(member.roles.cache.has(newVip)).toBe(true);
    expect(member.send).not.toHaveBeenCalled();
    expect(backfillCustomerRoleSync()).toMatchObject({ queued: 0, pending: 0, awaitingMember: 1, unchanged: 1, policyChanged: false });
  });

  it('rescans historical refunds and stale synced jobs without changing money or unrelated roles', async () => {
    const order = paidOrder(1_000_000);
    db.prepare("UPDATE orders SET status = 'REFUNDED' WHERE id = ?").run(order.id);
    db.exec('DELETE FROM customer_role_sync_jobs'); // Historical data predating the queue.
    const { client, member } = mockDiscord();
    const unrelated = '777777777777777777';
    for (const id of [patronId, vipId, unrelated]) member.roles.cache.set(id, { id });
    const financialBefore = db.prepare('SELECT status, payment_status, total_amount, amount_paid FROM orders WHERE id = ?').get(order.id);
    expect(backfillCustomerRoleSync()).toMatchObject({ scanned: 1, queued: 1, skipped: 0 });
    expect(await processPendingCustomerRoles(client)).toMatchObject({ scanned: 1, synced: 1 });
    expect([...member.roles.cache.keys()]).toEqual([unrelated]);
    expect(member.send).not.toHaveBeenCalled();
    expect(db.prepare('SELECT status, payment_status, total_amount, amount_paid FROM orders WHERE id = ?').get(order.id)).toEqual(financialBefore);

    db.prepare('DELETE FROM orders WHERE id = ?').run(order.id);
    expect(backfillCustomerRoleSync(guildId, { force: true })).toMatchObject({ scanned: 1, queued: 1 });
    expect(job().status).toBe('PENDING'); // The historical job is still reconciled.
  });

  it('deduplicates all history, skips non-Discord identities and keeps other guilds and retry backoff intact', () => {
    pendingOrder();
    pendingOrder(50_000); // Same customer's second historical order.
    pendingOrder(75_000, 'web_unlinked');
    const otherGuild = '1070676180103086132';
    queueCustomerRoleSync(otherGuild, customerId);
    queueCustomerRoleSync(guildId, customerId);
    db.prepare("UPDATE customer_role_sync_jobs SET attempts = 4, retry_at = ?, last_error = 'MEMBER_NOT_FOUND' WHERE guild_id = ?")
      .run('2099-01-01T00:00:00.000Z', guildId);
    const before = job();
    expect(backfillCustomerRoleSync()).toMatchObject({ scanned: 1, queued: 0, pending: 0, awaitingMember: 1, skipped: 1 });
    expect(job()).toEqual({ ...before, status: 'AWAITING_MEMBER', revision: before.revision + 1 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM customer_role_sync_jobs').get().n).toBe(2);
    expect(JSON.stringify(getCustomerRoleSyncState())).not.toContain(customerId);
  });

  it('includes service-only historical customers and lets current service eligibility decide their roles', async () => {
    db.prepare(`INSERT INTO viotp_orders (guild_id, customer_id, service_id, service_name, price, request_id, status)
      VALUES (?, ?, 1, 'test service', 15000, 'role-scan-otp', 'CANCELLED')`).run(guildId, customerId);
    db.prepare(`INSERT INTO card_charging_orders (request_id, guild_id, customer_id, telco, code, serial, declared_value, status, created_at, updated_at)
      VALUES ('role-scan-charge', ?, ?, 'test', 'test', 'test', 50000, 'FAILED', ?, ?)`)
      .run(guildId, customerId, nowIso(), nowIso());
    const second = '888888888888888888';
    db.prepare(`INSERT INTO card_buy_orders (request_id, guild_id, customer_id, service_code, value, qty, total_price, status, created_at, updated_at)
      VALUES ('role-scan-buy', ?, ?, 'test', 50000, 1, 50000, 'COMPLETED', ?, ?)`)
      .run(guildId, second, nowIso(), nowIso());
    expect(backfillCustomerRoleSync()).toMatchObject({ scanned: 2, queued: 2, skipped: 0 });
    const { client, guild, member } = mockDiscord();
    const other = { ...member, roles: { cache: new Map(), add: vi.fn(), remove: vi.fn() }, send: vi.fn().mockResolvedValue(null) };
    member.roles.cache.set(patronId, { id: patronId });
    guild.members.fetch.mockImplementation(async ({ user }) => user === second ? other : member);
    expect(await processPendingCustomerRoles(client)).toMatchObject({ scanned: 2, synced: 2 });
    expect(member.roles.remove).toHaveBeenCalledWith(patronId, expect.any(String));
    expect(other.roles.add).toHaveBeenCalledWith(patronId, expect.any(String));
    expect(other.roles.add).not.toHaveBeenCalledWith(vipId, expect.any(String));
  });

  it('rechecks stacked spending tiers and drops only the tiers above the remaining paid history', async () => {
    const top = paidOrder(8_000_000);
    paidOrder(3_000_000);
    const { client, guild, member } = mockDiscord();
    const signature = '1282637470139420694';
    const prestige = '1282637814571466808';
    const sovereign = '1282637775291551776';
    for (const id of [signature, prestige, sovereign]) guild.roles.cache.set(id, { id });
    await syncCustomerRolesNow(client, guildId, customerId);
    expect(new Set(member.roles.cache.keys())).toEqual(new Set([patronId, vipId, signature, prestige, sovereign]));
    db.prepare("UPDATE orders SET status = 'REFUNDED' WHERE id = ?").run(top.id);
    db.exec('DELETE FROM customer_role_sync_jobs');
    backfillCustomerRoleSync();
    await processPendingCustomerRoles(client);
    expect(new Set(member.roles.cache.keys())).toEqual(new Set([patronId, vipId, signature]));
  });

  it('commits wallet debit and the durable role job atomically and rolls both back on failure', () => {
    const order = pendingOrder();
    addWalletBalance(guildId, customerId, order.total_amount, 'TOPUP', 'test', 'wallet-role-topup');
    db.exec(`CREATE TRIGGER fail_test_role_job BEFORE INSERT ON customer_role_sync_jobs
      BEGIN SELECT RAISE(ABORT, 'queue failure'); END;`);
    try {
      expect(() => payOrderWithWallet({ orderCode: order.order_code, guildId, customerId, amount: order.total_amount })).toThrow('queue failure');
      expect(getWalletBalance(guildId, customerId)).toBe(order.total_amount);
      expect(job()).toBeUndefined();
      expect(db.prepare('SELECT payment_status FROM orders WHERE order_code = ?').get(order.order_code).payment_status).toBe('UNPAID');
    } finally { db.exec('DROP TRIGGER fail_test_role_job'); }
    payOrderWithWallet({ orderCode: order.order_code, guildId, customerId, amount: order.total_amount });
    expect(job().status).toBe('PENDING');
    expect(getWalletBalance(guildId, customerId)).toBe(0);
  });

  it('repairs a replayed payment role even when the confirmation staff log already exists', async () => {
    const order = paidOrder();
    recordOrderPayment({ orderCode: order.order_code, provider: 'PAYOS', transactionId: 'replay-role', amount: order.total_amount });
    db.prepare(`INSERT INTO staff_logs (guild_id, action, related_order_code, created_at)
      VALUES (?, 'PAYMENT_CONFIRMED_PENDING_DELIVERY', ?, ?)`).run(guildId, order.order_code, nowIso());
    const { client, member } = mockDiscord();
    const result = await finalizePaidOrder(client, order, { amount: order.total_amount }, 'replay-role', order.order_code);
    expect(result.duplicate).toBe(true);
    expect(member.roles.cache.has(patronId)).toBe(true);
    expect(job().status).toBe('SYNCED');
  });

  it('keeps a newer purchase pending when it arrives during an in-flight role request', async () => {
    paidOrder();
    const { client, member } = mockDiscord();
    member.roles.add.mockImplementationOnce(async (id) => {
      paidOrder(1_000_000);
      member.roles.cache.set(id, { id });
      return member;
    });
    expect(await syncCustomerRolesNow(client, guildId, customerId)).toMatchObject({ synced: false, pending: true });
    expect(job().status).toBe('PENDING');
    await syncCustomerRolesNow(client, guildId, customerId);
    expect(member.roles.cache.has(vipId)).toBe(true);
    expect(job().status).toBe('SYNCED');
  });

  it('removes earned roles after the only paid purchase is refunded', async () => {
    const order = paidOrder(1_000_000);
    const { client, member } = mockDiscord();
    await syncCustomerRolesNow(client, guildId, customerId);
    db.prepare("UPDATE orders SET status = 'REFUNDED' WHERE order_code = ?").run(order.order_code);
    await syncCustomerRolesNow(client, guildId, customerId);
    expect(member.roles.cache.size).toBe(0);
    expect(member.roles.remove).toHaveBeenCalledTimes(2);
  });

  it('grants the role on the actual wallet API despite failed Discord ticket creation and retries without charging twice', async () => {
    const product = db.prepare(`INSERT INTO product_catalog (guild_id, name, price, duration_months, is_active)
      VALUES (?, 'Netflix Web', 75000, 1, 1)`).run(guildId);
    addWalletBalance(guildId, customerId, 75_000, 'TOPUP', 'test', 'wallet-api-topup');
    const { client, member } = mockDiscord();
    const app = express();
    app.locals.discordClient = client;
    app.use(express.json());
    registerBotApiRoutes(app);
    const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    const request = () => fetch(`http://127.0.0.1:${server.address().port}/api/bot/web-orders`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-bot-api-key': process.env.BOT_API_KEY,
        'x-discord-id': customerId, 'x-user-id': 'web-test', 'x-idempotency-key': 'checkout_role_1234567890' },
      body: JSON.stringify({ items: [{ id: String(product.lastInsertRowid), quantity: 1 }], paymentProvider: 'WALLET' }),
    }).then((response) => response.json());
    try {
      expect((await request()).ok).toBe(true);
      await vi.waitFor(() => expect(member.roles.cache.has(patronId)).toBe(true));
      expect((await request()).data.reused).toBe(true);
      expect(member.roles.add).toHaveBeenCalledOnce();
      expect(getWalletBalance(guildId, customerId)).toBe(0);
      expect(db.prepare("SELECT COUNT(*) AS count FROM wallet_transactions WHERE type = 'PAYMENT'").get().count).toBe(1);
    } finally { await new Promise((resolve) => server.close(resolve)); }
  });

  it('stops counting a refunded order on the website, like the Discord rank does', async () => {
    const buyer = '444444444444444444';
    for (let i = 0; i < 5; i++) setOrderStatus(paidOrder(200_000, buyer).order_code, 'COMPLETED');
    const refunded = paidOrder(900_000, buyer);
    pendingOrder(5_000_000, buyer);
    db.prepare("INSERT INTO web_users (id, email, discord_id, role) VALUES ('web-buyer', 'buyer@example.com', ?, 'member')").run(buyer);
    const app = express();
    registerBotApiRoutes(app);
    const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    const get = path => fetch(`http://127.0.0.1:${server.address().port}/api/bot${path}`, {
      headers: { 'x-bot-api-key': process.env.BOT_API_KEY, 'x-discord-id': buyer, 'x-user-id': 'web-buyer' },
    }).then((response) => response.json());
    try {
      const spent = async () => (await get(`/customer/${buyer}`)).data.membership.totalSpent;
      const listed = async () => (await get('/top-customers?limit=50')).data.find((row) => row.customer_id === buyer).total_spent;
      expect([await spent(), await listed(), getCustomerPurchaseSummary(guildId, buyer).spent]).toEqual([1_900_000, 1_900_000, 1_900_000]);
      db.prepare("UPDATE orders SET status = 'REFUNDED' WHERE order_code = ?").run(refunded.order_code);
      expect([await spent(), await listed(), getCustomerPurchaseSummary(guildId, buyer).spent]).toEqual([1_000_000, 1_000_000, 1_000_000]);
      expect(qualifiesForPayLater(guildId, buyer)).toBe(true);
    } finally { await new Promise((resolve) => server.close(resolve)); }
  });

  it('offers pay later only for orders the shop was really paid for', () => {
    const buyer = '555555555555555555';
    for (let i = 0; i < 5; i++) setOrderStatus(paidOrder(100_000, buyer).order_code, 'COMPLETED');
    pendingOrder(5_000_000, buyer);
    expect(qualifiesForPayLater(guildId, buyer)).toBe(false);
    paidOrder(500_000, buyer);
    expect(qualifiesForPayLater(guildId, buyer)).toBe(true);
  });
});

describe('customer role retry delays', () => {
  it('uses a weekly missed-join fallback while other failures stay short', () => {
    expect([1, 2, 3, 4, 5, 6, 9].map((attempts) => retryDelayMinutes('MEMBER_NOT_FOUND', attempts)))
      .toEqual(Array(7).fill(7 * 24 * 60));
    expect([1, 2, 6, 9].map((attempts) => retryDelayMinutes('DISCORD_UNAVAILABLE', attempts))).toEqual([2, 4, 60, 60]);
  });
});
