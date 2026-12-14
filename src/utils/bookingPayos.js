import { STORE_ONE_GUILD_ID, STORE_TWO_GUILD_ID } from './locale.js';

// Store 1 uses short order IDs, separate reprice/top-up IDs and 8xxx… for boosts.
// Keep CN_ references unchanged. Only the provider ID for new Booking bills changes.
const BASE = 7_000_000_000_000;
export function isBookingPayosCode(code) {
  return Number.isSafeInteger(code) && code > BASE && code < BASE + 1_000_000_000_000;
}

export function bookingPayosCode(guildId, invoiceId) {
  if (guildId !== STORE_TWO_GUILD_ID || !Number.isSafeInteger(invoiceId) || !isBookingPayosCode(BASE + invoiceId)) {
    throw new RangeError('Invalid Booking invoice identity');
  }
  return BASE + invoiceId;
}

export function bookingCallbackUrl(value) {
  if (!value) return value;
  const url = new URL(value);
  if (!url.pathname.startsWith('/store2/')) url.pathname = '/store2' + url.pathname;
  return url.href;
}

export function sharedBookingConfig(primary, secondary) {
  if (primary.GUILD_ID !== STORE_ONE_GUILD_ID || secondary.GUILD_ID !== STORE_TWO_GUILD_ID) return null;
  const merchant = ['PAYOS_CLIENT_ID', 'PAYOS_API_KEY', 'PAYOS_CHECKSUM_KEY'];
  const sameAccount = merchant.every(key => primary[key]?.trim() && primary[key] === secondary[key]);
  const payos = env => (env.PAYMENT_PROVIDER || 'PAYOS').toUpperCase() === 'PAYOS';
  const origin = 'https://api.cenarstore.xyz';
  const compatible = sameAccount && payos(primary) && payos(secondary)
    && primary.PUBLIC_BASE_URL?.replace(/\/$/, '') === origin
    && [origin, origin + '/store2'].includes(secondary.PUBLIC_BASE_URL?.replace(/\/$/, ''))
    && (primary.PAYOS_WEBHOOK_PATH || '/webhooks/payos') === '/webhooks/payos'
    && ['/webhooks/payos', '/webhooks/payos-store2'].includes(secondary.PAYOS_WEBHOOK_PATH || '/webhooks/payos');
  const permitted = env => env.BOOKING_PAYOS_ENABLED === undefined || env.BOOKING_PAYOS_ENABLED === 'true';
  return {
    enabled: Boolean(compatible && permitted(primary) && permitted(secondary)),
    // A second confirm-webhook request would replace the shared merchant endpoint.
    protectWebhook: true,
  };
}
