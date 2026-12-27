import { describe, expect, it, vi } from 'vitest';
vi.mock('../src/utils/emojiHelper.js', () => ({
  createEmojiResolver: () => (slot) => `<:test_${slot}:100000000000000000>`,
  withButtonEmoji: (button) => button,
}));
import { quoteCard, statsCard } from '../src/services/refundManagerCards.js';

const order = { order_code: 'CN_123456', product_name: 'Test plan', customer_id: '223456789012345678' };
const serialize = (quote) => JSON.stringify(quoteCard({ guildId: '123456789012345678', order, quote,
  opened: { message: 'Đã gửi bảng tính vào ticket.' }, reoffer: quote.reoffer }).components.map(c => c.toJSON()));

describe('manager refund quote readback', () => {
  it('shows the saved warranty cutoff and amounts instead of a later generic preview', () => {
    const cutoff = '2026-11-11T02:17:56.000Z';
    const saved = { kind: 'STANDARD', paid: 150000, reasonCode: 'PROVIDER_CHANGE', cutoff,
      usedMs: 31.9 * 86400000, totalMs: 548 * 86400000, usageDeduction: 8737,
      feeBps: 3000, fee: 45000, otherDeduction: 6263,
      otherItems: [{ label: 'Khấu trừ bổ sung', amount: 6263 }], refund: 90000,
      reoffer: { previousRevision: 1, previousRefund: 126263, wasAccepted: true, note: 'Điều chỉnh khấu trừ.' } };
    const before = structuredClone(saved);
    const raw = serialize(saved);
    for (const value of ['90.000 VND', '8.737 VND', '45.000 VND', '6.263 VND', '60.000 VND', '31.9/548 ngày', 'Phí hoàn 30%',
      `<t:${Date.parse(cutoff) / 1000}:f>`, 'ĐÃ CHÀO LẠI MỨC HOÀN']) expect(raw).toContain(value);
    for (const value of ['85.516', '13.221', 'NaN', 'undefined']) expect(raw).not.toContain(value);
    expect(saved).toEqual(before);
  });

  it('suggests a command that repeats every extra cost of the preview', () => {
    const render = (reasonCode, input) => JSON.stringify(quoteCard({ guildId: '123456789012345678', order, input, quote: { paid: 150000, reasonCode,
      cutoff: '2026-11-27T11:27:00Z', noTerm: true, usedDays: 0, totalDays: 0, usageDeduction: 0, feePercent: 40, feeAmount: 60000,
      otherDeduction: 7000, otherItems: [], refund: 83000, retained: 67000 } }).components.map(c => c.toJSON()));
    const raw = render('OTHER', { otherDeduction: 2000, otherItems: [{ label: 'Phí chuyển khoản', amount: 5000 }] });
    expect(raw).toContain('phi_phan_tram:40 khau_tru_khac:2000 chi_phi_1_ten:Phí chuyển khoản chi_phi_1_tien:5000 ghi_chu:');
    expect(raw).toContain('không trừ (gói không có ngày hết hạn)');
    expect(render('CHANGE_OF_MIND', {})).toContain('ly_do:CHANGE_OF_MIND phi_phan_tram:40`');
  });

  it('keeps the ordinary unsaved preview format supported', () => {
    const raw = serialize({ paid: 150000, reasonCode: 'PROVIDER_CHANGE', cutoff: '2026-11-27T11:27:00Z',
      usedDays: 48.3, totalDays: 548, usageDeduction: 13221, feePercent: 30, feeAmount: 45000,
      otherDeduction: 6263, otherItems: [{ label: 'Khấu trừ bổ sung', amount: 6263 }], refund: 85516, retained: 64484 });
    expect(raw).toContain('85.516 VND');
    expect(raw).toContain('48.3/548 ngày');
    expect(raw).toContain('Phí hoàn 30%');
    expect(raw).not.toContain('NaN');
  });
});

describe('refund statistics', () => {
  const card = (cancelled) => JSON.stringify(statsCard({ guildId: '123456789012345678', label: 'Tháng này', cancelled,
    revenue: { gross: 500000, paidOrders: 2, net: 400000 },
    refunds: { count: 1, refunded: 100000, retained: 0, usage: 0, fees: 0, other: 0, needsReview: 0, byReason: [], byProduct: [] },
  }).components.map(c => c.toJSON()));

  it('names the cancelled orders that still hold the money of a customer', () => {
    const raw = card({ count: 3, amount: 210000, rows: [{ orderCode: 'CN_100012', amount: 70000, createdAt: 1772323200 }] });
    for (const value of ['3 đơn · 210.000 VND', '`CN_100012` · 70.000 VND · <t:1772323200:d>', 'và 2 đơn cũ hơn', '/quanly-don']) expect(raw).toContain(value);
    expect(card({ count: 0, amount: 0, rows: [] })).not.toContain('Đơn đã hủy');
  });
});
