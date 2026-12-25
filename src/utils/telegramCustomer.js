// Telegram buyers share the existing order tables. The 20-digit number is above
// 2^64, so it can never belong to a real Discord account, yet every
// customer_id column and format check keeps working unchanged.
const PATTERN = /^99\d{18}$/;

export function telegramCustomerId(telegramId) {
  const id = String(telegramId);
  if (!/^[1-9]\d{0,15}$/.test(id)) throw new TypeError('INVALID_TELEGRAM_ID');
  return `99${id.padStart(18, '0')}`;
}
export const isTelegramCustomer = id => PATTERN.test(String(id ?? ''));
export const telegramIdFrom = id => (isTelegramCustomer(id) ? String(BigInt(String(id).slice(2))) : null);
export const telegramTicketChannel = quoteId => `telegram-${quoteId}`;
export const isTelegramTicketChannel = id => /^telegram-[a-f0-9-]{36}$/i.test(String(id ?? ''));
/** SQL twin of isTelegramCustomer. `column` is always a literal from our code. */
export const telegramCustomerSql = column => `(length(${column})=20 AND ${column} LIKE '99%')`;
/** Queue status for staff: a paid Telegram order waits for the owner, not for a supplier. */
export const telegramQueueStatusSql = (customer, status) => `CASE WHEN ${telegramCustomerSql(customer)} AND ${status}='PENDING' THEN 'TELEGRAM_MANUAL' ELSE ${status} END`;
