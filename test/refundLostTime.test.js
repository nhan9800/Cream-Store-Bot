import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('../src/utils/emojiHelper.js', () => ({
  createEmojiResolver: () => { const slots = new Map(); return (slot) => { if (!slots.has(slot)) slots.set(slot, String(100000000000000000n + BigInt(slots.size))); return `<:t_${slot}:${slots.get(slot)}>`; }; },
  withButtonEmoji: (button) => button,
}));
import { openStandardRefundCase } from '../src/services/refundCaseService.js';
import { previewOrderRefund, quoteStandardRefund } from '../src/services/refundLedgerService.js';
import { quoteCard } from '../src/services/refundManagerCards.js';
import { buildRefundOffer } from '../src/services/refundPresentation.js';
import { parseVietnamTime, refundDays, refundTimeline } from '../src/utils/refundTime.js';

const DAY = 86_400_000;
const day = (n) => new Date(Date.UTC(2026, 0, 1 + n)).toISOString();
const base = {
  order_code: 'CN_100001', guild_id: 'shop', customer_id: '223456789012345678', product_name: 'YouTube Premium 1 Tháng', status: 'COMPLETED',
  payment_status: 'PAID', amount_paid: 300000, total_amount: 300000, quantity: 1, completed_at: day(0), expiry_at: day(30), duration_months: 1,
  created_at: day(0), status_changed_at: day(0),
};
let db;
const events = (...list) => list.forEach(([status, at, reason = null]) => db.prepare(
  'INSERT INTO order_status_history (order_code, old_status, new_status, reason, created_at) VALUES (?,NULL,?,?,?)').run(base.order_code, status, reason, day(at)));
const order = () => db.prepare('SELECT * FROM orders').get();
const quote = (extra) => previewOrderRefund(db, order(), { reasonCode: 'SHOP_FAULT', ...extra });
const adds = (q) => { const t = refundTimeline(q); expect(t.used + t.lost + t.waited + t.left).toBe(t.total); return q; };
const text = (payload) => JSON.stringify(payload.components.map((c) => c.toJSON()));

beforeEach(() => {
  db = new Database(':memory:');
  db.exec(`CREATE TABLE orders(order_code TEXT PRIMARY KEY, guild_id TEXT, customer_id TEXT, product_name TEXT, status TEXT, quantity INTEGER,
    payment_status TEXT, amount_paid INTEGER, total_amount INTEGER, completed_at TEXT, delivered_at TEXT, expiry_at TEXT,
    duration_months INTEGER, duration_days INTEGER, created_at TEXT, status_changed_at TEXT, updated_at TEXT, fulfillment_mode TEXT);
    CREATE TABLE order_fulfillments(order_code TEXT, status TEXT, lease_until TEXT);
    CREATE TABLE order_status_history(id INTEGER PRIMARY KEY, order_code TEXT, old_status TEXT, new_status TEXT, reason TEXT, actor_id TEXT, created_at TEXT);`);
  db.prepare(`INSERT INTO orders (${Object.keys(base).join(',')}) VALUES (${Object.keys(base).map(() => '?').join(',')})`).run(...Object.values(base));
});
afterEach(() => db.close());

