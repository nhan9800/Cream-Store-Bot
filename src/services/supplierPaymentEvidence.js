// Re-check committed local evidence on every purchase/delivery boundary, including retries.
// PayOS may report an overpayment. The event must still match the amount actually recorded.
export function hasSupplierPayment(db, order) {
  const id = order.paid_transaction_id;
  if (!id || /^MANUAL/i.test(id) || order.payment_status !== 'PAID'
      || order.total_amount <= 0 || order.amount_paid < order.total_amount) return false;
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='supplier_autobuy_payment_methods'").get()) return false;
  const method = db.prepare('SELECT method FROM supplier_autobuy_payment_methods WHERE order_code=?').get(order.order_code)?.method;
  if (method === 'WALLET') {
    return order.payment_provider === 'WALLET' && order.amount_paid === order.total_amount && id.startsWith('WALLET_')
      && Boolean(db.prepare(`SELECT 1 FROM wallet_transactions WHERE related_code=? AND guild_id=? AND customer_id=?
        AND type='PAYMENT' AND amount=?`).get(order.order_code, order.guild_id, order.customer_id, -order.total_amount));
  }
  return method === 'PAYOS' && order.payment_provider === 'PAYOS'
    && Boolean(db.prepare(`SELECT 1 FROM payment_events WHERE provider='PAYOS' AND transaction_id=?
      AND order_code=? AND amount=?`).get(id, order.order_code, order.amount_paid));
}
