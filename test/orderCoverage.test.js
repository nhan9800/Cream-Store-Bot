import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const testDatabasePath = vi.hoisted(() => {
  process.env.ENV_FILE = '.env.test-order-coverage-not-present';
  process.env.DATABASE_PATH = `./data/test-order-coverage-${process.pid}-${Date.now()}.sqlite`;
  process.env.ENCRYPTION_KEY = 'test-order-coverage-key';
  return process.env.DATABASE_PATH;
});
import { db, initDatabase } from '../src/database/db.js';
import { createTicket } from '../src/services/ticketService.js';
import { createOrder, getOrderByCode, setOrderStatus } from '../src/services/orderService.js';
import { updateOrderFieldsRaw } from '../src/services/v11DbHelpers.js';
import { memberOrders } from '../src/services/memberCare.js';
import { attachMemberCare } from '../src/services/memberOrderCare.js';
import { buildCustomerOrderView } from '../src/services/orderCustomerView.js';
import { orderRefundStatus } from '../src/services/orderRefundStatus.js';
import { recordPaidOrderRefund } from '../src/services/paidOrderRefundService.js';
import { openStandardRefundCase } from '../src/services/refundCaseService.js';
import { buildOrderCompletedV2, buildOrderCreatedV2, buildPaymentQrV2, buildWarrantySelectV2 } from '../src/utils/embeds.js';
import { buildWarrantyCustomerConfirmV2, buildWarrantyLogV2 } from '../src/services/warrantyService.js';
import { buildWarrantyOrderPicker } from '../src/utils/warrantyIntakeView.js';
import { catalogWarrantyText, cleanWarrantyText, coverageText, orderCoverage } from '../src/utils/orderCoverage.js';
import { translateProductWarranty } from '../src/utils/internationalCatalog.js';
import { readWebCatalog } from '../src/services/webCatalog.js';

const GUILD = '1282637033340403754';
const BUYER = '223456789012345678';
const DONE = { completed_at: '2026-12-01T00:00:00.000Z', expiry_at: '2027-01-01T00:00:00.000Z', duration_months: 1 };
const until = (warranty_text, extra = {}) => orderCoverage({ ...DONE, warranty_text, ...extra }).until?.toISOString() ?? null;
const text = (payload) => JSON.stringify((payload.components ?? [payload.container]).map(c => c.toJSON?.() ?? c));

beforeAll(() => initDatabase());
afterAll(() => {
  db.close();
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(path.resolve(testDatabasePath + suffix), { force: true });
});

describe('warranty end date', () => {
  it('follows the plan when the warranty covers the whole plan', () => {
    for (const label of ['Full 1 tháng', 'Full BH 1 tháng', 'Bảo hành trọn 1 tháng', 'Bảo hành gói 1 tháng · không bảo hành tài khoản',
      'Bảo hành full trong suốt thời gian sử dụng', 'Bảo hành đủ thời hạn gói theo công bố nguồn.']) expect(until(label), label).toBe(DONE.expiry_at);
  });

  it('counts a shorter warranty from delivery and never past the plan', () => {
    expect(until('Bảo hành 7 ngày theo công bố nguồn.')).toBe('2026-12-08T00:00:00.000Z');
    expect(until('Bảo hành 24 giờ theo công bố nguồn.')).toBe('2026-12-02T00:00:00.000Z');
    expect(until('Bảo hành 2 tháng', { expiry_at: null, duration_months: 0 })).toBe('2027-02-01T00:00:00.000Z');
    expect(until('Bảo hành 2 tháng')).toBe(DONE.expiry_at);
    expect(until('Bảo hành 7 ngày', { completed_at: null, expiry_at: null })).toBeNull();
  });

  it('keeps vague wording as text and never guesses an end date', () => {
    for (const label of ['Nguồn chưa công bố bảo hành; không cam kết BHF.', 'Bảo hành theo gói nguồn.',
      'BHF theo nhãn nguồn. API chưa nêu phạm vi/ngoại lệ chi tiết; không tự suy ra bảo hành đủ 12 tháng.',
      'Chỉ bảo hành kích hoạt thành công · không bảo hành sau kích hoạt']) {
      expect(until(label), label).toBeNull();
      expect(coverageText({ ...DONE, warranty_text: label })).toBeTruthy();
    }
    expect(orderCoverage({ ...DONE, warranty_text: 'Không bảo hành (nguồn ghi KBH).' })).toMatchObject({ none: true, until: null });
    expect(cleanWarrantyText('Xác nhận phạm vi bảo hành với shop trước khi mua')).toBeNull();
    expect(cleanWarrantyText('**Full** <@123>\n1 tháng')).toBe('Full @123 1 tháng');
  });

  it('says whether the warranty is still running', () => {
    const order = { ...DONE, warranty_text: 'Bảo hành 7 ngày theo công bố nguồn.' }, end = `<t:${Date.parse('2026-12-08T00:00:00Z') / 1000}:d>`;
    expect(coverageText(order, Date.parse('2026-12-03'))).toBe(`7 ngày theo công bố nguồn · đến ${end}`);
    expect(coverageText(order, Date.parse('2026-12-20'))).toBe(`7 ngày theo công bố nguồn · đã hết ngày ${end}`);
    expect(coverageText(DONE)).toBeNull();
  });
});

