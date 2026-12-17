const PAGE_SIZE = 6;
const DAY = 86400;

// Shop-wide counters are independent from the number of records shown. Restrict
// the projection even for a private view: no customer data or message text.
const paid = `
  SELECT o.id, o.order_code AS code, t.channel_id AS channel,
    COALESCE(unixepoch(o.paid_at), unixepoch(o.status_changed_at), unixepoch(o.created_at)) AS since,
    unixepoch(o.paid_at) IS NOT NULL AS paymentTime,
    o.fulfillment_mode = 'SUPPLIER' AS autoBuy, NULLIF(TRIM(o.claimed_by_id),'') IS NOT NULL AS claimed
  FROM orders o LEFT JOIN tickets t ON t.guild_id=o.guild_id AND t.customer_id=o.customer_id
    AND t.channel_id=o.ticket_channel_id AND t.status='OPEN'
  WHERE o.guild_id=@guildId AND o.status='PROCESSING' AND o.payment_status='PAID'`;

const tickets = `
  SELECT id, ticket_code AS code, channel_id AS channel, related_order_code AS related,
    unixepoch(created_at) AS since, unixepoch(last_activity_at) AS activity
  FROM tickets WHERE guild_id=@guildId AND status='OPEN' AND ticket_type=@kind`;

const queues = { paid: null, warranty: 'WARRANTY', support: 'SUPPORT' };

export function readDashboardQueues(db, { guildId, view = 'overview', page = 0, now = Date.now() }) {
  if (!guildId || (view !== 'overview' && !Object.hasOwn(queues, view))
    || !Number.isSafeInteger(page) || page < 0) throw new Error('INVALID_DASHBOARD_QUEUE');

  const cutoff = Math.floor(now / 1000) - DAY;
  return db.transaction(() => {
    const totals = {};
    let rows = [], current = 0, pages = 1;
    for (const [key, kind] of Object.entries(queues)) {
      const source = kind ? tickets : paid;
      const args = kind ? { guildId, kind } : { guildId };
      const stats = db.prepare(`SELECT COUNT(*) AS count, COUNT(*) FILTER (WHERE since <= @cutoff) AS aged
        FROM (${source})`).get({ ...args, cutoff });
      totals[key] = stats;
      if (view !== key) continue;
      pages = Math.max(1, Math.ceil(stats.count / PAGE_SIZE));
      current = Math.min(page, pages - 1);
      rows = db.prepare(`SELECT * FROM (${source}) ORDER BY since IS NULL, since, id LIMIT @limit OFFSET @offset`)
        .all({ ...args, limit: PAGE_SIZE, offset: current * PAGE_SIZE });
    }
    return { view, totals, rows, page: current, pages, cutoff, now };
  })();
}
