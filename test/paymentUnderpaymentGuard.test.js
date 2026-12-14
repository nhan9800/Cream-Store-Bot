import fs from 'node:fs';
import { createHmac } from 'node:crypto';
import { createBookingPaymentOrder } from '../src/services/bookingPaymentService.js';
import { handlePayOSWebhook } from '../src/services/paymentService.js';
import path from 'node:path';
import express from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const databasePath = vi.hoisted(() => {
  const value = `./data/test-underpayment-${process.pid}-${Date.now()}.sqlite`;
  Object.assign(process.env, { ENV_FILE: '.env.underpayment-not-present', DATABASE_PATH: value,
    ENCRYPTION_KEY: 'test-underpayment-key', BOT_API_KEY: 'test-audit-key',
    PAYOS_CLIENT_ID: 'test-client', PAYOS_API_KEY: 'test-api', PAYOS_CHECKSUM_KEY: 'test-checksum',
    GUILD_ID: '987654321098765432', PUBLIC_BASE_URL: 'https://bot.example.com' });
  return value;
});

import { db, initDatabase } from '../src/database/db.js';
import { createTicket } from '../src/services/ticketService.js';
import { createOrder, getOrderByCode, markOrderPaid, payOrderWithWallet, recordOrderPayment } from '../src/services/orderService.js';
import { addWalletBalance } from '../src/services/walletService.js';
import { createOrLoadPayOSLink, finalizePaidOrder, getPayOSReceivedAmount, sendOrRefreshPaymentQr, syncPaymentStatusFromPayOS } from '../src/services/paymentService.js';
import { auditOrderPayment } from '../src/services/paymentIncidentAuditService.js';
import { registerBotApiRoutes } from '../src/services/botApiRoutes.js';
import { createBookingLedger } from '../src/services/bookingLedgerService.js';
import { STORE_TWO_GUILD_ID } from '../src/utils/locale.js';

let sequence = 0;
function pendingOrder() {
  const code = `CN_${940000 + ++sequence}`;
  const ticket = createTicket({ guildId: process.env.GUILD_ID, channelId: `web-${code}`,
    customerId: '123456789012345678', openedById: '123456789012345678', ticketType: 'ORDER' });
  return createOrder({ orderCode: code, guildId: ticket.guild_id, ticketId: ticket.id,
    ticketChannelId: ticket.channel_id, customerId: ticket.customer_id, productName: 'Locket Gold',
    quantity: 1, totalAmount: 150_000, durationMonths: 12, orderLogChannelId: 'unavailable',
    createdById: ticket.customer_id });
}

function pendingBooking(shared = false) {
  const guildId = STORE_TWO_GUILD_ID;
  const customerId = '123456789012345678';
  const actorId = '123456789012345679';
  const ticket = createTicket({ guildId, channelId: String(123456789012348000n + BigInt(++sequence)), customerId,
    openedById: customerId, ticketType: 'BOOKING' });
  const ledger = createBookingLedger(db);
  ledger.createSession({ guildId, ticketId: ticket.id, service: 'voice', startsAt: Date.now() + 60_000, durationMinutes: 30 });
  ledger.assignHost({ guildId, ticketId: ticket.id, actorId, hostId: '123456789012345681' });
  const invoice = ledger.createInvoice({ guildId, ticketId: ticket.id, actorId, hourlyPrice: 100_000, hourlyWage: 60_000,
    createPaymentOrder: shared ? createBookingPaymentOrder(guildId, ticket.id, actorId)
      : ({ amount, ticketChannelId }) => createOrder({ guildId, ticketId: ticket.id, ticketChannelId, customerId,
      orderCode: 'CN_938155', productName: 'Cenar Booking', serviceType: 'service', quantity: 1, totalAmount: amount,
      orderLogChannelId: ticketChannelId, createdById: actorId }),
  });
  db.prepare('UPDATE orders SET payment_link_id=? WHERE id=?').run('booking-pay-link', invoice.order_id);
  return { guildId, customerId, ticket, ledger, invoice, order: getOrderByCode(invoice.order_code) };
}

