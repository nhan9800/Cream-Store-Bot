import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ensureRefundCases } from '../src/services/geminiRefundService.js';
import { ensureRefundLedger, getActiveRefund, voidRefundLedgerRow } from '../src/services/refundLedgerService.js';
import { settleRefundTicket } from '../src/services/refundTicketNoticeService.js';

const CODE = 'CN_123456';
const QUOTE = JSON.stringify({ kind: 'STANDARD', reasonCode: 'SHOP_FAULT', paid: 100000, fee: 0, feeBps: 0, usageDeduction: 0, refund: 100000 });

describe('telling the customer that a refund was transferred', () => {
  let db, guild, channel, card;
  const allow = value => ({ has: () => value });
  beforeEach(() => {
    db = new Database(':memory:');
    db.exec(`CREATE TABLE orders(order_code TEXT,guild_id TEXT,customer_id TEXT,status TEXT,status_changed_at TEXT,product_name TEXT,
      duration_months INTEGER,duration_days INTEGER,ticket_channel_id TEXT);
      CREATE TABLE tickets(id INTEGER,channel_id TEXT,guild_id TEXT,customer_id TEXT,related_order_code TEXT,status TEXT,ticket_type TEXT);
      INSERT INTO orders VALUES ('${CODE}','shop','buyer','REFUNDED','later','Netflix',1,NULL,'private');
      INSERT INTO tickets VALUES (1,'private','shop','buyer',NULL,'OPEN','ORDER');`);
    ensureRefundCases(db);
    ensureRefundLedger(db);
    db.prepare(`INSERT INTO order_refund_cases(id,order_code,guild_id,customer_id,stage,quote_json,pending_status_at,created_at,updated_at,
      ticket_notice_state,ticket_notice_channel_id,ticket_notice_message_id) VALUES ('case',?,'shop','buyer','PAID',?,'frozen','now','now','SENT','private','card')`).run(CODE, QUOTE);
    record();
    card = { author: { id: 'bot' }, edit: vi.fn().mockResolvedValue({}) };
    channel = { id: 'private', guildId: 'shop', type: 0, send: vi.fn().mockResolvedValue({ id: 'sent', channelId: 'private' }),
      messages: { fetch: vi.fn().mockResolvedValue(card) }, permissionsFor: target => allow(target.id !== 'shop'),
      permissionOverwrites: { cache: new Map([['buyer', { id: 'buyer', type: 1, allow: allow(true) }]]) } };
    guild = { id: 'shop', client: { user: { id: 'bot' } }, members: { fetch: async id => ({ id }) },
      roles: { everyone: { id: 'shop' }, fetch: async () => null }, channels: { fetch: vi.fn(async () => channel) } };
  });
  afterEach(() => db.close());
  const record = (customer = 'buyer') => db.prepare(`INSERT INTO order_refunds(order_code,guild_id,customer_id,paid_amount,refund_amount,retained_amount,reason_code,source,refunded_at,created_at)
    VALUES (?,'shop',?,100000,100000,0,'SHOP_FAULT','REFUND_CASE','2026-12-27T00:00:00Z','2026-12-27T00:00:00Z')`).run(CODE, customer);
  const settle = () => settleRefundTicket(db, { orderCode: CODE, guild, guildConfig: {} });

  it('tells the customer once in the private ticket and switches the old card off', async () => {
    expect(await settle()).toContain('Đã báo khách trong ticket <#private>');
    expect(JSON.stringify(channel.send.mock.lastCall[0].components.map(c => c.toJSON()))).toContain('100.000');
    expect(channel.send.mock.lastCall[0].allowedMentions).toEqual({ users: ['buyer'], parse: [] });
    expect(JSON.stringify(card.edit.mock.lastCall[0].components.map(c => c.toJSON()))).not.toContain('refund:bank');
    expect(await settle()).toContain('từ trước');
    expect(channel.send).toHaveBeenCalledTimes(1);
  });

  it('claims once when two managers record at the same time, and a new refund is announced again', async () => {
    await Promise.all([settle(), settle()]);
    expect(channel.send).toHaveBeenCalledTimes(1);
    voidRefundLedgerRow(db, { orderCode: CODE, actorId: 'm', reason: 'Mở lại' });
    record();
    await settle();
    expect(channel.send).toHaveBeenCalledTimes(2);
  });

  it('retries only what Discord clearly refused', async () => {
    channel.send.mockRejectedValueOnce(Object.assign(new Error('Missing Access'), { code: 50001 }));
    expect(await settle()).toContain('Chưa báo được');
    expect(await settle()).toContain('Đã báo khách');
    db.exec('UPDATE order_refunds SET customer_notice_at=NULL');
    channel.send.mockRejectedValueOnce(Object.assign(new Error('socket'), { code: 'ECONNRESET' }));
    expect(await settle()).toContain('Chưa báo được');
    expect(await settle()).toContain('từ trước');
  });

  it('never posts in a shared or closed ticket', async () => {
    channel.permissionsFor = () => allow(true);
    expect(await settle()).toContain('Không thấy ticket riêng');
    db.exec("UPDATE tickets SET status='CLOSED'");
    expect(await settle()).toContain('Không thấy ticket riêng');
    expect(channel.send).not.toHaveBeenCalled();
    expect(card.edit).not.toHaveBeenCalled();
    expect(getActiveRefund(db, CODE).customer_notice_at).toBeNull();
  });

  it('only closes the card when the request was withdrawn, and leaves Telegram customers to the Telegram bot', async () => {
    db.exec("DELETE FROM order_refunds; UPDATE order_refund_cases SET stage='INVALIDATED'; UPDATE orders SET status='COMPLETED'");
    expect(await settle()).toBeNull();
    expect(JSON.stringify(card.edit.mock.lastCall[0].components.map(c => c.toJSON()))).toContain('đã đóng');
    record('99000000000000000042');
    expect(await settle()).toContain('Telegram');
    expect(channel.send).not.toHaveBeenCalled();
  });
});
