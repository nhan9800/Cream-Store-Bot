import fs from 'node:fs';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => Object.assign(process.env, {
  ENV_FILE: '.env.upload-fixture-not-present', DATABASE_PATH: `./data/test-payment-upload-${process.pid}.sqlite`,
  ENCRYPTION_KEY: 'upload-test-only', PAYOS_CLIENT_ID: 'test-client', PAYOS_API_KEY: 'test-key',
  PAYOS_CHECKSUM_KEY: 'test-checksum', PUBLIC_BASE_URL: 'https://bot.example.com',
}));
import { db, initDatabase } from '../src/database/db.js';
import { createTicket } from '../src/services/ticketService.js';
import { createOrder, getOrderByCode, markOrderPaid } from '../src/services/orderService.js';
import { sendOrRefreshPaymentQr, sendVietQRPayment } from '../src/services/paymentService.js';

let sequence = 0;
beforeAll(() => initDatabase());
afterEach(() => vi.restoreAllMocks());
afterAll(() => {
  db.close();
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(process.env.DATABASE_PATH + suffix, { force: true });
});
function fixture(guildId = String(700000000000000000n + BigInt(++sequence))) {
  const code = `CN_${860000 + ++sequence}`;
  const ticket = createTicket({ guildId, channelId: `fixture-${code}`, customerId: '123456789012345678',
    openedById: '123456789012345678', ticketType: 'ORDER' });
  const order = createOrder({ guildId, orderCode: code, ticketId: ticket.id, ticketChannelId: ticket.channel_id,
    customerId: ticket.customer_id, productName: 'Synthetic nonpayable test package', quantity: 1,
    totalAmount: 65000, durationMonths: 1, orderLogChannelId: 'fixture-log', createdById: ticket.customer_id });
  const link = `https://pay.payos.vn/web/fixture-${code}`;
  const expiry = new Date(Date.now() + 86400_000).toISOString();
  db.prepare(`UPDATE orders SET payment_link_id=?,payment_checkout_url=?,payment_qr_code=?,payment_expired_at=? WHERE order_code=?`)
    .run(`fixture-${code}`, link, '000201SYNTHETIC-TEST-NONPAYABLE', expiry, code);
  const message = { id: `card-${code}`, author: { id: 'fixture-bot' }, edit: vi.fn() };
  message.edit.mockResolvedValue(message);
  const channel = { isTextBased: () => true, send: vi.fn().mockResolvedValue(message), messages: { fetch: vi.fn().mockResolvedValue(message) } };
  const guild = { id: guildId, client: { user: message.author }, channels: { fetch: vi.fn().mockResolvedValue(channel) } };
  return { order: getOrderByCode(code), link, expiry, message, channel, guild };
}
const restricted = () => Object.assign(new Error('Access to file uploads has been limited for this guild'), { code: 400001 });
const json = p => JSON.stringify(p.components);

