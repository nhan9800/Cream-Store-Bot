import { db } from '../database/db.js';

const has = table => db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);

/**
 * Where the refund of one order stands, for the customer who owns it: PAID, READY_TO_PAY or
 * AWAITING_DETAILS with the amount, or null. Reads only; both tables may not exist yet.
 */
export function orderRefundStatus({ order_code: code, customer_id: customerId, status }) {
  if (status === 'REFUNDED' && has('order_refunds')) {
    return db.prepare(`SELECT 'PAID' AS stage, refund_amount AS amount, unixepoch(refunded_at) AS at FROM order_refunds
      WHERE order_code=? AND customer_id=? AND voided_at IS NULL AND needs_review=0`).get(code, customerId) ?? null;
  }
  if (status === 'REFUND_PENDING' && has('order_refund_cases')) {
    const row = db.prepare(`SELECT c.stage, c.quote_json, c.pending_quote_json FROM order_refund_cases c JOIN orders o ON o.order_code=c.order_code
      WHERE c.order_code=? AND c.customer_id=? AND c.pending_status_at=o.status_changed_at`).get(code, customerId);
    return row ? { stage: row.pending_quote_json ? 'AWAITING_DETAILS' : row.stage, amount: JSON.parse(row.pending_quote_json || row.quote_json).refund } : null;
  }
  return null;
}
