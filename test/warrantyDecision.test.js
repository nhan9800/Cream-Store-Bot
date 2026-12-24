import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { decideWarranty } from '../src/services/warrantyDecision.js';
import { recordPaidOrderRefund } from '../src/services/paidOrderRefundService.js';
import { getOrderLogStatusLabel } from '../src/utils/formatters.js';

const ticket = { id: 7, status: 'OPEN', ticket_type: 'WARRANTY', customer_id: 'buyer', guild_id: 'shop',
  related_order_code: 'CN_123456', created_at: '2026-01-01T00:00:00Z' };
const ref = { orderCode: ticket.related_order_code, guildId: ticket.guild_id };
let db;
const review = (decision, changes = {}) => decideWarranty(db, { ...ref, reviewerId: 'staff', decision, ticket, ...changes });
const refund = action => recordPaidOrderRefund(db, { ...ref, actorId: 'manager', action });
const getOrder = () => db.prepare('SELECT * FROM orders').get();

beforeEach(() => {
  db = new Database(':memory:');
  db.exec(`CREATE TABLE orders(order_code TEXT PRIMARY KEY, guild_id TEXT, customer_id TEXT, status TEXT,
    payment_status TEXT, amount_paid INTEGER, status_changed_at TEXT, updated_at TEXT, fulfillment_mode TEXT,
    warranty_completed_at TEXT, warranty_completed_by_id TEXT, warranty_count INTEGER DEFAULT 0);
    INSERT INTO orders(order_code,guild_id,customer_id,status,payment_status,amount_paid)
      VALUES ('CN_123456','shop','buyer','WARRANTY_OPEN','PAID',100000);
    CREATE TABLE order_fulfillments(order_code TEXT,status TEXT,lease_until TEXT);`);
});
afterEach(() => db.close());

describe('Warranty ticket and log decisions', () => {
  it.each(['approve', 'reject'])('preserves a customer-confirmed refund on %s, including an older approval', decision => {
    db.exec("UPDATE orders SET warranty_completed_at='2025-01-01', warranty_count=1");
    refund('REFUND_PENDING');
    db.exec(`CREATE TABLE order_refund_cases(id TEXT, order_code TEXT, guild_id TEXT, stage TEXT, pending_status_at TEXT, updated_at TEXT);
      INSERT INTO order_refund_cases SELECT 'case',order_code,guild_id,'READY_TO_PAY',status_changed_at,NULL FROM orders;`);
    const before = getOrder();
    const result = review(decision);
    expect(result.outcome).toBe('blocked');
    expect(result.message).toContain('đã xác nhận thông tin');
    expect(result.message).toContain('/hoantien tra-cuu ma_don:CN_123456');
    expect(result.message).toContain('khách đồng ý');
    expect(result.message).toContain('Rút yêu cầu hoàn tiền');
    expect(getOrder()).toEqual(before);
    expect(db.prepare('SELECT stage FROM order_refund_cases').get().stage).toBe('READY_TO_PAY');
    expect(db.prepare('SELECT COUNT(*) AS n FROM order_status_history').get().n).toBe(1);
    expect(getOrderLogStatusLabel(before)).toContain('CHỜ HOÀN TIỀN');
    // Separate, explicit manager action in the test fixture, never a side effect of the button.
    refund('WITHDRAW_REFUND');
    expect(db.prepare('SELECT stage FROM order_refund_cases').get().stage).toBe('INVALIDATED');
    expect(getOrder().status).toBe('WARRANTY_OPEN');
    expect(review('approve').outcome).toBe('approved');
    expect(getOrder()).toMatchObject({ status: 'COMPLETED', payment_status: 'PAID', amount_paid: 100000, warranty_count: 2 });
  });

  it('blocks a refund opened since the panel was rendered, even without a refund form', () => {
    refund('REFUND_PENDING');
    expect(review('approve')).toMatchObject({ outcome: 'blocked', message: expect.stringContaining('chờ hoàn tiền') });
    expect(review('reject').message).not.toContain('đã xác nhận thông tin');
  });

  it('allows one approval, preserves the original reviewer and refuses other tickets', () => {
    expect(review('approve').outcome).toBe('approved');
    expect(review('approve', { reviewerId: 'other' })).toMatchObject({
      outcome: 'already-approved', order: { warranty_completed_by_id: 'staff', warranty_count: 1 },
    });
    expect(review('reject').outcome).toBe('blocked');
    expect(review('approve', { ticket: { ...ticket, id: 8 } }).outcome).toBe('blocked');
    expect(db.prepare('SELECT COUNT(*) AS n FROM order_status_history').get().n).toBe(1);
  });

  it('never presents a rejection as a successful repair', () => {
    expect(review('reject').outcome).toBe('rejected');
    expect(review('approve').outcome).toBe('blocked');
    expect(review('reject').outcome).toBe('blocked');
    expect(getOrder()).toMatchObject({ warranty_completed_at: null, warranty_count: 0 });
  });

  it.each(['REFUNDED', 'CANCELLED', 'FAILED', 'COMPLETED'])('never closes stale panels for %s', status => {
    db.prepare("UPDATE orders SET status=?, warranty_completed_at='2025-01-01'").run(status);
    expect(review('approve').outcome).toBe('blocked');
    expect(review('reject').outcome).toBe('blocked');
    expect(getOrder().status).toBe(status);
  });

  it.each([{ status: 'CLOSED' }, { guild_id: 'other' }, { customer_id: 'other' }, { related_order_code: 'CN_888888' }])(
    'rejects a stale or mismatched ticket %j', changes => {
      expect(review('approve', { ticket: { ...ticket, ...changes } }).outcome).toBe('blocked');
      expect(getOrder().status).toBe('WARRANTY_OPEN');
    });
});
