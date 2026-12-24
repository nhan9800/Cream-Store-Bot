import { recordStatusChange } from './orderStateMachine.js';
import { hasSupplierPayment } from './supplierPaymentEvidence.js';

function blocked(order, message) {
  return { outcome: 'blocked', order, message };
}

function approvedForTicket(db, order, ticket) {
  if (!ticket || order.status !== 'COMPLETED' || !order.warranty_completed_at
      || order.warranty_completed_at !== order.status_changed_at) return false;
  const last = db.prepare(`SELECT old_status, new_status, reason, metadata FROM order_status_history
    WHERE order_code=? ORDER BY id DESC LIMIT 1`).get(order.order_code);
  if (last?.old_status !== 'WARRANTY_OPEN' || last.new_status !== 'COMPLETED'
      || last.reason !== 'Warranty approved and completed') return false;
  if (last.metadata) {
    try { return JSON.parse(last.metadata).ticketId === ticket.id; }
    catch { return false; }
  }
  // Legacy approvals have no ticket metadata. Never apply one to a newer ticket.
  return Date.parse(order.warranty_completed_at) >= Date.parse(ticket.created_at);
}

// Only staff see this guidance. A warranty decision must never withdraw a refund.
function pendingRefundMessage(db, order) {
  const hasCases = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='order_refund_cases'").get();
  const row = hasCases && db.prepare(`SELECT stage FROM order_refund_cases
    WHERE order_code=? AND guild_id=? AND pending_status_at=?`)
    .get(order.order_code, order.guild_id, order.status_changed_at);
  const lines = [`Đơn \`${order.order_code}\` đang **chờ hoàn tiền**. Ticket vẫn mở.`];
  if (row?.stage === 'READY_TO_PAY') {
    lines.push('Khách đã xác nhận thông tin nhận tiền. Hãy kiểm tra chứng từ trước khi xử lý.');
  }
  lines.push(`Tra cứu bằng \`/hoantien tra-cuu ma_don:${order.order_code}\`.`,
    'Chỉ khi shop chưa chuyển tiền và khách đồng ý nhận bảo hành thay hoàn tiền, quản lý mới chọn **Rút yêu cầu hoàn tiền** trong `/quanly-don`.',
    'Khi đơn trở lại **Đang bảo hành**, hãy bấm duyệt trong ticket này.');
  return lines.join('\n');
}

// Ticket and log buttons can be clicked concurrently. Decide from the row under
// the write lock, including the current refund state, before emitting any notice.
export function decideWarranty(db, { orderCode, reviewerId, decision, ticket, guildId }) {
  if (!['approve', 'reject'].includes(decision)) throw new Error('Thao tác bảo hành không hợp lệ.');
  return db.transaction(() => {
    const read = db.prepare('SELECT * FROM orders WHERE order_code=?');
    const order = read.get(orderCode);
    if (!order) return blocked(null, 'Không tìm thấy đơn hàng của ticket.');
    if (ticket && (ticket.guild_id !== guildId || ticket.customer_id !== order.customer_id
        || ticket.ticket_type !== 'WARRANTY' || ticket.status !== 'OPEN'
        || (ticket.related_order_code && ticket.related_order_code !== orderCode))) {
      return blocked(order, 'Ticket đã đóng hoặc không khớp với đơn. Hãy kiểm tra ticket bảo hành hiện tại.');
    }
    if (order.status === 'REFUNDED' || order.payment_status === 'REFUNDED') {
      return blocked(order, `Đơn \`${orderCode}\` đã ghi nhận hoàn tiền. Vui lòng kiểm tra sổ hoàn trước khi xử lý tiếp.`);
    }
    if (order.status === 'REFUND_PENDING') return blocked(order, pendingRefundMessage(db, order));
    if (order.status !== 'WARRANTY_OPEN') {
      // A timestamp from an earlier warranty is not proof that this ticket was approved.
      if (decision === 'approve' && approvedForTicket(db, order, ticket)) {
        return { outcome: 'already-approved', order };
      }
      const status = { COMPLETED: 'đã hoàn thành', CANCELLED: 'đã hủy', FAILED: 'thất bại',
        PROCESSING: 'đang xử lý', PENDING_PAYMENT: 'chờ thanh toán' }[order.status] || order.status;
      return blocked(order, `Đơn \`${orderCode}\` hiện ở trạng thái **${status}**. Hãy kiểm tra lịch sử đơn trước khi xử lý bảo hành.`);
    }
    if (decision === 'reject' && order.fulfillment_mode === 'SUPPLIER'
        && (!hasSupplierPayment(db, order) || !db.prepare(`SELECT 1 FROM supplier_autobuy_intents
          WHERE order_code=? AND guild_id=? AND customer_id=? AND status='DELIVERED' AND delivered_at IS NOT NULL`)
          .get(orderCode, order.guild_id, order.customer_id))) {
      return blocked(order, 'Cần đối soát thanh toán và giao hàng AutoBuy trước khi xử lý.');
    }
    const now = new Date().toISOString();
    const approved = decision === 'approve';
    const result = approved
      ? db.prepare(`UPDATE orders SET status='COMPLETED', status_changed_at=?, updated_at=?,
          warranty_completed_at=?, warranty_completed_by_id=?, warranty_count=COALESCE(warranty_count,0)+1
          WHERE order_code=? AND status='WARRANTY_OPEN'`).run(now, now, now, reviewerId, orderCode)
      : db.prepare(`UPDATE orders SET status='COMPLETED', status_changed_at=?, updated_at=?
          WHERE order_code=? AND status='WARRANTY_OPEN'`).run(now, now, orderCode);
    if (result.changes !== 1) return blocked(read.get(orderCode), 'Trạng thái đơn vừa thay đổi. Hãy kiểm tra lại.');
    recordStatusChange(db, {
      orderCode, previousStatus: order.status, newStatus: 'COMPLETED', actor: reviewerId || 'SYSTEM',
      reason: approved ? 'Warranty approved and completed' : 'Warranty rejected',
      metadata: ticket ? { ticketId: ticket.id, decision } : null,
    });
    return { outcome: approved ? 'approved' : 'rejected', previous: order, order: read.get(orderCode) };
  }).immediate();
}