function mockPayOS(order, overrides = {}) {
  return vi.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: true, status: 200,
    json: async () => ({ code: '00', data: { id: 'payos-test-link', orderCode: order.payos_order_code,
      status: 'PAID', amount: 150_000, ...overrides } }) });
}

function assertUntouched(order, client) {
  expect(getOrderByCode(order.order_code)).toMatchObject({ payment_status: 'UNPAID',
    amount_paid: 0, status: 'PENDING_PAYMENT', paid_at: null });
  for (const table of ['payment_events', 'order_fulfillments', 'order_delivery_items', 'customer_role_sync_jobs']) {
    expect(db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get().count).toBe(0);
  }
  if (client) {
    expect(client.guilds.fetch).not.toHaveBeenCalled();
    expect(client.users.fetch).not.toHaveBeenCalled();
  }
}

describe('real receipt required before confirming an order', () => {
  beforeAll(() => initDatabase());
  beforeEach(() => {
    vi.restoreAllMocks();
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='booking_invoices'").get()) {
      db.exec('DELETE FROM booking_auto_reservations; DELETE FROM booking_auto_slots;');
      db.exec('DELETE FROM booking_invoices; DELETE FROM booking_sessions;');
    }
    db.exec(`DELETE FROM order_delivery_items; DELETE FROM order_fulfillments;
      DELETE FROM payment_events; DELETE FROM staff_logs; DELETE FROM wallet_transactions; DELETE FROM wallet_topup_orders; DELETE FROM orders;
      DELETE FROM customer_role_sync_jobs; DELETE FROM customer_profiles; DELETE FROM product_catalog;`);
  });
  afterAll(() => {
    vi.restoreAllMocks();
    db.close();
    for (const suffix of ['', '-wal', '-shm']) fs.rmSync(`${path.resolve(databasePath)}${suffix}`, { force: true });
  });

  it('never rounds a 90k receipt up to a 150k purchase', () => {
    const order = pendingOrder();
    expect(() => markOrderPaid(order.order_code, { amountPaid: 90_000, transactionId: 'short-receipt' }))
      .toThrow(expect.objectContaining({ code: 'INSUFFICIENT_PAYMENT' }));
    assertUntouched(order);
  });

  it.each([undefined, null, NaN, Infinity, -1, 0, true, '', 'garbage', 150_000.5])(
    'rejects an invalid actual amount %s before recording any payment', (amount) => {
      const order = pendingOrder();
      expect(() => recordOrderPayment({ orderCode: order.order_code, provider: 'PAYOS',
        transactionId: 'invalid', amount })).toThrow(expect.objectContaining({ code: 'INVALID_PAYMENT_AMOUNT' }));
      assertUntouched(order);
    });

  it('blocks finalization before role grants, stock delivery and Discord confirmations', async () => {
    const order = pendingOrder();
    const client = { guilds: { fetch: vi.fn() }, users: { fetch: vi.fn() } };
    await expect(finalizePaidOrder(client, order, { amount: 90_000 }, 'underpaid', 'bank'))
      .rejects.toMatchObject({ code: 'INSUFFICIENT_PAYMENT' });
    assertUntouched(order, client);
  });

  it('reads the committed total when a price changed after the caller loaded the order', async () => {
    const order = pendingOrder();
    db.prepare('UPDATE orders SET total_amount = 200000 WHERE order_code = ?').run(order.order_code);
    await expect(finalizePaidOrder({}, order, { amount: 150_000 }, 'stale-price', 'bank'))
      .rejects.toMatchObject({ code: 'INSUFFICIENT_PAYMENT' });
    assertUntouched(order);
  });

  it('preserves the actual received amount, including overpayments', () => {
    const order = pendingOrder();
    const result = recordOrderPayment({ orderCode: order.order_code, provider: 'PAYOS',
      transactionId: 'overpaid', amount: 160_000, rawPayload: { amount: 160_000 } });
    expect(result.updated).toMatchObject({ payment_status: 'PAID', amount_paid: 160_000 });
    expect(db.prepare('SELECT amount FROM payment_events WHERE order_code = ?').get(order.order_code).amount).toBe(160_000);
  });

  it('settles a signed shared-merchant receipt once and ignores colliding descriptions, links and amounts', async () => {
    const other = pendingOrder();
    const { guildId, ticket, invoice, order, ledger } = pendingBooking(true);
    expect(order.payos_order_code).toBe(7_000_000_000_000 + invoice.id);
    const client = { guilds: { fetch: vi.fn() }, users: { fetch: vi.fn() } };
    function send(changes = {}, tamper = false) {
      const data = { orderCode: invoice.provider_order_code, paymentLinkId: 'booking-pay-link', amount: 50_000,
        code: '00', reference: 'shared-test', description: other.order_code, ...changes };
      const message = Object.keys(data).sort().map(key => key + '=' + data[key]).join('&');
      const signature = createHmac('sha256', 'test-checksum').update(message).digest('hex');
      return handlePayOSWebhook({ client, body: { data, success: true, signature: tamper ? '0'.repeat(64) : signature } });
    }
    expect((await send({}, true)).status).toBe(400);
    await send({ orderCode: order.payos_order_code + 500 });
    await send({ paymentLinkId: 'unrelated' });
    await send({ amount: 49_999 });
    await send({ amount: 50_001 });
    await send({ code: '01' });
    assertUntouched(order, client);
    assertUntouched(other, client);
    expect((await send()).body.order_code).toBe(order.order_code);
    expect((await send()).body.message).toMatch(/Duplicate/);
    expect(getOrderByCode(other.order_code).payment_status).toBe('UNPAID');
    expect(getOrderByCode(order.order_code).payment_code).toBe(order.order_code);
    expect(ledger.listInvoices(guildId, ticket.id)[0].status).toBe('PAID');
    expect(db.prepare('SELECT COUNT(*) AS n FROM payment_events').get().n).toBe(1);
  });

  it('respects the switch and builds Store 2 return URLs only for new Booking bills', async () => {
    const { order } = pendingBooking(true);
    db.prepare('UPDATE orders SET payment_link_id=NULL WHERE id=?').run(order.id);
    const fresh = getOrderByCode(order.order_code);
    const provider = mockPayOS(fresh, { status: 'PENDING', amount: 50_000, checkoutUrl: 'https://pay.payos.vn/web/test' });
    try {
      vi.stubEnv('BOOKING_PAYOS_ENABLED', 'false');
      await expect(createOrLoadPayOSLink(fresh)).rejects.toMatchObject({ code: 'BOOKING_PAYMENTS_DISABLED' });
      expect(provider).not.toHaveBeenCalled();
      vi.stubEnv('BOOKING_PAYOS_ENABLED', 'true');
      await createOrLoadPayOSLink(fresh);
      expect(JSON.parse(provider.mock.calls[0][1].body)).toMatchObject({ orderCode: fresh.payos_order_code,
        returnUrl: 'https://bot.example.com/store2/payments/payos/return',
        cancelUrl: 'https://bot.example.com/store2/payments/payos/cancel' });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('settles a dedicated booking from its exact PayOS link without enqueuing commerce delivery', async () => {
    const { guildId, customerId, ticket, ledger, order } = pendingBooking();
    const receipt = { amount: 50_000, orderCode: order.payos_order_code, paymentLinkId: 'booking-pay-link' };
    const client = { guilds: { fetch: vi.fn() }, users: { fetch: vi.fn() } };
    await expect(finalizePaidOrder(client, order, { ...receipt, paymentLinkId: 'unrelated' }, 'wrong', 'bank'))
      .rejects.toMatchObject({ code: 'BOOKING_PAYMENT_IDENTITY_MISMATCH' });
    assertUntouched(order, client);
    expect(() => payOrderWithWallet({ guildId, customerId, orderCode: order.order_code, amount: 50_000 }))
      .toThrow(expect.objectContaining({ code: 'PAYMENT_METHOD_LOCKED' }));
    await expect(finalizePaidOrder(client, order, receipt, 'correct', 'bank')).resolves.toMatchObject({ duplicate: false });
    expect(ledger.listInvoices(guildId, ticket.id)[0].status).toBe('PAID');
    expect(db.prepare('SELECT COUNT(*) AS count FROM order_fulfillments').get().count).toBe(0);
    expect(client.guilds.fetch).not.toHaveBeenCalled();
  });

  it('renders the private booking invoice without fabricating a QR from an order reference', async () => {
    const { guildId, ticket, invoice, order } = pendingBooking();
    const checkout = 'https://pay.payos.vn/web/test-booking';
    db.prepare('UPDATE orders SET payment_checkout_url=?, payment_expired_at=? WHERE id=?')
      .run(checkout, new Date(Date.now() + 30 * 60_000).toISOString(), invoice.order_id);
    const posted = { id: 'booking-invoice-message', author: { id: 'booking-bot' }, edit: vi.fn() };
    const channel = { type: 0, guildId, permissionsFor: () => ({ has: () => false }),
      isTextBased: () => true, send: vi.fn(async () => posted),
      messages: { fetch: vi.fn(async () => posted) } };
    posted.edit.mockResolvedValue(posted);
    const guild = { id: guildId, client: { user: posted.author }, roles: { everyone: {} }, channels: { fetch: vi.fn(async () => channel) } };
    const noNetwork = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected provider call'));

    await sendOrRefreshPaymentQr({ guild, orderCode: order.order_code });
    expect(guild.channels.fetch).toHaveBeenCalledWith(ticket.channel_id);
    const first = channel.send.mock.lastCall[0];
    expect(first.files[0].name).toBe('cenar-booking.png');
    expect(first.allowedMentions).toEqual({ parse: [] });
    const components = first.components[0].toJSON().components;
    expect(components[0].content).toContain('50.000 VND');
    expect(components.find(item => item.type === 1).components).toEqual([
      expect.objectContaining({ url: checkout, label: 'Mở thanh toán PayOS' }),
    ]);
    expect(JSON.stringify(components)).not.toMatch(/Có mã QR PayOS|payment:regen|queue:view/);

    db.prepare('UPDATE orders SET payment_qr_code=? WHERE id=?').run('000201010212PAYOSFIXTURE', invoice.order_id);
    await sendOrRefreshPaymentQr({ guild, orderCode: order.order_code });
    const refreshed = posted.edit.mock.lastCall[0];
    expect(refreshed.files[0].name).toBe('cenar-booking.png');
    expect(refreshed.attachments).toEqual([]);
    expect(refreshed.components[0].toJSON().components.find(item => item.type === 12).items[0]).toMatchObject({
      media: { url: 'attachment://cenar-booking.png' }, description: expect.stringContaining('Có mã QR PayOS'),
    });
    expect(channel.send).toHaveBeenCalledTimes(1);
    expect(noNetwork).not.toHaveBeenCalled();
    expect(getOrderByCode(order.order_code).payment_status).toBe('UNPAID');
  });

  it('caps PayOS checkout at the booking hold and rejects cached links once it expires', async () => {
    const { guildId, ticket, order } = pendingBooking();
    const deadline = (Math.floor(Date.now() / 1000) + 900) * 1000;
    const slot = db.prepare(`INSERT INTO booking_auto_slots(guild_id,host_id,service,starts_at,duration_minutes,hourly_price,
      hourly_wage,created_by_id,created_at) VALUES (?,?, 'voice', ?,30,100000,60000,?,?)`)
      .run(guildId, '123456789012345681', deadline + 3600_000, '123456789012345679', Date.now()).lastInsertRowid;
    db.prepare('INSERT INTO booking_auto_reservations VALUES (?,?,?,?,?)')
      .run(ticket.id, slot, '123456789012345699', deadline, Date.now());
    db.prepare('UPDATE orders SET payment_link_id=NULL WHERE id=?').run(order.id);
    vi.stubEnv('BOOKING_PAYOS_ENABLED', 'true');
    try {
      const provider = mockPayOS(order, { status: 'PENDING', amount: 50_000, expiredAt: deadline / 1000 + 60,
        checkoutUrl: 'https://pay.payos.vn/web/test-booking' });
      const result = await createOrLoadPayOSLink(getOrderByCode(order.order_code));
      expect(JSON.parse(provider.mock.calls[0][1].body).expiredAt).toBeLessThanOrEqual(deadline / 1000);
      expect(Date.parse(result.payment_expired_at)).toBe(deadline);
      db.prepare('UPDATE booking_auto_reservations SET checkout_expires_at=? WHERE ticket_id=?').run(Date.now() - 1000, ticket.id);
      await expect(createOrLoadPayOSLink(result)).rejects.toMatchObject({ code: 'BOOKING_HOLD_EXPIRED' });
      expect(provider).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('does not re-deliver a legacy paid order on replay of its short receipt', async () => {
    const order = pendingOrder();
    db.prepare("UPDATE orders SET payment_status = 'PAID', amount_paid = 150000 WHERE order_code = ?").run(order.order_code);
    db.prepare(`INSERT INTO payment_events (order_code, provider, transaction_id, amount, raw_payload, created_at)
      VALUES (?, 'PAYOS', 'legacy-short', 90000, '{"amount":90000}', CURRENT_TIMESTAMP)`).run(order.order_code);
    await expect(finalizePaidOrder({}, getOrderByCode(order.order_code), { amount: 90_000 }, 'legacy-short', 'bank'))
      .rejects.toMatchObject({ code: 'INSUFFICIENT_PAYMENT' });
    expect(db.prepare('SELECT COUNT(*) AS count FROM order_fulfillments').get().count).toBe(0);
    expect(db.prepare('SELECT COUNT(*) AS count FROM payment_events').get().count).toBe(1);
  });

  it.each([
    { amountPaid: 90_000, transactions: [{ amount: 90_000, reference: 'short' }] },
    {},
    { transactions: [{ amount: 90_000, reference: 'same' }, { amount: 90_000, reference: 'same' }] },
  ])('never uses invoice amount as proof of a full receipt: %j', async (info) => {
    const order = pendingOrder();
    mockPayOS(order, info);
    const client = { guilds: { fetch: vi.fn() }, users: { fetch: vi.fn() } };
    await expect(syncPaymentStatusFromPayOS({ client, orderCode: order.order_code }))
      .rejects.toMatchObject({ name: 'OrderPaymentError' });
    assertUntouched(order, client);
  });

  it('rejects a paid response for another invoice', async () => {
    const order = pendingOrder();
    mockPayOS(order, { orderCode: order.payos_order_code + 1, amountPaid: 150_000 });
    await expect(syncPaymentStatusFromPayOS({ client: {}, orderCode: order.order_code }))
      .rejects.toMatchObject({ code: 'PAYMENT_IDENTITY_MISMATCH' });
    assertUntouched(order);
  });

  it('confirms a matching invoice using amountPaid and ignores a different invoice value', async () => {
    const order = pendingOrder();
    mockPayOS(order, { amount: 90_000, amountPaid: 150_000 });
    const client = { guilds: { fetch: vi.fn().mockResolvedValue(null) }, users: { fetch: vi.fn() } };
    await expect(syncPaymentStatusFromPayOS({ client, orderCode: order.order_code })).resolves.toMatchObject({ synced: true });
    expect(getOrderByCode(order.order_code)).toMatchObject({ payment_status: 'PAID', amount_paid: 150_000 });
  });

  it('uses distinct transaction receipts only when amountPaid is absent', () => {
    expect(getPayOSReceivedAmount({ amount: 150_000 })).toBeNull();
    expect(getPayOSReceivedAmount({ amountPaid: 0, transactions: [{ amount: 150_000, reference: 'a' }] })).toBe(0);
    expect(getPayOSReceivedAmount({ transactions: [{ amount: 90_000, reference: 'a' },
      { amount: 60_000, reference: 'b' }, { amount: 60_000, reference: 'b' }] })).toBe(150_000);
    expect(getPayOSReceivedAmount({ transactions: [{ amount: -1, reference: 'a' }] })).toBeNull();
  });

  it('audits legacy short receipts without changing data or exposing private fields', async () => {
    const order = pendingOrder();
    db.prepare("UPDATE orders SET payment_status = 'PAID', amount_paid = 150000 WHERE order_code = ?").run(order.order_code);
    db.prepare(`INSERT INTO payment_events (order_code, provider, transaction_id, amount, raw_payload, created_at)
      VALUES (?, 'PAYOS', 'private-bank-reference', 90000, ?, CURRENT_TIMESTAMP)`).run(order.order_code,
      JSON.stringify({ amount: 90_000, accountNumber: 'private-bank-account' }));
    mockPayOS(order, { amount: 90_000, amountPaid: 90_000, amountRemaining: 0 });
    const before = getOrderByCode(order.order_code);
    const result = await auditOrderPayment(order.order_code);
    expect(result).toMatchObject({ order: { totalAmount: 150_000, recordedPaidAmount: 150_000 },
      payos: { invoiceAmount: 90_000, receivedAmount: 90_000 }, findings: {
        confirmedWithoutFullRecordedReceipt: true, providerShowsShortfall: true,
        recentPayosOrdersWithShortReceiptEvidence: 1 } });
    expect(getOrderByCode(order.order_code)).toEqual(before);
    const serialized = JSON.stringify(result);
    for (const privateValue of [order.customer_id, 'private-bank-account', 'private-bank-reference', 'raw_payload']) {
      expect(serialized).not.toContain(privateValue);
    }
  });

  it('requires the bot API key for incident diagnostics', async () => {
    const order = pendingOrder();
    const app = express();
    registerBotApiRoutes(app);
    const server = await new Promise((resolve) => {
      const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
    });
    try {
      const url = `http://127.0.0.1:${server.address().port}/api/bot/payment-audit/${order.order_code}`;
      expect((await fetch(url)).status).toBe(401);
      const localFetch = globalThis.fetch;
      mockPayOS(order, { amountPaid: 150_000 });
      const response = await localFetch(url, { headers: { 'x-bot-api-key': process.env.BOT_API_KEY } });
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(await response.json()).toMatchObject({ ok: true, data: { order: { totalAmount: 150_000 } } });
    } finally { await new Promise((resolve) => server.close(resolve)); }
  });

  it('distinguishes a full wallet debit from a smaller bank topup and the preceding balance', async () => {
    const order = pendingOrder();
    addWalletBalance(order.guild_id, order.customer_id, 60_000, 'TOPUP', 'private historical note', 'earlier-credit');
    db.prepare(`INSERT INTO wallet_topup_orders (topup_code, guild_id, customer_id, amount, payos_order_code, status, created_at)
      VALUES ('private-topup-code', ?, ?, 90000, 999123, 'PAID', CURRENT_TIMESTAMP)`).run(order.guild_id, order.customer_id);
    addWalletBalance(order.guild_id, order.customer_id, 90_000, 'TOPUP', 'private recent note', 'private-topup-code');
    payOrderWithWallet({ orderCode: order.order_code, guildId: order.guild_id, customerId: order.customer_id, amount: 150_000 });
    mockPayOS({ payos_order_code: 999123 }, { amount: 90_000, amountPaid: 90_000 });
    const result = await auditOrderPayment(order.order_code);
    expect(result).toMatchObject({ wallet: { debitFound: true, debitCount: 1, deductedAmount: 150_000,
      ledgerBalanceBefore: 150_000, ledgerBalanceAfter: 0, storedBalance: 0, ledgerMatchesStoredBalance: true,
      topups: expect.arrayContaining([expect.objectContaining({ creditedAmount: 90_000, declaredAmount: 90_000,
        providerReceipt: expect.objectContaining({ identityMatches: true, receivedAmount: 90_000 }) })]) },
      findings: { walletDebitMatchesTotal: true } });
    const serialized = JSON.stringify(result);
    for (const value of [order.customer_id, 'private-topup-code', 'private historical note', 'private recent note']) {
      expect(serialized).not.toContain(value);
    }
  });
});
