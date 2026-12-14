import { it, expect } from 'vitest';
import { bookingPayosCode, isBookingPayosCode, sharedBookingConfig, bookingCallbackUrl } from '../src/utils/bookingPayos.js';
import { STORE_ONE_GUILD_ID, STORE_TWO_GUILD_ID } from '../src/utils/locale.js';

const first = { GUILD_ID: STORE_ONE_GUILD_ID, PUBLIC_BASE_URL: 'https://api.cenarstore.xyz',
  PAYOS_CLIENT_ID: 'fixture', PAYOS_API_KEY: 'fixture', PAYOS_CHECKSUM_KEY: 'fixture' };
const second = { ...first, GUILD_ID: STORE_TWO_GUILD_ID, PUBLIC_BASE_URL: first.PUBLIC_BASE_URL + '/store2' };

it('requires the known pair and a single shared PayOS account', () => {
  expect(sharedBookingConfig(first, second)).toEqual({ enabled: true, protectWebhook: true });
  expect(sharedBookingConfig(first, first)).toBeNull();
  expect(sharedBookingConfig(second, first)).toBeNull();
  expect(sharedBookingConfig({ ...first, BOOKING_PAYOS_ENABLED: 'false' }, second).enabled).toBe(false);
  const callback = second.PUBLIC_BASE_URL + '/payments/payos/return';
  expect(bookingCallbackUrl(callback)).toBe(callback);
});

it.each([{ PAYOS_CLIENT_ID: 'different' }, { PAYOS_CHECKSUM_KEY: '' }, { PAYOS_API_KEY: 'different' },
  { BOOKING_PAYOS_ENABLED: 'false' }, { PUBLIC_BASE_URL: 'https://example.com' },
  { PAYOS_WEBHOOK_PATH: '/unrouted' }, { PAYMENT_PROVIDER: 'OTHER' }])('stays off on %o', change => {
  expect(sharedBookingConfig(first, { ...second, ...change }).enabled).toBe(false);
});

it('keeps Store 1, boost and invalid codes outside the Booking range', () => {
  for (const code of [1, 123456, 999999999999, 7e12, 7e12 + 0.5, 8e12, 8e12 + 1, NaN]) {
    expect(isBookingPayosCode(code)).toBe(false);
  }
  expect(() => bookingPayosCode(STORE_ONE_GUILD_ID, 1)).toThrow();
  expect(() => bookingPayosCode(STORE_TWO_GUILD_ID, 1e12)).toThrow();
  expect(isBookingPayosCode(bookingPayosCode(STORE_TWO_GUILD_ID, 1))).toBe(true);
});