describe('time lost before the buyer reported the fault', () => {
  it('bills only the days that worked: broken on day 10, reported on day 20', () => {
    events(['WARRANTY_OPEN', 20]);
    expect(quote({ cutoffAt: day(20) })).toMatchObject({ usedDays: 20, refund: 100000 });
    const q = adds(quote({ cutoffAt: day(20), failedAt: day(10) }));
    expect(q).toMatchObject({ usedDays: 10, lostMs: 10 * DAY, downtimeMs: 0, usageDeduction: 100000, refund: 200000, failedAt: day(10) });
  });

  it('counts used, lost and waiting days once each', () => {
    events(['WARRANTY_OPEN', 12], ['REFUND_PENDING', 25]);
    expect(adds(quote({ failedAt: day(8) }))).toMatchObject({ usedDays: 8, lostMs: 4 * DAY, downtimeMs: 13 * DAY, usageDeduction: 80000, refund: 220000 });
  });

  it('keeps an earlier repaired claim as waiting time and warns when a claim was finished after the date', () => {
    events(['WARRANTY_OPEN', 4], ['COMPLETED', 6, 'Warranty done'], ['WARRANTY_OPEN', 20], ['REFUND_PENDING', 24]);
    const latest = adds(quote({ failedAt: day(18) }));
    expect(latest).toMatchObject({ usedDays: 16, lostMs: 2 * DAY, downtimeMs: 6 * DAY });
    expect(latest).not.toHaveProperty('repairedAt');
    const first = adds(quote({ failedAt: day(3) }));
    expect(first).toMatchObject({ usedDays: 3, lostMs: 15 * DAY, downtimeMs: 6 * DAY, repairedAt: day(6) });
    expect(text(quoteCard({ guildId: 'shop', order: order(), quote: first }))).toContain('nhập ngày hỏng của lần gần nhất');
  });

  it('changes nothing when no failure date was verified', () => {
    events(['WARRANTY_OPEN', 12], ['REFUND_PENDING', 25]);
    const q = quote();
    expect(q).toMatchObject({ usedDays: 12, downtimeMs: 13 * DAY, usageDeduction: 120000 });
    expect(q).not.toHaveProperty('lostMs');
    expect(text(quoteCard({ guildId: 'shop', order: order(), quote: q }))).toContain('hong_tu:20/12/2026');
  });

  it('refuses a date outside the service and dates that cannot matter', () => {
    for (const failedAt of [day(-1), day(21)]) expect(() => quote({ cutoffAt: day(20), failedAt })).toThrow(/nằm giữa ngày giao/);
    expect(() => quote({ cutoffAt: day(20), failedAt: 'hôm qua' })).toThrow(/không đọc được/);
    db.prepare('UPDATE orders SET completed_at=NULL').run();
    expect(() => quote({ cutoffAt: day(20), failedAt: day(10) })).toThrow(/chưa giao/);
    db.prepare("UPDATE orders SET completed_at=?, expiry_at=NULL, duration_months=0, product_name='Locket Gold Vĩnh viễn'").run(day(0));
    expect(() => quote({ cutoffAt: day(20), failedAt: day(10) })).toThrow(/không có ngày hết hạn/);
  });

  it('never bills less than zero days when the parts are larger than the service', () => {
    expect(quoteStandardRefund(base, { reasonCode: 'SHOP_FAULT', cutoffAt: day(10), downtimeMs: 8 * DAY, lostMs: 9 * DAY, failedAt: day(1) }))
      .toMatchObject({ usedDays: 0, downtimeMs: 8 * DAY, lostMs: 2 * DAY, refund: 300000 });
  });
});

describe('waiting that began in a support ticket', () => {
  const transfer = (at, status = 'DONE', type = 'SUPPORT') => {
    db.exec('CREATE TABLE IF NOT EXISTS support_warranty_transfers(id INTEGER PRIMARY KEY, order_code TEXT, status TEXT, source_type TEXT, source_opened_at TEXT)');
    db.prepare('INSERT INTO support_warranty_transfers(order_code,status,source_type,source_opened_at) VALUES (?,?,?,?)').run(base.order_code, status, type, day(at));
  };
  it('starts the wait when the support ticket was opened', () => {
    events(['COMPLETED', 0], ['WARRANTY_OPEN', 15], ['REFUND_PENDING', 20]);
    expect(quote()).toMatchObject({ usedDays: 15, downtimeMs: 5 * DAY });
    transfer(11);
    const q = adds(quote());
    expect(q).toMatchObject({ usedDays: 11, downtimeMs: 9 * DAY, supportWaitFrom: day(11) });
    expect(text(quoteCard({ guildId: 'shop', order: order(), quote: q }))).toContain('tính từ ticket hỗ trợ');
    expect(adds(quote({ failedAt: day(9) }))).toMatchObject({ usedDays: 9, lostMs: 2 * DAY, downtimeMs: 9 * DAY });
  });
  it('never counts from the purchase ticket the buyer wrote in', () => {
    events(['COMPLETED', 0], ['WARRANTY_OPEN', 15], ['REFUND_PENDING', 20]);
    transfer(0, 'DONE', 'ORDER');
    expect(quote()).toMatchObject({ usedDays: 15, downtimeMs: 5 * DAY });
    expect(quote()).not.toHaveProperty('supportWaitFrom');
  });
  it('ignores unfinished transfers and never reaches back over an earlier claim', () => {
    events(['COMPLETED', 0], ['WARRANTY_OPEN', 15], ['REFUND_PENDING', 20]);
    transfer(11, 'FAILED');
    expect(quote()).toMatchObject({ usedDays: 15, downtimeMs: 5 * DAY });
    db.exec('DELETE FROM order_status_history; DELETE FROM support_warranty_transfers');
    events(['COMPLETED', 0], ['WARRANTY_OPEN', 2], ['COMPLETED', 12, 'Warranty rejected'], ['WARRANTY_OPEN', 15], ['REFUND_PENDING', 20]);
    transfer(11);
    // The claim that was open on day 11 was rejected on day 12, so the new wait starts there.
    expect(adds(quote())).toMatchObject({ usedDays: 12, downtimeMs: 8 * DAY });
  });
});

