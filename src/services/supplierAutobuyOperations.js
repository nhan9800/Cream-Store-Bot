import { STORE_ONE_GUILD_ID as STORE } from '../utils/locale.js';
import { telegramQueueStatusSql } from '../utils/telegramCustomer.js';

const DAY = 86400000;
const VN_OFFSET = 7 * 3600000;
const PAGE_SIZE = 6;
const providers = ['cdkvietnam', 'dopermind'];
const paid = `FROM supplier_autobuy_intents i JOIN orders o
  ON o.order_code=i.order_code AND o.guild_id=i.guild_id AND o.customer_id=i.customer_id
  WHERE i.guild_id=? AND i.provider IN ('cdkvietnam','dopermind')
    AND o.fulfillment_mode='SUPPLIER' AND o.payment_status='PAID'`;
const awaiting = `o.status='PROCESSING' AND i.status!='DELIVERED'`;

// Only aggregate paid order value. Do not read payloads, bank references,
// usernames, costs or supplier responses, even for the private manager view.
export function readSupplierOperations(db, { guildId, days, page, now = Date.now() }) {
  if (guildId !== STORE || ![1, 7].includes(days) || !Number.isInteger(page) || page < 0 || page > 9999)
    throw new Error('INVALID_OPERATIONS_VIEW');
  const start = Math.floor((now + VN_OFFSET) / DAY) * DAY - VN_OFFSET - (days - 1) * DAY;
  const iso = ms => new Date(ms).toISOString();
  return db.transaction(() => {
    const totals = db.prepare(`SELECT i.provider, COUNT(*) AS orders, SUM(o.total_amount) AS value,
      SUM(o.status='COMPLETED') AS completed ${paid}
      AND o.status IN ('COMPLETED','PROCESSING') AND julianday(o.paid_at) BETWEEN julianday(?) AND julianday(?)
      GROUP BY i.provider`).all(STORE, iso(start), iso(now));
    // The queue deliberately spans all dates, including unresolved older orders.
    const backlog = db.prepare(`SELECT i.provider, COUNT(*) AS waiting,
      COUNT(CASE WHEN julianday(o.paid_at)<=julianday(?) THEN 1 END) AS overdue,
      COUNT(CASE WHEN i.status='WAITING_SUPPLIER_FUNDS' THEN 1 END) AS funding,
      COUNT(CASE WHEN i.status IN ('REVIEW','UNKNOWN','RECONCILING','BLOCKED') THEN 1 END) AS review
      ${paid} AND ${awaiting} GROUP BY i.provider`).all(iso(now - 15 * 60000), STORE);
    const count = backlog.reduce((n, b) => n + b.waiting, 0);
    const pages = Math.max(1, Math.ceil(count / PAGE_SIZE));
    const current = Math.min(page, pages - 1);
    const queue = count ? db.prepare(`SELECT i.provider, o.order_code AS code, ${telegramQueueStatusSql('o.customer_id', 'i.status')} AS status, o.paid_at AS paidAt
      ${paid} AND ${awaiting}
      ORDER BY julianday(o.paid_at),o.order_code LIMIT ? OFFSET ?`).all(STORE, PAGE_SIZE, current * PAGE_SIZE) : [];
    const sources = providers.map(provider => ({
      provider, orders: 0, value: 0, completed: 0, waiting: 0, overdue: 0, funding: 0, review: 0,
      ...totals.find(t => t.provider === provider), ...backlog.find(b => b.provider === provider),
    }));
    return { days, now, page: current, pages, count, sources, queue };
  })();
}

// Keep mismatched rows out of the purchase queue. This view never initiates a retry.
export function readSupplierExceptions(db, { guildId, page }) {
  if (guildId !== STORE || !Number.isInteger(page) || page < 0 || page > 9999)
    throw new Error('INVALID_OPERATIONS_VIEW');
  const methods = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='supplier_autobuy_payment_methods'").get();
  const missingEvidence = methods ? `NOT EXISTS (
    SELECT 1 FROM supplier_autobuy_payment_methods m
    WHERE m.order_code=o.order_code AND m.method=o.payment_provider AND (
      (m.method='PAYOS' AND EXISTS (SELECT 1 FROM payment_events e WHERE e.provider='PAYOS'
        AND e.transaction_id=o.paid_transaction_id AND e.order_code=o.order_code AND e.amount=o.amount_paid))
      OR (m.method='WALLET' AND substr(o.paid_transaction_id,1,7)='WALLET_' AND o.amount_paid=o.total_amount
        AND EXISTS (SELECT 1 FROM wallet_transactions w WHERE w.guild_id=o.guild_id AND w.customer_id=o.customer_id
          AND w.related_code=o.order_code AND w.type='PAYMENT' AND w.amount=-o.total_amount)))
  )` : '1';
  const mismatches = `FROM orders o LEFT JOIN supplier_autobuy_intents i ON i.order_code=o.order_code
    AND i.guild_id=o.guild_id AND i.customer_id=o.customer_id
    WHERE o.guild_id=? AND o.fulfillment_mode='SUPPLIER' AND (
      (o.status='COMPLETED' AND (o.payment_status!='PAID' OR i.status IS NOT 'DELIVERED'))
      OR (o.status='PROCESSING' AND (i.status='DELIVERED' OR o.payment_status!='PAID'))
      OR (o.payment_status='PAID' AND o.status IN ('PROCESSING','COMPLETED') AND
        (i.order_code IS NULL OR o.amount_paid<o.total_amount OR i.sale_amount!=o.total_amount
          OR COALESCE(o.paid_transaction_id,'')='' OR o.paid_transaction_id LIKE 'MANUAL%' OR ${missingEvidence}))
    )`;
  return db.transaction(() => {
    const count = db.prepare('SELECT COUNT(*) AS n ' + mismatches).get(STORE).n;
    const pages = Math.max(1, Math.ceil(count / PAGE_SIZE));
    const current = Math.min(page, pages - 1);
    const queue = db.prepare(`SELECT o.order_code AS code, o.status AS orderState,
      (o.payment_status='PAID' AND (${missingEvidence} OR o.paid_transaction_id LIKE 'MANUAL%')) AS missingReceipt,
      o.payment_status AS payment, i.status AS delivery ${mismatches}
      ORDER BY o.order_code LIMIT ? OFFSET ?`).all(STORE, PAGE_SIZE, current * PAGE_SIZE);
    return { exceptions: true, count, pages, page: current, queue };
  })();
}

// Called only after fresh manager authorization in the private interaction.
// Refreshing this report never refreshes stock, issues a quote or polls PayOS.
export async function getSupplierOperations(options) {
  const [{ db }, { getSupplierCatalogHealth }, { getSupplierAutobuyOrderHealth }] = await Promise.all([
    import('../database/db.js'), import('./supplierAutobuyCatalogService.js'), import('./supplierAutobuyOrderService.js'),
  ]);
  if (options.exceptions) return readSupplierExceptions(db, options);
  const report = readSupplierOperations(db, options);
  const worker = getSupplierAutobuyOrderHealth();
  return { ...report, workerRunning: worker.workerRunning, monitor: worker.monitor?.status,
    sources: report.sources.map(row => ({ ...row, catalog: getSupplierCatalogHealth(row.provider) })) };
}
