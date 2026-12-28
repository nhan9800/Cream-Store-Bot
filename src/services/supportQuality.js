import { STORE_ONE_GUILD_ID } from '../utils/locale.js';

const day = 86400000;
const id = value => /^\d{17,20}$/.test(value ?? '');
function eligible(ticket) {
  return ticket?.guild_id === STORE_ONE_GUILD_ID && ticket.status === 'OPEN'
    && ['SUPPORT','WARRANTY'].includes(ticket.ticket_type)
    && ticket.support_source !== 'WEBSITE_AI' && id(ticket.channel_id) && id(ticket.customer_id);
}

// A form or the first new customer message starts the clock. Further customer
// messages must not reset it. Store only timings and the first human responder.
function request(db, ticket, at) {
  db.prepare(`INSERT INTO ticket_response_metrics
    (ticket_id,guild_id,first_request_ms,waiting_since_ms,last_event_ms) VALUES (?,?,?,?,?)
    ON CONFLICT(ticket_id) DO UPDATE SET
      first_request_ms=CASE WHEN first_reply_ms IS NULL AND waiting_since_ms IS NULL
        THEN excluded.first_request_ms ELSE first_request_ms END,
      waiting_since_ms=COALESCE(waiting_since_ms, excluded.waiting_since_ms),
      last_event_ms=excluded.last_event_ms
    WHERE guild_id=excluded.guild_id AND last_event_ms<excluded.last_event_ms`)
    .run(ticket.id, ticket.guild_id, at, at, at);
}

export function recordSupportIntake(db, ticket) {
  if (!eligible(ticket) || ticket.customer_id !== ticket.opened_by_id) return;
  const at = Date.parse(ticket.created_at);
  if (Number.isFinite(at)) request(db, ticket, at);
}

export function recordSupportMessage(db, ticket, message, staff) {
  if (!eligible(ticket) || message.guildId !== ticket.guild_id || message.channel?.id !== ticket.channel_id
    || message.author.bot || message.system || message.webhookId || !id(message.author.id)
    || (!message.content?.trim() && !message.attachments?.size && !message.stickers?.size)) return;
  const at = message.createdTimestamp;
  if (!Number.isSafeInteger(at) || at < Date.parse(ticket.created_at)) return;
  if (message.author.id === ticket.customer_id) return request(db, ticket, at);
  if (!staff) return;
  db.prepare(`UPDATE ticket_response_metrics SET
    first_staff_id=COALESCE(first_staff_id,?), first_reply_ms=COALESCE(first_reply_ms,?),
    waiting_since_ms=NULL,last_event_ms=?
    WHERE ticket_id=? AND guild_id=? AND waiting_since_ms IS NOT NULL AND last_event_ms<=?`)
    .run(message.author.id, at, at, ticket.id, ticket.guild_id, at);
}

// Keep the original request time, including when an existing warranty is reused.
// Retain the source measurements for audit, but count only the destination.
export function carrySupportRequest(db, sourceId, targetId) {
  db.prepare(`INSERT INTO ticket_response_metrics
    (ticket_id,guild_id,first_request_ms,first_reply_ms,first_staff_id,waiting_since_ms,last_event_ms)
    SELECT ?,guild_id,first_request_ms,first_reply_ms,first_staff_id,waiting_since_ms,last_event_ms
    FROM ticket_response_metrics WHERE ticket_id=?
    ON CONFLICT(ticket_id) DO UPDATE SET
      first_request_ms=min(first_request_ms,excluded.first_request_ms),
      first_staff_id=CASE WHEN first_reply_ms IS NULL OR excluded.first_reply_ms<first_reply_ms
        THEN excluded.first_staff_id ELSE first_staff_id END,
      first_reply_ms=coalesce(min(first_reply_ms,excluded.first_reply_ms),first_reply_ms,excluded.first_reply_ms),
      waiting_since_ms=CASE WHEN first_reply_ms IS NULL AND excluded.first_reply_ms IS NULL
        THEN coalesce(min(waiting_since_ms,excluded.waiting_since_ms),waiting_since_ms,excluded.waiting_since_ms)
        WHEN excluded.last_event_ms > last_event_ms THEN excluded.waiting_since_ms ELSE waiting_since_ms END,
      last_event_ms=max(last_event_ms,excluded.last_event_ms)`).run(targetId, sourceId);
}

const source = `FROM ticket_response_metrics r JOIN tickets t ON r.ticket_id=t.id AND r.guild_id=t.guild_id
  WHERE r.guild_id=@guild AND t.ticket_type IN ('SUPPORT','WARRANTY')
  AND NOT EXISTS (SELECT 1 FROM support_warranty_transfers x WHERE x.source_ticket_id=t.id
    AND x.source_type='SUPPORT' AND x.status='DONE')`;
const period = source + ' AND r.first_request_ms BETWEEN @start AND @now';

export function readSupportQuality(db, guild, days, now = Date.now()) {
  if (guild !== STORE_ONE_GUILD_ID || ![7,30].includes(days)) throw new Error('INVALID_SUPPORT_REPORT');
  const params = { guild, start: now - days * day, now };
  return db.transaction(() => {
    const totals = db.prepare(`SELECT COUNT(*) AS requests, COUNT(first_reply_ms) AS replies,
      AVG(first_reply_ms-first_request_ms) AS mean, SUM(t.status='CLOSED' AND first_reply_ms IS NULL) AS closedSilent
      ${period}`).get(params);
    const staff = db.prepare(`SELECT first_staff_id AS staff, COUNT(*) AS replies,
      AVG(first_reply_ms-first_request_ms) AS mean ${period}
      AND first_reply_ms IS NOT NULL GROUP BY first_staff_id ORDER BY replies DESC,staff LIMIT 6`).all(params);
    const waiting = db.prepare(`SELECT t.channel_id AS channel, r.waiting_since_ms AS since,
      COUNT(*) OVER () AS total ${source} AND t.status='OPEN' AND waiting_since_ms IS NOT NULL
      ORDER BY waiting_since_ms, t.id LIMIT 3`).all({ guild });
    // Order reviews describe the entire purchase, not an individual agent.
    const reviews = db.prepare(`SELECT COUNT(*) AS count, AVG(stars) AS stars,
      COUNT(*) FILTER (WHERE stars<=2) AS low FROM feedbacks WHERE guild_id=@guild
      AND stars BETWEEN 1 AND 5 AND order_id IS NOT NULL
      AND unixepoch(created_at) BETWEEN @start/1000 AND @now/1000`).get(params);
    return { totals, staff, waiting, reviews };
  })();
}