describe('warranty in the catalogue', () => {
  // Spotify is off sale and its warranty is still open, so it is left out until the shop sells it again.
  const sold = () => readWebCatalog(db).filter(p => p.service_type !== 'decor' && !/spotify/i.test(p.name));

  it('is stated for every package; decorations are bought once and have none', () => {
    expect(sold().length).toBeGreaterThan(35);
    expect(sold().filter(p => !catalogWarrantyText(p)).map(p => p.name)).toEqual([]);
  });

  it('lasts as long as the package for the groups the owner set on 2026-12-28', () => {
    const groups = sold().filter(p => /nitro|server boost|netflix|capcut|gearup|office 365/i.test(p.name) || p.service_type === 'SERVICE');
    expect(groups).toHaveLength(19);
    for (const p of groups) {
      const week = /7 Ngày/.test(p.name), warranty = catalogWarrantyText(p);
      expect(warranty, p.name).toBe(week ? 'Full 7 ngày' : `Full ${p.duration_months} tháng`);
      const plan = week ? { duration_days: 7, expiry_at: '2026-12-08T00:00:00.000Z' } : { duration_months: p.duration_months };
      expect(until(warranty, plan), p.name).toBe(plan.expiry_at ?? DONE.expiry_at);
      expect(translateProductWarranty(warranty), p.name).toMatch(/^Full \d+-(month|day) coverage$/);
    }
    // Staff sometimes save the week plan as one month; the warranty still ends after seven days.
    expect(until('Full 7 ngày')).toBe('2026-12-08T00:00:00.000Z');
  });
});

