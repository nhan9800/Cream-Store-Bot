import { GEMINI_PRO_ANTIGRAVITY_KEYS } from '../config/geminiProAntigravity202611.js';
import { addOrderDuration } from './formatters.js';

// The warranty promised for one order is saved on that order when it is created, so a later
// catalogue change never rewrites what the customer bought. Older orders simply have no text.
const FULL_WARRANTY_PRODUCT_KEYS = new Set([
  'chatgpt-plus-direct-payment-1-month-full-warranty',
  ...GEMINI_PRO_ANTIGRAVITY_KEYS,
  'adobe-creative-cloud-1-month',
  'adobe-creative-cloud-1-month-1000-ai-credits',
  'adobe-creative-cloud-12-months-no-ai-credits',
  'adobe-creative-cloud-4-months-4000-ai-credits',
  'adobe-creative-cloud-12-months-4000-ai-credits',
]);
export const FULL_TERM_WARRANTY = 'Bảo hành full trong suốt thời gian sử dụng';
export const WARRANTY_TEXT_MAX = 200;

/** One readable line, or null. "Ask before buying" is a notice for the shop window, not a promise. */
export function cleanWarrantyText(value) {
  const text = String(value ?? '').replace(/<a?:\w+:\d+>/g, '').replace(/[*_`~|<>\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, WARRANTY_TEXT_MAX);
  return text && !/^xác nhận phạm vi/i.test(text) ? text : null;
}

/** The warranty the price board shows for a catalogue product. */
export function catalogWarrantyText(product) {
  return FULL_WARRANTY_PRODUCT_KEYS.has(String(product?.product_key || '')) ? FULL_TERM_WARRANTY : String(product?.warranty_policy || '').trim() || null;
}

const NONE = /^(không bảo hành|kbh\b)/i;
const FULL_TERM = /trong suốt thời gian sử dụng|đủ thời hạn gói/i;
const FIXED = /^(?:bảo hành|bh|full)(?: (?:bh|trọn|full|gói))* (\d{1,4}) (giờ|ngày|tháng)(?![\p{L}\d])/iu;
const instant = (value) => (value
  ? Date.parse(/(Z|[+-]\d\d:?\d\d)$/i.test(value) ? value : `${String(value).replace(' ', 'T')}Z`) : NaN);

/**
 * `text` is the saved promise and `until` the moment it ends, when the text states a term this code
 * is sure about. Anything vaguer keeps its text and leaves the end date to staff.
 */
export function orderCoverage(order = {}) {
  const text = cleanWarrantyText(order.warranty_text);
  if (!text) return { text: null, none: false, until: null };
  if (NONE.test(text)) return { text, none: true, until: null };
  const start = [order.completed_at, order.delivered_at].map(instant).find(Number.isFinite);
  const expiry = instant(order.expiry_at);
  const [, count, unit] = FIXED.exec(text) || [];
  let end = NaN;
  const wholePlan = FULL_TERM.test(text) || (unit === 'tháng' && Number(count) === Number(order.duration_months))
    || (unit === 'ngày' && Number(count) === Number(order.duration_days));
  if (wholePlan) end = expiry;
  else if (count && start !== undefined) {
    end = unit === 'giờ' ? start + Number(count) * 3_600_000
      : addOrderDuration(new Date(start), unit === 'ngày' ? { duration_days: Number(count) } : { duration_months: Number(count) })?.getTime() ?? NaN;
    if (Number.isFinite(expiry)) end = Math.min(end, expiry);
  }
  return { text, none: false, until: Number.isFinite(end) ? new Date(end) : null };
}

/** "Full 1 tháng · đến 20/01/2027", as Discord text. Null when nothing was saved for the order. */
export function coverageText(order, now = Date.now()) {
  const { text, until } = orderCoverage(order);
  if (!text) return null;
  const plain = text.replace(/^bảo hành (?=\S)/i, '').replace(/[.\s]+$/, '');
  const shown = plain.charAt(0).toUpperCase() + plain.slice(1);
  if (!until) return shown;
  return `${shown} · ${until.getTime() > now ? 'đến' : 'đã hết ngày'} <t:${Math.floor(until.getTime() / 1000)}:d>`;
}
