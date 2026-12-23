// Keep lookups local. Listing a page must never trigger Discord REST or checkout.
export const linkedOrderTicket = `o.guild_id = t.guild_id AND o.customer_id = t.customer_id
  AND (o.ticket_id = t.id OR o.order_code = t.related_order_code
    OR (o.ticket_channel_id = t.channel_id AND length(t.channel_id) BETWEEN 15 AND 22
        AND t.channel_id NOT GLOB '*[^0-9]*'))`;
const linked = linkedOrderTicket;

function searchText(value) {
  if (typeof value !== 'string') return '';
  const q = value.trim().slice(0, 100);
  const channel = q.match(/^<#(\d{15,22})>$/) || q.match(/^https:\/\/discord\.com\/channels\/\d{15,22}\/(\d{15,22})(?:\/\d{15,22})?\/?$/i);
  if (channel) return channel[1];
  const code = q.match(/^#?\s*(CN|CR|TKT)[ _-]?(\d{6})$/i);
  return code ? code[1].toUpperCase() + '_' + code[2] : q;
}

function list(db, guild, query, tickets) {
  const limit = Math.min(150, Math.max(1, Math.trunc(Number(query.limit)) || (tickets ? 150 : 50)));
  const offset = Math.min(2147483647, Math.max(0, Math.trunc(Number(query.offset)) || 0));
  const alias = tickets ? 't' : 'o';
  const args = { guild };
  const conditions = [alias + '.guild_id = @guild'];
  const status = String(query.status || '').toUpperCase();
  if (status && status !== 'ALL') {
    conditions.push(alias + '.status = @status');
    args.status = status;
  }
  const processing = !tickets && status === 'PROCESSING';
  if (processing && query.age === '7d') {
    conditions.push("date(o.created_at, '+7 hours') <= date('now', '+7 hours', '-7 days')");
  }
  const q = searchText(query.q);
  let priority = '';
  if (tickets && query.order !== undefined) {
    // An invalid/missing link must never open an unrelated recent conversation.
    args.order = searchText(query.order).toUpperCase();
    conditions.push(`@order <> '' AND EXISTS (SELECT 1 FROM orders o WHERE o.order_code = @order AND ${linked})`);
    priority = 'CASE WHEN t.id = (SELECT ticket_id FROM orders WHERE guild_id = @guild AND order_code = @order) THEN 0 ELSE 1 END,';
  } else if (q) {
    args.q = q;
    const contains = column => `instr(lower(${column}), lower(@q)) > 0`;
    const fields = tickets ? ['t.ticket_code', 't.ticket_subject', 't.channel_id'] : ['o.order_code', 'o.product_name', 'o.ticket_channel_id'];
    const matches = [...fields, alias + '.customer_id', 'u.display_name', 'u.discord_username'].map(contains);
    if (tickets) {
      // Archive metadata only. Never index token hashes, DMs or private message text.
      matches.push(`EXISTS (SELECT 1 FROM ticket_transcript_archives a
        WHERE a.ticket_id = t.id AND a.guild_id = t.guild_id AND a.status = 'ACTIVE'
          AND a.revoked_at IS NULL AND (a.expires_at IS NULL OR datetime(a.expires_at) > datetime('now'))
          AND (${contains('a.archive_code')} OR ${contains('a.channel_name')} OR ${contains('a.ticket_code')}))`);
    }
    matches.push(tickets
      ? `EXISTS (SELECT 1 FROM orders o WHERE ${linked} AND (${contains('o.order_code')} OR ${contains('o.product_name')}))`
      : `EXISTS (SELECT 1 FROM tickets t WHERE ${linked} AND ${contains('t.ticket_code')})`);
    conditions.push('(' + matches.join(' OR ') + ')');
    priority = `CASE WHEN ${fields[0]} = upper(@q) THEN 0 ELSE 1 END,`;
  }
  const from = `FROM ${tickets ? 'tickets t' : 'orders o'}
    LEFT JOIN web_users u ON u.id = COALESCE(
      (SELECT id FROM web_users WHERE discord_id = ${alias}.customer_id), ${alias}.customer_id)
    WHERE ${conditions.join(' AND ')}`;
  const fields = tickets ? 't.*' : `o.id, o.order_code, o.product_name, o.quantity, o.customer_id, o.note,
    o.status, o.payment_status, o.payment_provider, o.total_amount, o.amount_paid, o.created_at,
    o.duration_months, o.duration_days, o.expiry_at, o.discord_product_url, o.claimed_by_id,
    CASE WHEN o.status='PROCESSING' THEN (
      SELECT MAX(datetime(COALESCE(t.last_activity_at, t.created_at))) FROM tickets t WHERE ${linked}
    ) END AS ticket_last_activity_at`;
  const sort = tickets
    ? "CASE WHEN t.status = 'OPEN' THEN 0 ELSE 1 END, COALESCE(t.last_activity_at, t.created_at) DESC, t.id DESC"
    : processing ? 'datetime(o.created_at) ASC, o.id ASC' : 'o.created_at DESC, o.id DESC';
  const { total } = db.prepare('SELECT count(*) AS total ' + from).get(args);
  const data = db.prepare(`SELECT ${fields}, COALESCE(u.discord_username, u.display_name) AS customer_name,
    u.discord_avatar AS customer_avatar ${from} ORDER BY ${priority} ${sort} LIMIT @limit OFFSET @offset`)
    .all({ ...args, limit, offset });
  return { data, total, limit, offset };
}

export function listAdminOrders(db, guild, query) {
  const page = list(db, guild, query, false);
  for (const order of page.data) order.customer_name ||= 'Khách #' + order.customer_id.slice(-4);
  return page;
}

export function listAdminTickets(db, guild, query) {
  const page = list(db, guild, query, true);
  const codes = db.prepare(`SELECT o.order_code FROM orders o JOIN tickets t ON ${linked}
    WHERE t.guild_id = ? AND t.id = ?
    ORDER BY o.order_code = ? DESC, o.created_at DESC, o.id DESC LIMIT 50`);
  const match = searchText(query.order ?? query.q).toUpperCase();
  for (const ticket of page.data) {
    ticket.order_codes = codes.all(guild, ticket.id, match).map(row => row.order_code);
    if (!ticket.order_codes.includes(ticket.related_order_code)) ticket.related_order_code = ticket.order_codes[0] || null;
  }
  return page;
}
