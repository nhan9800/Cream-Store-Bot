const DAY_MS = 86_400_000;
const number = (value) => value.toLocaleString('vi-VN', { maximumFractionDigits: 1 });

/** "42 ngày (khoảng 1,4 tháng)": days are exact, months of 30 days are only a help for reading. */
export function refundDays(ms) {
  const days = ms / DAY_MS;
  return `${number(days)} ngày${days >= 30 ? ` (khoảng ${number(days / 30)} tháng)` : ''}`;
}

/**
 * Where the days of a plan went. Only the first line is billed to the buyer.
 * Old saved quotes have no `lostMs`; their lines still add up to the whole plan.
 */
export function refundTimeline(quote) {
  if (!quote.start || !quote.end || quote.noTerm) return null;
  const used = Number(quote.usedMs) || 0;
  const lost = Number(quote.lostMs) || 0;
  const waited = Number(quote.downtimeMs) || 0;
  const left = Math.max(0, (Number(quote.totalMs) || 0) - used - lost - waited);
  return { used, lost, waited, left, total: Number(quote.totalMs) || 0 };
}

/** A date typed by a manager, in Vietnam time: 20/12/2026, 20/12/2026 14:30 or 2026-12-20. */
export function parseVietnamTime(text) {
  const value = String(text ?? '').trim();
  const vn = value.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})(?:\s+(\d{1,2})[:h](\d{2}))?$/);
  const iso = value.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2}))?$/);
  const [year, month, day, hour = 0, minute = 0] = (vn ? [vn[3], vn[2], vn[1], vn[4], vn[5]] : iso ? iso.slice(1) : [])
    .map((part) => (part === undefined ? undefined : Number(part)));
  if (!year || hour > 23 || minute > 59) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  // 31/02 must be refused, not moved to March.
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return new Date(date.getTime() + (hour - 7) * 3_600_000 + minute * 60_000).toISOString();
}
