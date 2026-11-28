import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let sendPaymentWithUploadFallback;
beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  ({ sendPaymentWithUploadFallback } = await import('../src/utils/paymentUploadFallback.js'));
});
afterEach(() => vi.useRealTimers());

const restricted = () => Object.assign(new Error('Access to file uploads has been limited for this guild'), { code: 400001 });
const buildPayload = files => files ? { files: ['synthetic-image'], content: 'QR image' }
  : { content: 'Open the same verified PayOS invoice', components: ['same-checkout-link'] };

describe('payment delivery under a Discord guild upload restriction', () => {
  it('sends a no-file view once and avoids uploads to that guild until the cooldown ends', async () => {
    const deliver = vi.fn().mockRejectedValueOnce(restricted()).mockResolvedValue({ id: 'same-invoice-card' });
    const send = guildId => sendPaymentWithUploadFallback({ guildId, buildPayload, deliver });
    await expect(send('guild-one')).resolves.toMatchObject({ id: 'same-invoice-card' });
    expect(deliver).toHaveBeenCalledTimes(2);
    expect(deliver.mock.calls[1][0]).toEqual(buildPayload(false));
    await send('guild-one');
    expect(deliver.mock.lastCall[0]).toEqual(buildPayload(false));
    await send('guild-two');
    expect(deliver.mock.lastCall[0]).toEqual(buildPayload(true));
    vi.advanceTimersByTime(15 * 60_000);
    await send('guild-one');
    expect(deliver.mock.lastCall[0]).toEqual(buildPayload(true));
  });

  it.each([Object.assign(new Error('missing permission'), { code: 50013 }),
    Object.assign(new Error('rate limit'), { code: 429 }), new Error('connection reset after send')])(
    'does not repeat a send for an unrelated or ambiguous error', async error => {
      const deliver = vi.fn().mockRejectedValue(error);
      await expect(sendPaymentWithUploadFallback({ guildId: 'g', buildPayload, deliver })).rejects.toBe(error);
      expect(deliver).toHaveBeenCalledTimes(1);
    });

  it('does not loop when a no-file delivery also fails', async () => {
    const deliver = vi.fn().mockRejectedValue(restricted());
    await expect(sendPaymentWithUploadFallback({ guildId: 'g', buildPayload, deliver })).rejects.toMatchObject({ code: 400001 });
    expect(deliver).toHaveBeenCalledTimes(2);
  });
});
