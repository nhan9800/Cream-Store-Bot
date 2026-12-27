import { db } from '../database/db.js';
import { getCustomerActivitySummary, getCustomerPurchaseSummary } from './customerActivityService.js';
import { orderRefundStatus } from './orderRefundStatus.js';
import { getCustomerMembershipProgress } from './roleService.js';
import { STORE_ONE_GUILD_ID } from '../utils/locale.js';

const pageSize = 4;

function scope(guildId, userId) {
  if (guildId !== STORE_ONE_GUILD_ID || !/^\d{17,20}$/.test(userId)) throw new Error('INVALID_MEMBER_CONTEXT');
  return { guildId, userId };
}

// getPoints creates a row for new accounts. Opening either card must stay read-only.
function availablePoints(args) {
  return db.prepare(`SELECT points FROM loyalty_points
    WHERE guild_id=@guildId AND customer_id=@userId`).get(args)?.points ?? 0;
}

export function memberProgress(guildId, userId) {
  const args = scope(guildId, userId);
  const purchases = getCustomerPurchaseSummary(guildId, userId);
  const activity = getCustomerActivitySummary(guildId, userId);
  const points = availablePoints(args);
  return { points, ...getCustomerMembershipProgress({
    total_spent: purchases.spent, total_completed_orders: purchases.completed,
    service_spent: activity.serviceSpent, service_activity_count: activity.activityCount,
  }) };
}

export function normalizeMemberCode(input) {
  const raw = String(input ?? '').trim().toUpperCase();
  const standard = /^(CN|CR)[ _-]?(\d{6})$/.exec(raw);
  if (standard) return standard[1] + '_' + standard[2];
  return /^[A-Z][A-Z0-9_-]{2,31}$/.test(raw) ? raw : null;
}

const filter = 'o.guild_id=@guildId AND o.customer_id=@userId';
// Match an open warranty ticket by owner and code before falling back to the sales ticket.
// Never project credentials, notes, provider responses or transaction data.
const fields = `SELECT o.order_code AS code, o.product_name AS product, o.total_amount AS amount,
  o.status, unixepoch(o.created_at) AS created, unixepoch(o.expiry_at) AS expiry,
  o.warranty_text, o.duration_months, o.duration_days, o.completed_at, o.delivered_at, o.expiry_at,
  (SELECT channel_id FROM tickets t WHERE t.guild_id=o.guild_id AND t.customer_id=o.customer_id
      AND t.status='OPEN' AND t.ticket_type='WARRANTY' AND t.related_order_code=o.order_code
      ORDER BY t.id DESC LIMIT 1) AS warrantyChannel,
    (SELECT channel_id FROM tickets t WHERE t.guild_id=o.guild_id AND t.customer_id=o.customer_id
      AND t.channel_id=o.ticket_channel_id AND t.status='OPEN') AS channel
  FROM orders o WHERE ${filter}`;

const withRefund = ({ userId }, row) => ({ ...row, refund: orderRefundStatus({ order_code: row.code, customer_id: userId, status: row.status }) });

export function memberOrders(guildId, userId, { page = 0, code } = {}) {
  const args = scope(guildId, userId);
  if (code !== undefined) {
    const normalized = normalizeMemberCode(code);
    const order = normalized && db.prepare(fields + ' AND o.order_code=@code').get({ ...args, code: normalized });
    return { lookup: true, rows: order ? [withRefund(args, order)] : [] };
  }
  const list = readPage(args, page, `SELECT COUNT(*) AS n FROM orders o WHERE ${filter}`, fields + ' ORDER BY o.id DESC');
  return { ...list, rows: list.rows.map(row => withRefund(args, row)) };
}

// Return only the fields customers can see. Transaction descriptions can contain internal notes.
export function memberPointHistory(guildId, userId, page = 0) {
  const args = scope(guildId, userId);
  const source = ' FROM loyalty_transactions WHERE guild_id=@guildId AND customer_id=@userId';
  return readPage(args, page, 'SELECT COUNT(*) AS n' + source,
    'SELECT points, type, related_code AS code, unixepoch(created_at) AS created' + source +
    ' ORDER BY created_at DESC, id DESC', availablePoints);
}

function readPage(args, page, countSql, rowsSql, balance) {
  if (!Number.isSafeInteger(page) || page < 0) throw new Error('INVALID_MEMBER_PAGE');
  return db.transaction(() => {
    const count = db.prepare(countSql).get(args).n;
    const pages = Math.max(1, Math.ceil(count / pageSize));
    const current = Math.min(page, pages - 1);
    const rows = db.prepare(rowsSql + ' LIMIT @limit OFFSET @offset')
      .all({ ...args, limit: pageSize, offset: current * pageSize });
    return { count, page: current, pages, rows, ...(balance && { points: balance(args) }) };
  })();
}

export function openMemberTickets(guildId, userId) {
  return db.prepare(`SELECT ticket_type AS kind,channel_id AS channel FROM tickets
    WHERE guild_id=@guildId AND customer_id=@userId AND status='OPEN'
    AND ticket_type IN ('ORDER','WARRANTY','SUPPORT') ORDER BY id DESC LIMIT 4`)
    .all(scope(guildId, userId));
}