describe('what the buyer and the manager read', () => {
  const open = (extra = {}) => openStandardRefundCase(db, { orderCode: base.order_code, guildId: 'shop', actorId: 'manager', reasonCode: 'SHOP_FAULT', ...extra });
  it('saves the date with the case and shows every part to the buyer', () => {
    events(['WARRANTY_OPEN', 12], ['REFUND_PENDING', 25]);
    db.prepare("UPDATE orders SET status='REFUND_PENDING', status_changed_at=?").run(day(25));
    const row = open({ failedAt: day(8) });
    expect(row.quote).toMatchObject({ failedAt: day(8), lostMs: 4 * DAY, downtimeMs: 13 * DAY, refund: 220000 });
    const card = text(buildRefundOffer({ ...row, productName: base.product_name }));
    for (const part of ['Đã dùng, có tính tiền:** 8 ngày', 'Đã mất do lỗi, không tính tiền:** 4 ngày', 'Chờ bảo hành, không tính tiền:** 13 ngày', 'Còn lại của gói:** 5 ngày', '220.000']) expect(card).toContain(part);
    // A new fee keeps the same days; a newly checked date changes them.
    const fee = open({ feePercent: 10, reoffer: { note: 'Đổi mức phí', notPaid: true } });
    expect(fee.quote).toMatchObject({ failedAt: day(8), lostMs: 4 * DAY, usageDeduction: 80000, refund: 190000 });
    const earlier = open({ failedAt: day(5), reoffer: { note: 'Khách gửi ảnh báo lỗi', notPaid: true } });
    expect(earlier.quote).toMatchObject({ failedAt: day(5), lostMs: 7 * DAY, usageDeduction: 50000, refund: 250000 });
  });

  it('repeats the date in the suggested command and points out several items', () => {
    db.prepare('UPDATE orders SET quantity=2').run();
    const card = text(quoteCard({ guildId: 'shop', order: order(), quote: quote({ cutoffAt: day(20), failedAt: day(10) }), input: { failedText: '11/01/2026' } }));
    expect(card).toContain('hong_tu:11/01/2026'); expect(card).toContain('2 sản phẩm'); expect(card).toContain('mất do lỗi 10 ngày');
  });

  it('reads dates in Vietnam time and refuses dates that do not exist', () => {
    expect(parseVietnamTime('20/12/2026')).toBe('2026-12-19T17:00:00.000Z');
    expect(parseVietnamTime(' 5-1-2026 14:30 ')).toBe('2026-01-05T07:30:00.000Z');
    expect(parseVietnamTime('2026-12-20 00h15'.replace('h', ':'))).toBe('2026-12-19T17:15:00.000Z');
    for (const bad of ['31/02/2026', '20/13/2026', '20/12', 'hôm qua', '', null, '20/12/2026 25:00']) expect(parseVietnamTime(bad)).toBeNull();
    expect(refundDays(42 * DAY)).toBe('42 ngày (khoảng 1,4 tháng)');
    expect(refundDays(5 * DAY)).toBe('5 ngày');
  });
});
