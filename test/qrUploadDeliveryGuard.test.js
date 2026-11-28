import { expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ payos: vi.fn(), vietqr: vi.fn(), sync: vi.fn(), confirm: vi.fn() }));
vi.mock('../src/services/paymentService.js', () => ({ sendOrRefreshPaymentQr: mocks.payos,
  sendVietQRPayment: mocks.vietqr, syncPaymentStatusFromPayOS: mocks.sync,
  confirmOrderPaidManually: mocks.confirm, getLatestOrderForTicket: () => null }));
vi.mock('../src/services/orderService.js', () => ({ getOrderByCode: () => ({ order_code: 'CN_123456', payment_status: 'UNPAID' }) }));
vi.mock('../src/utils/emojiHelper.js', () => ({ createEmojiResolver: () => () => '' }));
import { execute } from '../src/commands/qr.js';

it('does not replace a valid PayOS invoice with VietQR when only Discord delivery failed', async () => {
  mocks.payos.mockRejectedValueOnce(Object.assign(new Error('Hóa đơn PayOS vẫn được giữ nguyên.'), { code: 'PAYMENT_DELIVERY_FAILED' }));
  const interaction = { channelId: 'fixture', guild: {}, deferReply: vi.fn(), editReply: vi.fn(),
    options: { getBoolean: () => false, getString: name => ({ provider: 'payos', ma_don: 'CN_123456' })[name] ?? null } };
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    await execute(interaction);
    expect(mocks.payos).toHaveBeenCalledTimes(1);
    expect(mocks.vietqr).not.toHaveBeenCalled();
    expect(mocks.confirm).not.toHaveBeenCalled();
    expect(interaction.editReply.mock.lastCall[0]).toContain('Hóa đơn PayOS vẫn được giữ nguyên');
  } finally { log.mockRestore(); }
});
