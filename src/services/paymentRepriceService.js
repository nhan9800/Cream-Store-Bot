import crypto from 'node:crypto';
import { db, nowIso } from '../database/db.js';
import { getOrderByCode, OrderPaymentError } from './orderService.js';
import { getBookingInvoiceForOrder } from './bookingLedgerService.js';
import { recordStaffLog } from './staffLogService.js';

const fail = (code, message) => { throw new OrderPaymentError(code, message); };
const snapshotFields = ['guild_id','customer_id','ticket_channel_id','fulfillment_mode','product_id','product_name',
  'quantity','total_amount','payment_provider','payment_code','payos_order_code','payment_link_id',
  'payment_checkout_url','payment_qr_code','payment_expired_at','updated_at'];

function assertEditable(order, guildId) {
  if (!order || order.guild_id !== guildId) fail('ORDER_NOT_FOUND', 'Không tìm thấy đơn trong máy chủ này.');
  if (order.fulfillment_mode === 'SUPPLIER' || getBookingInvoiceForOrder(db, order)) {
    fail('PAYMENT_METHOD_LOCKED', 'Giá AutoBuy/Booking được quản lý trong luồng riêng, không sửa bằng /qr.');
  }
  if (order.status !== 'PENDING_PAYMENT' || order.payment_status !== 'UNPAID'
    || Number(order.amount_paid) !== 0 || order.paid_at || order.paid_transaction_id
    || order.completed_at || order.delivered_at
    || db.prepare('SELECT 1 FROM payment_events WHERE order_code=? LIMIT 1').get(order.order_code)
    || db.prepare("SELECT 1 FROM retired_qr_receipts WHERE order_code=? AND status='NEEDS_REVIEW' LIMIT 1").get(order.order_code)
    || db.prepare("SELECT 1 FROM wallet_transactions WHERE related_code=? AND type IN ('PAYMENT','PAY_ORDER') LIMIT 1").get(order.order_code)) {
    fail('PAYMENT_RECONCILIATION_REQUIRED', 'Chỉ đổi giá đơn đang chờ thanh toán và chưa nhận tiền. Hãy đối soát đơn đã nhận tiền hoặc đã dừng xử lý.');
  }
}

// Called while holding the shared payment-operation lock. Provider cancellation
// must be verified before the single transaction that rotates the invoice.
export async function repriceUnpaidOrder({ guildId, actorId, orderCode, amount, provider, verifyCancellation }) {
  if (!actorId || !Number.isSafeInteger(amount) || amount <= 0) fail('INVALID_AMOUNT', 'Số tiền phải là số nguyên VND lớn hơn 0.');
  if (!['payos','vietqr'].includes(provider)) fail('PAYMENT_METHOD_LOCKED', 'Phương thức QR không hợp lệ.');
  const before = getOrderByCode(orderCode);
  assertEditable(before, guildId);
  if (before.total_amount === amount) return { before, order: before, changed: false };
  // Even an uncertain earlier create (without a saved link) is looked up by its
  // provider order code. Unknown/not-found/timeout does NOT authorize a rotation.
  const hasPayOS = before.payment_provider === 'PAYOS' || Boolean(before.payment_link_id || before.payment_checkout_url);
  if (hasPayOS) await verifyCancellation(before, `Quản lý sửa giá đơn ${before.order_code}`);
  const order = db.transaction(() => {
    const fresh = getOrderByCode(orderCode);
    assertEditable(fresh, guildId);
    if (snapshotFields.some(key => fresh[key] !== before[key])) fail('PAYMENT_REPRICE_CONFLICT', 'Đơn đã thay đổi trong lúc đối soát. Chưa sửa giá; hãy kiểm tra lại.');
    // Use a larger provider identity namespace than human-readable CN_ codes.
    // Retired IDs stay reserved forever, so late receipts cannot hit a new bill.
    let code;
    do { code = crypto.randomInt(1_000_000_000, 999_999_999_999); }
    while (db.prepare('SELECT 1 FROM orders WHERE payos_order_code=?').get(code)
      || db.prepare('SELECT 1 FROM payment_amount_revisions WHERE old_payos_order_code=? OR new_payos_order_code=?').get(code,code));
    const at = nowIso();
    db.prepare(`INSERT INTO payment_amount_revisions
      (order_code,guild_id,actor_id,old_amount,new_amount,old_payos_order_code,new_payos_order_code,old_payment_link_id,created_at)
      VALUES (?,?,?,?,?,?,?,?,?)`).run(orderCode,guildId,actorId,before.total_amount,amount,before.payos_order_code,code,before.payment_link_id,at);
    db.prepare(`UPDATE orders SET total_amount=?,payos_order_code=?,payment_provider=?,
      payment_link_id=NULL,payment_checkout_url=NULL,payment_qr_code=NULL,payment_qr_url=NULL,payment_qr_text=NULL,
      payment_expired_at=NULL,payment_cancel_reason=NULL,payment_reminder_sent_at=NULL,updated_at=? WHERE order_code=?`)
      .run(amount,code,provider==='payos'?'PAYOS':'VIETQR',at,orderCode);
    // Keep payment_message_id so the same card can be retired/replaced in place.
    recordStaffLog({guildId,actorId,targetId:before.customer_id,action:'ORDER_PAYMENT_AMOUNT_CHANGED',relatedOrderCode:orderCode,
      detail:JSON.stringify({oldAmount:before.total_amount,newAmount:amount,oldPayosCode:before.payos_order_code,newPayosCode:code,provider})});
    return getOrderByCode(orderCode);
  }).immediate();
  return { before, order, changed: true };
}

// Signed webhook receipts from retired QR identities are retained for staff
// reconciliation. They must never pay/deliver the replacement invoice.
export function recordRetiredQrReceipt(data, expectedOrder = null) {
  const code = Number(data?.orderCode);
  let revision = Number.isSafeInteger(code) && code > 0
    ? db.prepare('SELECT * FROM payment_amount_revisions WHERE old_payos_order_code=? ORDER BY id DESC LIMIT 1').get(code) : null;
  if (!revision && expectedOrder && (code !== expectedOrder.payos_order_code
    || data.paymentLinkId && data.paymentLinkId !== expectedOrder.payment_link_id)) {
    revision = db.prepare('SELECT * FROM payment_amount_revisions WHERE order_code=? ORDER BY id DESC LIMIT 1').get(expectedOrder.order_code);
  }
  if (!revision) return null;
  const amount = Number(data.amount);
  if (!Number.isSafeInteger(amount) || amount <= 0) fail('INVALID_PAYMENT_AMOUNT', 'Chứng từ QR cũ có số tiền không hợp lệ.');
  const reference = String(data.reference || data.paymentLinkId || `RETIRED_QR_${code}`);
  return db.transaction(() => {
    const result = db.prepare(`INSERT OR IGNORE INTO retired_qr_receipts
      (revision_id,order_code,transaction_id,amount,raw_payload,created_at) VALUES (?,?,?,?,?,?)`)
      .run(revision.id,revision.order_code,reference,amount,JSON.stringify(data),nowIso());
    if (result.changes) recordStaffLog({guildId:revision.guild_id,action:'RETIRED_QR_PAYMENT_REVIEW',relatedOrderCode:revision.order_code,
      detail:JSON.stringify({reference,amount,retiredPayosCode:code,revisionId:revision.id})});
    return {orderCode:revision.order_code,recorded:Boolean(result.changes)};
  }).immediate();
}
