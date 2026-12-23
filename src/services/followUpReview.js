import { linkedOrderTicket } from './adminHistory.js';

// One read for the whole queue. No credentials, bank data, chat content or raw payment payloads.
const evidence = `
  WITH scope AS (
    SELECT order_code, guild_id, customer_id, status, status_changed_at, ticket_id, ticket_channel_id,
      payment_provider, payment_status, amount_paid, total_amount, completed_at, delivered_at, completion_message_id
    FROM orders WHERE guild_id=@guild AND order_code IN (SELECT value FROM json_each(@codes))
  ), links AS (
    SELECT o.order_code, count(*) AS linked, sum(t.status='OPEN') AS opened, sum(t.status='CLOSED') AS closed,
      max(unixepoch(coalesce(t.last_activity_at,t.created_at)))*1000 AS activity
    FROM scope o JOIN tickets t ON ${linkedOrderTicket}
    WHERE o.status='PROCESSING' GROUP BY o.order_code
  ), receipts AS (
    SELECT order_code, sum(amount) AS received, min(coalesce(amount,0)) AS smallest
    FROM payment_events WHERE order_code IN (SELECT order_code FROM scope) GROUP BY order_code
  ), debits AS (
    SELECT o.order_code, count(*) AS entries, sum(w.amount) AS amount,
      min(w.customer_id=o.customer_id) AS owns
    FROM scope o JOIN wallet_transactions w ON w.related_code=o.order_code AND w.guild_id=o.guild_id
    WHERE w.type IN ('PAYMENT','PAY_ORDER') GROUP BY o.order_code
  ), prior AS (
    SELECT order_code, max(new_status='REFUNDED') AS refunded,
      max(new_status IN ('COMPLETED','DELIVERED','DONE')) AS delivery
    FROM order_status_history WHERE order_code IN (SELECT order_code FROM scope) GROUP BY order_code
  ), returned AS (
    SELECT DISTINCT related_code AS order_code FROM wallet_transactions
    WHERE guild_id=@guild AND amount<>0 AND upper(type) LIKE '%REFUND%'
      AND related_code IN (SELECT order_code FROM scope)
  )
  SELECT o.order_code AS code, o.status, o.amount_paid AS paid,
    (o.payment_status='PAID' AND o.amount_paid>0 AND o.amount_paid=o.total_amount
      AND CASE WHEN o.payment_provider='WALLET' THEN
        d.entries=1 AND d.owns AND d.amount=-o.amount_paid AND p.order_code IS NULL
      ELSE p.received=o.amount_paid AND p.smallest>0 AND d.order_code IS NULL END) AS matched,
    l.linked, l.opened, l.closed, l.activity,
    (o.delivered_at IS NOT NULL OR o.completed_at IS NOT NULL OR o.completion_message_id IS NOT NULL
      OR coalesce(h.delivery,0) OR f.status IN ('DELIVERED','SENDING')) AS delivered,
    (r.order_code IS NOT NULL OR w.order_code IS NOT NULL OR coalesce(h.refunded,0)) AS refunded,
    c.stage, c.quote_json, c.quote_revision, c.accepted_quote_revision,
    (c.accepted_at IS NOT NULL AND length(c.bank_encrypted)>0) AS confirmed,
    (c.pending_quote_revision IS NOT NULL OR c.pending_quote_json IS NOT NULL) AS revised
  FROM scope o LEFT JOIN links l USING(order_code) LEFT JOIN receipts p USING(order_code)
    LEFT JOIN debits d USING(order_code) LEFT JOIN prior h USING(order_code) LEFT JOIN returned w USING(order_code)
    LEFT JOIN order_fulfillments f USING(order_code)
    LEFT JOIN order_refunds r ON r.order_code=o.order_code AND r.guild_id=o.guild_id AND r.voided_at IS NULL
    LEFT JOIN order_refund_cases c ON o.status='REFUND_PENDING' AND c.order_code=o.order_code
      AND c.customer_id=o.customer_id AND c.guild_id=o.guild_id AND c.pending_status_at=o.status_changed_at
`;

function readQuote(row) {
  let q;
  try { q=JSON.parse(row.quote_json); } catch { return null; }
  if (!q || q.paid!==row.paid) return null;
  const {paid, usageDeduction:usage, fee, otherDeduction:other=0, refund}=q;
  if (![paid,usage,fee,other,refund].every(Number.isSafeInteger)
    || usage<0 || fee<0 || refund<1 || refund>paid || paid-usage-fee-other!==refund) return null;
  return {paid,usage,fee,other,refund};
}

function reconcile(row, admin) {
  if (row.status==='PROCESSING') {
    const ticketState=row.linked>1?'multiple':row.opened?'open':row.closed?'closed':'missing';
    return {type:'aging', ticketState, lastActivity:row.activity, paymentMatched:!!row.matched,
      deliveryTrace:!!row.delivered, refundTrace:!!row.refunded};
  }
  if (row.refunded || row.status==='REFUNDED') return {type:'refund',state:'recorded',issue:'ledger'};
  if (row.status!=='REFUND_PENDING') return;
  const check=issue=>({type:'refund',state:'check',issue});
  if (!row.stage) return check('case');
  if (!row.matched) return check('receipt');
  const quote=readQuote(row);
  if (!quote) return check('amount');
  const confirmed=row.stage==='READY_TO_PAY' && row.confirmed && row.quote_revision>0
    && row.accepted_quote_revision===row.quote_revision;
  const waiting=row.stage==='AWAITING_DETAILS' && !row.confirmed && row.accepted_quote_revision==null && row.quote_revision>0;
  if (row.revised || (!confirmed && !waiting)) return check('revision');
  return {type:'refund',state:confirmed?'confirmed':'waiting',issue:null,...(admin?{quote}:{})};
}

export function reviewQueue(db,guild,rows,admin=false) {
  const target=rows.filter(r=>r.code && (r.band==='7d'||r.service));
  if (!target.length) return true;
  let inspected;
  try {
    inspected=db.prepare(evidence).all({guild,codes:JSON.stringify([...new Set(target.map(r=>r.code))])});
  } catch (error) {
    // New stores may not have initialized refund history yet. Keep basic assignments available.
    if (error.code==='SQLITE_ERROR' && /no such (table|column)/.test(error.message)) return false;
    throw error;
  }
  const byCode=new Map(inspected.map(row=>[row.code,reconcile(row,admin)]));
  for (const row of target) {
    const review=byCode.get(row.code);
    if (review && (review.type==='aging' ? !row.service : row.service)) row.review=review;
  }
  return true;
}