describe('warranty saved on the order', () => {
  let next = 810000;
  const create = (extra = {}) => {
    const code = `CN_${++next}`;
    const ticket = createTicket({ guildId: GUILD, channelId: `ch-${code}`, customerId: BUYER, openedById: BUYER, ticketType: 'ORDER' });
    return createOrder({ guildId: GUILD, ticketId: ticket.id, ticketChannelId: ticket.channel_id, customerId: BUYER, productName: 'Gói viết tay',
      quantity: 1, totalAmount: 100000, durationMonths: 1, orderLogChannelId: 'log', createdById: 'staff', orderCode: code, ...extra });
  };

  it('takes the catalogue warranty, lets staff override it, and leaves unknown products empty', () => {
    const product = db.prepare("SELECT * FROM product_catalog WHERE guild_id='WEB' AND warranty_policy='Full 1 tháng' AND is_active=1 LIMIT 1").get();
    const order = create({ productId: product.id, productName: product.name, durationMonths: product.duration_months });
    expect(order.warranty_text).toBeTruthy();
    db.prepare('UPDATE product_catalog SET warranty_policy=? WHERE id=?').run('Không bảo hành', product.id);
    expect(getOrderByCode(order.order_code).warranty_text).toBe(order.warranty_text);
    expect(create({ productId: product.id, productName: product.name, warrantyText: 'Bảo hành 7 ngày' }).warranty_text).toBe('Bảo hành 7 ngày');
    expect(create().warranty_text).toBeNull();
  });

  it('changes only when an edit says so', () => {
    const { order_code: code } = create({ warrantyText: 'Bảo hành 7 ngày' });
    expect(updateOrderFieldsRaw(code, { quantity: 2 }).warranty_text).toBe('Bảo hành 7 ngày');
    expect(updateOrderFieldsRaw(code, { warranty_text: null }).warranty_text).toBeNull();
  });

  it('shows duration and warranty wherever the customer or staff check the order', () => {
    const order = { ...create({ warrantyText: 'Bảo hành 7 ngày' }), ...DONE, completed_at: new Date().toISOString(), expiry_at: new Date(Date.now() + 30 * 86_400_000).toISOString() };
    expect(text(buildOrderCreatedV2(order, 'log'))).toMatch(/Bảo hành:\*\* 7 ngày · đến <t:/);
    expect(text(buildPaymentQrV2({ order }))).toMatch(/Thời hạn:\*\* 1 tháng.*Bảo hành:\*\* 7 ngày/s);
    expect(text(buildOrderCompletedV2(order, 'staff'))).toMatch(/Bảo hành:\*\* 7 ngày · đến/);
    expect(JSON.stringify(buildWarrantyOrderPicker([order]))).toMatch(/HSD [\d/]+ · BH đến [\d/]+/);
    const log = (row) => text(buildWarrantyLogV2({ order: row, ticket: { id: 1, ticket_code: 'T' }, channel: '<#c>', actorId: BUYER, guildId: GUILD }));
    expect(log(order)).toContain('7 ngày');
    expect(log({ ...order, warranty_text: null })).toContain('chưa ghi trên đơn');
    expect(text(buildPaymentQrV2({ order: { ...order, warranty_text: null } }))).not.toContain('Bảo hành:');
  });

  it('no longer promises 5–30 minutes or a six-month list', () => {
    const order = create();
    expect(text(buildWarrantyCustomerConfirmV2({ order, channel: '<#c>', guildId: GUILD }))).not.toMatch(/5–30/);
    expect(text(buildWarrantySelectV2(GUILD))).toContain('25 đơn');
  });

  it('shows the customer where a refund stands, and only their own', () => {
    const { order_code: code } = create({ warrantyText: 'Full 1 tháng' });
    const row = (user = BUYER) => memberOrders(GUILD, user, { code }).rows[0];
    db.prepare("UPDATE orders SET payment_status='PAID', amount_paid=100000 WHERE order_code=?").run(code);
    setOrderStatus(code, 'COMPLETED');
    expect(row()).toMatchObject({ warranty_text: 'Full 1 tháng', refund: null });
    const refundCase = openStandardRefundCase(db, { orderCode: code, guildId: GUILD, actorId: 'manager', reasonCode: 'SHOP_FAULT' });
    expect(row().refund).toEqual({ stage: 'AWAITING_DETAILS', amount: refundCase.quote.refund });
    db.prepare("UPDATE order_refund_cases SET stage='READY_TO_PAY', accepted_quote_revision=quote_revision WHERE id=?").run(refundCase.id);
    expect(row().refund.stage).toBe('READY_TO_PAY');
    recordPaidOrderRefund(db, { orderCode: code, guildId: GUILD, actorId: 'manager', action: 'REFUNDED', amount: refundCase.quote.refund });
    expect(row().refund).toMatchObject({ stage: 'PAID', amount: refundCase.quote.refund });
    expect(row('323456789012345678')).toBeUndefined();
  });

  it('gives the website the same warranty and refund facts, for the owner only', () => {
    const { order_code: code } = create({ warrantyText: 'Bảo hành 7 ngày' });
    db.prepare("UPDATE orders SET payment_status='PAID', amount_paid=100000 WHERE order_code=?").run(code);
    setOrderStatus(code, 'COMPLETED');
    // Relative dates: the 7-day warranty is over, the one-month pack still runs, so there is always something to refund.
    const day = offset => new Date(Date.now() + offset * 86400000).toISOString();
    const completedAt = day(-10), warrantyEnd = new Date(Date.parse(completedAt) + 7 * 86400000).toISOString();
    db.prepare('UPDATE orders SET completed_at=?, expiry_at=? WHERE order_code=?').run(completedAt, day(20), code);
    const view = (options = { includeOwnership: true }) => { const order = getOrderByCode(code); return buildCustomerOrderView(order, { ...options, refund: orderRefundStatus(order) }); };
    const list = () => { const rows = [getOrderByCode(code)]; attachMemberCare(rows); return rows[0]; };
    const warranty = { text: 'Bảo hành 7 ngày', none: false, until: warrantyEnd };
    expect(view()).toMatchObject({ warranty, refund: null });
    expect(list()).toMatchObject({ warranty, refund: null });
    expect(view({})).not.toHaveProperty('warranty');
    expect(view({})).not.toHaveProperty('refund');

    const { quote: { refund: amount } } = openStandardRefundCase(db, { orderCode: code, guildId: GUILD, actorId: 'manager', reasonCode: 'SHOP_FAULT' });
    expect(view().refund).toEqual({ stage: 'AWAITING_DETAILS', amount, at: null });
    db.prepare("UPDATE order_refund_cases SET stage='READY_TO_PAY', accepted_quote_revision=quote_revision WHERE order_code=?").run(code);
    expect(list().refund).toEqual({ stage: 'READY_TO_PAY', amount, at: null });
    recordPaidOrderRefund(db, { orderCode: code, guildId: GUILD, actorId: 'manager', action: 'REFUNDED', amount });
    expect(list().refund).toEqual({ stage: 'PAID', amount, at: expect.stringMatching(/^2\d{3}-.*Z$/) });
    expect(orderRefundStatus({ ...getOrderByCode(code), customer_id: '323456789012345678' })).toBeNull();
  });

  it('does not promise a discount for a review', () => {
    expect(text(buildOrderCompletedV2(create(), 'staff'))).not.toContain('giảm giá');
  });
});
