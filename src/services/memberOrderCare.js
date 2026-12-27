import { db } from '../database/db.js';
import { orderRefundView, orderWarrantyView } from './orderCustomerView.js';
import { ORDER_PROGRESS_STAGES } from './orderProgressService.js';
import { orderRefundStatus } from './orderRefundStatus.js';

// Customer-owned rows only. Never forward notes, IDs, ticket contents or emails.
// The first warranty responder is not necessarily the original salesperson.
export function attachMemberCare(rows, client) {
  if (!rows.length) return;
  const lookup = db.prepare(`SELECT o.claimed_by_id, o.warranty_completed_at, o.warranty_completed_by_id,
    (SELECT stage FROM order_progress_events WHERE order_code=o.order_code ORDER BY id DESC LIMIT 1) stage,
    t.status ticket_status, t.created_at opened_at, t.last_activity_at, m.first_staff_id, m.waiting_since_ms
    FROM orders o LEFT JOIN tickets t ON t.id=(
      SELECT id FROM tickets WHERE guild_id=o.guild_id AND customer_id=o.customer_id
      AND related_order_code=o.order_code AND ticket_type='WARRANTY' ORDER BY (status='OPEN') DESC,id DESC LIMIT 1)
    LEFT JOIN ticket_response_metrics m ON m.ticket_id=t.id AND m.guild_id=t.guild_id
    WHERE o.order_code=? AND o.customer_id=? AND o.guild_id=?`);
  for (const row of rows) {
    row.warranty = orderWarrantyView(row);
    row.refund = orderRefundView(orderRefundStatus(row));
    const info = lookup.get(row.order_code,row.customer_id,row.guild_id);
    if (!info) continue;
    const open = ['WARRANTY_OPEN','WARRANTY'].includes(row.status);
    const live = open && info.ticket_status === 'OPEN';
    const resolved = !open && row.status === 'COMPLETED' && info.warranty_completed_at;
    const staffId = open ? (live && info.first_staff_id) : resolved ? info.warranty_completed_by_id : info.claimed_by_id;
    const member = staffId && client?.guilds?.cache?.get(row.guild_id)?.members?.cache?.get(staffId);
    row.care = {
      stage: Object.hasOwn(ORDER_PROGRESS_STAGES,info.stage) ? info.stage : null,
      staff: member?.displayName?.slice(0,64) || null,
      warranty: open ? (live && info.first_staff_id ? (info.waiting_since_ms ? 'waiting_staff' : 'responded') : 'received')
        : resolved ? 'resolved' : null,
      updatedAt: live ? info.last_activity_at || info.opened_at : resolved || row.status_changed_at,
    };
  }
}
