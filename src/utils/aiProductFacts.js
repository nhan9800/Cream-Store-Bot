import { API_CREDIT_DURATION, isApiCreditProduct } from '../config/apiCreditCatalog.js';

/** Length of the pack itself. The catalogue has no day column, so every new order reads days from here. */
export function aiProductSubscriptionDuration(product) {
  const service = String(product.service_type || '').toLowerCase();
  // These rows store historical placeholder months, not subscription terms.
  if (service === 'decor' || (service === 'service' && !/duy trì/i.test(String(product.name || '')))
    || isApiCreditProduct(product) || /vĩnh viễn|vinh vien|lifetime/i.test(String(product.name || ''))) {
    return { days: null, months: null };
  }
  const days = Number(product.duration_days);
  if (Number.isInteger(days) && days > 0) return { days, months: null };
  // Legacy day-plan rows use duration_months=1 and omit duration_days. Read
  // only the primary SKU duration: never a warranty, delivery or login note.
  const primaryName = String(product.name || '').normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd').toLowerCase()
    .split(/[([{+·]|\s[—–]\s|\b(?:bh|bao hanh|giao|nhan hang|kich hoat|giu mail|tang|kem|gift|bonus)\b/)[0];
  const namedDuration = primaryName.match(/\b(\d{1,3})(?:\s*[-–]\s*(\d{1,3}))?\s*(ngay|days?|thang|months?|nam|years?)\b/);
  const dayRange = /\b\d+\s*(?:[-–~]|den|toi|to)\s*\d+\s*(?:ngay|days?)\b/.test(primaryName);
  if (namedDuration && !namedDuration[2] && !dayRange && /^(?:ngay|days?)$/.test(namedDuration[3])) {
    const namedDays = Number(namedDuration[1]);
    if (namedDays > 0) return { days: namedDays, months: null };
  }
  const months = Number(product.duration_months);
  return { days: null, months: product.duration_months !== null && product.duration_months !== undefined
    && Number.isInteger(months) && months >= 0 ? months : null };
}

/**
 * Days in a name staff typed by hand, including short forms ("cc7d", "capcut7ngay").
 * Only for typed names: catalogue text also holds "3D", prices and warranty terms.
 */
export function typedProductDays(product) {
  const { days } = aiProductSubscriptionDuration(product);
  const typed = String(product.name || '');
  if (days || /vĩnh viễn|vinh vien|lifetime/i.test(typed)) return days;
  // "đ" stays as it is, so "50.000đ" is never read as a number of days.
  const name = typed.replace(/<a?:\w+:\d+>/g, ' ').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .split(/[([{+·]|\s[—–]\s|\bbh(?=\d|\b)|\b(?:bao hanh|giao|nhan hang|kich hoat|giu mail|tang|kem|gift|bonus)\b/)[0];
  if (/\d\s*(?:m|thang|months?|nam|y|years?)(?![a-z])/.test(name)) return null;
  const found = [...name.matchAll(/(?<!\d|\d\s*(?:[-–~/.,]|[dđ]en|toi|to)\s*)(\d{1,3})(?:\s*(ngay|days?)|d)(?![a-z0-9])/g)]
    // "2D", "3D" and "4D" are product words (Live2D, Spline 3D), not lengths.
    .filter(([, value, word]) => word || !/^[234]$/.test(value)).map(([, value]) => Number(value));
  return found.length === 1 && found[0] > 0 ? found[0] : null;
}

// Keep subscription duration separate from warranty, hosting gifts and delivery time.
export function aiProductDuration(product) {
  if (isApiCreditProduct(product)) return API_CREDIT_DURATION;
  const name = String(product.name || '');
  const service = String(product.service_type || '').toLowerCase();
  if (service === 'service' && !/duy trì/i.test(name)) return 'Theo phạm vi dự án';
  if (service === 'decor' || /vĩnh viễn|vinh vien|lifetime/i.test(name)) return 'Vĩnh viễn';
  const duration = aiProductSubscriptionDuration(product);
  if (duration.days) return `${duration.days} ngày`;
  if (duration.months > 0) return `${duration.months} tháng`;
  return 'Cần xác nhận thời hạn với shop';
}

export function aiProductPrice(product) {
  const price = Number(product.price);
  return Number.isFinite(price) && price > 0 ? `${price.toLocaleString('vi-VN')}đ` : 'Liên hệ shop để báo giá';
}