describe('canonical PayOS invoice survives a failed Discord QR upload', () => {
  it('creates one provider invoice and reuses it across the rejected image and recovered card', async () => {
    const f = fixture();
    db.prepare(`UPDATE orders SET payment_link_id=NULL,payment_checkout_url=NULL,payment_qr_code=NULL,payment_expired_at=NULL WHERE order_code=?`)
      .run(f.order.order_code);
    const provider = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ code: '00', data: {
      id: f.order.payment_link_id, orderCode: f.order.payos_order_code, amount: 65000, status: 'PENDING',
      checkoutUrl: f.link, qrCode: '000201SYNTHETIC-TEST-NONPAYABLE', expiredAt: Math.floor(Date.parse(f.expiry) / 1000),
    } }));
    f.channel.send.mockRejectedValueOnce(restricted());
    await sendOrRefreshPaymentQr({ guild: f.guild, orderCode: f.order.order_code });
    expect(provider).toHaveBeenCalledTimes(1);
    expect(provider.mock.calls[0][1].method).toBe('POST');
    expect(getOrderByCode(f.order.order_code)).toMatchObject({ payment_link_id: f.order.payment_link_id,
      payment_checkout_url: f.link, payment_status: 'UNPAID', amount_paid: 0 });
    expect(json(f.channel.send.mock.lastCall[0])).toContain(f.link);
  });

  it('recovers checkout delivery, persists its message and skips further file uploads in that guild', async () => {
    const f = fixture();
    const provider = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('No new invoice or provider lookup expected'));
    f.channel.send.mockRejectedValueOnce(restricted());
    await sendOrRefreshPaymentQr({ guild: f.guild, orderCode: f.order.order_code });
    expect(f.channel.send).toHaveBeenCalledTimes(2);
    expect(f.channel.send.mock.calls[0][0].files).toHaveLength(1);
    const recovered = f.channel.send.mock.calls[1][0];
    expect(recovered.files).toEqual([]);
    expect(json(recovered)).not.toContain('attachment://');
    expect(json(recovered)).toContain(f.link);
    expect(json(recovered)).toContain('Mở QR / Thanh Toán');
    expect(getOrderByCode(f.order.order_code)).toMatchObject({ payment_link_id: f.order.payment_link_id,
      payment_checkout_url: f.link, payment_expired_at: f.expiry, payment_message_id: f.message.id,
      payment_status: 'UNPAID', amount_paid: 0, status: 'PENDING_PAYMENT' });
    const sibling = fixture(f.guild.id);
    await sendOrRefreshPaymentQr({ guild: sibling.guild, orderCode: sibling.order.order_code });
    expect(sibling.channel.send).toHaveBeenCalledTimes(1);
    expect(sibling.channel.send.mock.calls[0][0].files).toEqual([]);
    expect(provider).not.toHaveBeenCalled();
  });

  it('refreshes the same message without posting duplicates after a restricted edit', async () => {
    const f = fixture();
    db.prepare('UPDATE orders SET payment_message_id=? WHERE order_code=?').run(f.message.id, f.order.order_code);
    f.message.edit.mockRejectedValueOnce(restricted());
    await sendOrRefreshPaymentQr({ guild: f.guild, orderCode: f.order.order_code });
    expect(f.message.edit).toHaveBeenCalledTimes(2);
    expect(f.message.edit.mock.lastCall[0]).toMatchObject({ attachments: [], files: [] });
    expect(f.channel.send).not.toHaveBeenCalled();
  });

  it('rechecks receipt state before the no-file retry when payment arrives during the upload', async () => {
    const f = fixture();
    f.channel.send.mockImplementationOnce(async () => {
      markOrderPaid(f.order.order_code, { amountPaid: 65000, transactionId: 'synthetic-local-receipt' });
      throw restricted();
    });
    await expect(sendOrRefreshPaymentQr({ guild: f.guild, orderCode: f.order.order_code }))
      .rejects.toMatchObject({ code: 'PAYMENT_RECONCILIATION_REQUIRED' });
    expect(f.channel.send).toHaveBeenCalledTimes(1);
    expect(getOrderByCode(f.order.order_code).payment_status).toBe('PAID');
  });

  it('preserves the PayOS invoice after an ambiguous edit failure so callers cannot switch providers', async () => {
    const f = fixture();
    db.prepare('UPDATE orders SET payment_message_id=? WHERE order_code=?').run(f.message.id, f.order.order_code);
    f.message.edit.mockRejectedValue(new Error('connection reset after edit'));
    await expect(sendOrRefreshPaymentQr({ guild: f.guild, orderCode: f.order.order_code }))
      .rejects.toMatchObject({ code: 'PAYMENT_DELIVERY_FAILED' });
    expect(f.channel.send).not.toHaveBeenCalled();
    expect(f.message.edit).toHaveBeenCalledTimes(1);
    expect(getOrderByCode(f.order.order_code).payment_link_id).toBe(f.order.payment_link_id);
  });

  it('keeps VietQR visible by its existing provider image URL without repeating an upload', async () => {
    const f = fixture();
    db.prepare(`INSERT INTO guild_settings(guild_id,ticket_category_id,order_log_channel_id,feedback_channel_id,
      bank_alias,bank_bin,bank_account_no,bank_account_name) VALUES (?,'cat','log','feedback','MB','970422','1234567890','TEST FIXTURE')`).run(f.guild.id);
    const image = vi.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: true, arrayBuffer: async () => Buffer.from('synthetic-qr') });
    f.channel.send.mockRejectedValueOnce(restricted());
    await sendVietQRPayment({ guild: f.guild, orderCode: f.order.order_code });
    expect(image).toHaveBeenCalledTimes(1);
    const recovered = f.channel.send.mock.lastCall[0];
    expect(recovered.files).toEqual([]);
    expect(json(recovered)).not.toContain('attachment://');
    expect(json(recovered)).toContain('https://img.vietqr.io/image/970422-1234567890-compact2.png');
    expect(getOrderByCode(f.order.order_code)).toMatchObject({ payment_status: 'UNPAID', amount_paid: 0, total_amount: 65000 });
  });
});
