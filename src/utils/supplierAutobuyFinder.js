import { randomUUID } from 'node:crypto';

const invalid = code => { throw Object.assign(new Error(code), { code }); };
const normalize = input => String(input ?? '').normalize('NFD').toLowerCase()
  .replace(/\p{M}/gu, '').replace(/đ/g, 'd').replace(/[^a-z0-9]+/g, ' ').trim()
  .replace(/([a-z])(?=\d+\s*(?:t|th|thang|m|months?|d|ngay|days?|y|nam|years?)\b)/g, '$1 ')
  .replace(/\bchat\s+gpt\b/g, 'chatgpt').replace(/\bcap\s+cut\b/g, 'capcut')
  .replace(/\b(\d+)\s*(?:t|th|thang|m|months?)\b/g, '$1 thang')
  .replace(/\b(\d+)\s*(?:d|ngay|days?)\b/g, '$1 ngay')
  .replace(/\b(\d+)\s*(?:y|nam|years?)\b/g, '$1 nam')
  .replace(/\bspo\b/g, 'spotify');

export function parseSupplierSearch(term = '', budget = '') {
  if (typeof term !== 'string' || term.length > 48 || typeof budget !== 'string' || budget.length > 20) invalid('INVALID_SEARCH');
  const query = normalize(term);
  if (!query && term.trim()) invalid('INVALID_SEARCH');
  const amount = budget.trim().toLowerCase();
  if (!amount) return { query, ceiling: null };
  if (!/^(?:\d+\s*k|(?:\d+|\d{1,3}([., ])\d{3}(?:\1\d{3})*)\s*(?:đ|vnd)?)$/.test(amount)) invalid('INVALID_BUDGET');
  const ceiling = Number(amount.replace(/\D/g, '')) * (amount.endsWith('k') ? 1000 : 1);
  if (!Number.isSafeInteger(ceiling) || ceiling < 1 || ceiling > 100000000) invalid('INVALID_BUDGET');
  return { query, ceiling };
}

// Only the customer's public, already approved offers enter this filter.
export function filterSupplierOffers(offers, { query, ceiling }) {
  const terms = query.match(/\b\d+ (?:thang|ngay|nam)\b|\S+/g) ?? [];
  const price = offer => offer.unitPriceVnd ?? offer.priceVnd;
  return offers.filter(offer => {
    if (!Number.isSafeInteger(price(offer)) || price(offer) <= 0 || (ceiling !== null && price(offer) > ceiling)) return false;
    const label = normalize([offer.name, offer.termLabel, offer.category].join(' '));
    const words = label.split(' ');
    return terms.every(t => t.includes(' ') ? (' ' + label + ' ').includes(' ' + t + ' ')
      : /^\d+$/.test(t) ? words.includes(t) : words.some(w => w.includes(t)));
  }).sort((a, b) => price(a) - price(b) || a.name.localeCompare(b.name, 'vi'));
}

// Keep free text out of component IDs, logs and SQLite. Each page filters
// the current on-sale snapshot again. A saved filter is never a quote.
export function createSupplierSearches(now = Date.now) {
  const sessions = new Map();
  const ttl = 15 * 60000;
  function prune() {
    const time = now();
    for (const [id, entry] of sessions) {
      if (entry.expires > time) break;
      sessions.delete(id);
    }
  }
  return {
    save({ provider, customerId, guildId }, input) {
      prune();
      if (sessions.size >= 500) sessions.delete(sessions.keys().next().value);
      const search = { ...input, id: randomUUID() };
      sessions.set(search.id, { search, provider, customerId, guildId, expires: now() + ttl });
      return search;
    },
    get({ provider, customerId, guildId }, id) {
      prune();
      const entry = sessions.get(id);
      if (!entry || entry.expires <= now() || entry.provider !== provider ||
          entry.customerId !== customerId || entry.guildId !== guildId) invalid('SEARCH_EXPIRED');
      return entry.search;
    },
  };
}

export const orderFilters = Object.freeze({
  all: 'Tất cả đơn', unpaid: 'Chờ thanh toán', processing: 'Đã trả tiền · Đang xử lý',
  completed: 'Đã hoàn thành', closed: 'Đã hủy hoặc hoàn tiền',
});
export const isOrderFilter = value => typeof value === 'string' && Object.hasOwn(orderFilters, value);
export const historyPageSize = 10;
export function parseSupplierOrderCode(input) {
  const match = /^(?:CN[ _-]?)?(\d{6,12})$/i.exec(String(input ?? '').trim());
  if (!match) invalid('INVALID_LOOKUP');
  return 'CN_' + match[1];
}
