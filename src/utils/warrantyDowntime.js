const OPEN = new Set(['WARRANTY', 'WARRANTY_OPEN']);
const instant = (value) => (value
  ? Date.parse(/Z$|[+-]\d\d:?\d\d$/.test(value) ? value : `${String(value).replace(' ', 'T')}Z`) : NaN);

/**
 * Time an order spent waiting for warranty between `start` and `cutoff`. Refunds never bill it as used
 * service. Null when the history holds an unreadable date. A claim the shop rejected means the service
 * was fine, so `skipRejected` keeps that wait as used time.
 */
export function warrantyDowntime(history, start, cutoff, { skipRejected = false } = {}) {
  let opened = null;
  let total = 0;
  for (const event of history) {
    const at = instant(event.created_at);
    if (!Number.isFinite(at)) return null;
    if (at > cutoff) break;
    if (OPEN.has(event.new_status)) opened ??= Math.max(start, at);
    else if (opened !== null) {
      if (!skipRejected || event.reason !== 'Warranty rejected') total += Math.max(0, Math.min(cutoff, at) - opened);
      opened = null;
    }
  }
  return opened === null ? total : total + Math.max(0, cutoff - opened);
}
