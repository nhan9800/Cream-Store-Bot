import { db, nowIso } from '../database/db.js';
import { recordSupportIntake } from './supportQuality.js';
import { randomDigits } from '../utils/id.js';
import { addMinutes } from '../utils/time.js';
import { config } from '../config.js';
import { getUnpaidOrderTicketRetention } from '../config/unpaidTicketPolicy.js';

function createTicketStmt(){return db.prepare(`INSERT INTO tickets (ticket_code,guild_id,channel_id,customer_id,opened_by_id,ticket_type,related_order_code,ticket_subject,support_source,client_request_id,last_activity_at,status,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,'OPEN',?)`);}
function ticketCodeExistsStmt(){return db.prepare('SELECT 1 FROM tickets WHERE ticket_code=? LIMIT 1');}
function getTicketByChannelStmt(){return db.prepare('SELECT * FROM tickets WHERE channel_id=?');}
function getOpenTicketByCustomerStmt(){return db.prepare(`SELECT * FROM tickets WHERE guild_id=? AND customer_id=? AND ticket_type=? AND status='OPEN' ORDER BY id DESC LIMIT 1`);}
function getOpenWarrantyTicketStmt(){return db.prepare(`SELECT * FROM tickets WHERE guild_id=? AND customer_id=? AND ticket_type='WARRANTY' AND related_order_code=? AND status='OPEN' ORDER BY id DESC LIMIT 1`);}
function closeTicketStmt(){return db.prepare(`UPDATE tickets SET status='CLOSED', closed_at=?, closed_by_id=? WHERE id=?`);}
function closeOpenTicketStmt(){return db.prepare(`UPDATE tickets SET status='CLOSED', closed_at=?, closed_by_id=? WHERE id=? AND status!='CLOSED'`);}
function reopenTicketStmt(){return db.prepare(`UPDATE tickets SET status='OPEN', closed_at=NULL, closed_by_id=NULL WHERE id=?`);}
function getTicketByIdStmt(){return db.prepare('SELECT * FROM tickets WHERE id=?');}
function scheduleAutoCloseStmt(){return db.prepare(`UPDATE tickets SET auto_close_at=?, keep_open_requested=0 WHERE id=?`);}
function clearAutoCloseStmt(){return db.prepare(`UPDATE tickets SET auto_close_at=NULL, keep_open_requested=1 WHERE id=?`);}
function unscheduleAutoCloseStmt(){return db.prepare(`UPDATE tickets SET auto_close_at=NULL WHERE id=?`);}
function dueAutoCloseTicketsStmt(){return db.prepare(`SELECT * FROM tickets WHERE guild_id=? AND status='OPEN' AND auto_close_at IS NOT NULL AND keep_open_requested=0 AND datetime(auto_close_at) <= datetime(?) ORDER BY auto_close_at ASC LIMIT ?`);}
function updateTicketAiStatusStmt(){return db.prepare(`UPDATE tickets SET ai_status=?, ai_paused_until=? WHERE id=?`);}
function getTicketByClientRequestIdStmt(){return db.prepare('SELECT * FROM tickets WHERE client_request_id=? LIMIT 1');}
function getOpenWebsiteSupportStmt(){return db.prepare(`SELECT * FROM tickets WHERE guild_id=? AND customer_id=? AND ticket_type='SUPPORT' AND support_source='WEBSITE_AI' AND status='OPEN' ORDER BY id DESC LIMIT 1`);}
function touchTicketStmt(){return db.prepare('UPDATE tickets SET last_activity_at=? WHERE id=?');}
function getOpenTicketForOrderStmt(){return db.prepare(`
  SELECT * FROM tickets
  WHERE guild_id=@guildId AND status='OPEN' AND (
    (@ticketId IS NOT NULL AND id=@ticketId)
    OR (@channelId != '' AND channel_id=@channelId)
    OR (@orderCode != '' AND related_order_code=@orderCode)
  )
  ORDER BY CASE
    WHEN @ticketId IS NOT NULL AND id=@ticketId THEN 0
    WHEN @channelId != '' AND channel_id=@channelId THEN 1
    ELSE 2
  END, id DESC
  LIMIT 1
`);}
function getOrdersLinkedToTicketStmt(){return db.prepare(`
  SELECT order_code, status, feedback_submitted_at, payment_status, payment_link_id, payment_cancel_reason, created_at
  FROM orders
  WHERE guild_id=@guildId
    AND (
      (@ticketId IS NOT NULL AND ticket_id=@ticketId)
      OR (@channelId != '' AND ticket_channel_id=@channelId)
      OR (@relatedOrderCode != '' AND order_code=@relatedOrderCode)
    )
  ORDER BY id ASC
`);}
function getFeedbackedTicketsMissingAutoCloseStmt(){return db.prepare(`
  SELECT t.* FROM tickets t
  WHERE t.guild_id=?
    AND t.id>?
    AND t.status='OPEN'
    AND t.auto_close_at IS NULL
    AND COALESCE(t.keep_open_requested, 0)=0
    AND EXISTS (
      SELECT 1 FROM orders o
      WHERE o.guild_id=t.guild_id
        AND o.status='COMPLETED'
        AND o.feedback_submitted_at IS NOT NULL
        AND (
          o.ticket_id=t.id
          OR o.ticket_channel_id=t.channel_id
          OR (t.related_order_code IS NOT NULL AND t.related_order_code=o.order_code)
        )
    )
    AND NOT EXISTS (
      SELECT 1 FROM orders pending
      WHERE pending.guild_id=t.guild_id
        AND (
          pending.ticket_id=t.id
          OR pending.ticket_channel_id=t.channel_id
          OR (t.related_order_code IS NOT NULL AND t.related_order_code=pending.order_code)
        )
        AND pending.status NOT IN ('CANCELLED', 'REFUNDED')
        AND (
          pending.status!='COMPLETED'
          OR pending.feedback_submitted_at IS NULL
        )
    )
  ORDER BY t.id ASC
  LIMIT ?
`);}


function generateTicketCode(){while(true){const c=`TKT_${randomDigits(6)}`; if(!ticketCodeExistsStmt().get(c)) return c;}}

export function createTicket({
  guildId,
  channelId,
  customerId,
  openedById,
  ticketType='ORDER',
  relatedOrderCode=null,
  ticketSubject=null,
  supportSource=(['ORDER', 'WARRANTY'].includes(ticketType) ? 'DISCORD_ORDER' : 'DISCORD_SUPPORT'),
  clientRequestId=null,
}) {
  const createdAt = nowIso(); const ticketCode = generateTicketCode();
  const result = createTicketStmt().run(
    ticketCode,
    guildId,
    channelId,
    customerId,
    openedById,
    ticketType,
    relatedOrderCode,
    ticketSubject,
    supportSource,
    clientRequestId,
    createdAt,
    createdAt,
  );
  const ticket = getTicketById(Number(result.lastInsertRowid));
  try {
    recordSupportIntake(db, ticket);
  } catch (err) {
    console.warn('[support-quality] intake', err.code || err.name);
  }
  return ticket;
}

const reserveWebsiteSupportTransaction = db.transaction(({ guildId, customerId, contact, clientRequestId }) => {
  if (clientRequestId) {
    const requested = getTicketByClientRequestIdStmt().get(clientRequestId);
    if (
      requested
      && requested.status === 'OPEN'
      && String(requested.guild_id) === String(guildId)
      && String(requested.customer_id) === String(customerId)
    ) {
      return { ticket: requested, reused: true };
    }
    // A browser may retain an idempotency key after logout or after a ticket is
    // closed. Never attach the new customer to that old ticket or reuse its key.
    if (requested) clientRequestId = null;
  }

  const openTicket = getOpenWebsiteSupportStmt().get(guildId, customerId);
  if (openTicket) return { ticket: openTicket, reused: true };

  const placeholder = `web-pending-${customerId}-${randomDigits(6)}`;
  return {
    ticket: createTicket({
      guildId,
      channelId: placeholder,
      customerId,
      openedById: customerId,
      ticketType: 'SUPPORT',
      ticketSubject: contact,
      supportSource: 'WEBSITE_AI',
      clientRequestId,
    }),
    reused: false,
  };
});

export function reserveWebsiteSupportTicket(input) {
  return reserveWebsiteSupportTransaction(input);
}
export const getTicketByChannelId = (channelId) => getTicketByChannelStmt().get(channelId) ?? null;
export const getOpenTicketByCustomer = (guildId, customerId, ticketType='ORDER') => getOpenTicketByCustomerStmt().get(guildId, customerId, ticketType) ?? null;
function getOpenTicketBySubjectStmt(){return db.prepare(`SELECT * FROM tickets WHERE guild_id=? AND customer_id=? AND ticket_type=? AND status='OPEN' AND substr(ticket_subject,1,length(?))=? ORDER BY id DESC LIMIT 1`);}
// Open ticket of this customer whose subject starts with the prefix, e.g. every Liên Quân quote ticket.
export const getOpenTicketBySubject = (guildId, customerId, ticketType, prefix) => getOpenTicketBySubjectStmt().get(guildId, customerId, ticketType, prefix, prefix) ?? null;
export const getOpenWarrantyTicket = (guildId, customerId, orderCode) => getOpenWarrantyTicketStmt().get(guildId, customerId, orderCode) ?? null;
export function closeTicket(ticketId, closedById){closeTicketStmt().run(nowIso(), closedById, ticketId); return getTicketById(ticketId);}
export function closeTicketIfOpen(ticketId, closedById){
  const result = closeOpenTicketStmt().run(nowIso(), closedById, ticketId);
  return { closed: result.changes > 0, ticket: getTicketById(ticketId) };
}
export function reopenTicket(ticketId) {
  const wasClosed = getTicketById(ticketId)?.status === 'CLOSED';
  reopenTicketStmt().run(ticketId);
  if (wasClosed) {
    // Time spent closed is not time waiting for the next answer.
    try {
      db.prepare('UPDATE ticket_response_metrics SET waiting_since_ms=NULL, last_event_ms=? WHERE ticket_id=?')
        .run(Date.now(), ticketId);
    } catch (err) {
      console.warn('[support-quality] reopen', err.code || err.name);
    }
  }
  return getTicketById(ticketId);
}
export const getTicketById = (ticketId) => getTicketByIdStmt().get(ticketId) ?? null;
export function scheduleTicketAutoClose(ticketId, minutes=5){const at=addMinutes(new Date(), minutes).toISOString(); scheduleAutoCloseStmt().run(at, ticketId); return getTicketById(ticketId);}
export function keepTicketOpen(ticketId){clearAutoCloseStmt().run(ticketId); return getTicketById(ticketId);}
export function unscheduleTicketAutoClose(ticketId){unscheduleAutoCloseStmt().run(ticketId); return getTicketById(ticketId);}
export const getDueAutoCloseTickets = (guildId, limit=20) => dueAutoCloseTicketsStmt().all(guildId, nowIso(), limit);
export function getOpenTicketForOrder(order) {
  if (!order?.guild_id) return null;
  return getOpenTicketForOrderStmt().get({
    guildId: String(order.guild_id),
    ticketId: Number.isInteger(Number(order.ticket_id)) && Number(order.ticket_id) > 0
      ? Number(order.ticket_id)
      : null,
    channelId: String(order.ticket_channel_id || ''),
    orderCode: String(order.order_code || ''),
  }) ?? null;
}
export function scheduleOrderTicketAutoClose(order, minutes=5) {
  const ticket = getOpenTicketForOrder(order);
  if (!ticket) return null;
  const state = getFeedbackAutoCloseState(ticket);
  if (!state.eligible || Number(ticket.keep_open_requested) === 1) {
    return ticket.auto_close_at ? unscheduleTicketAutoClose(ticket.id) : ticket;
  }
  return scheduleTicketAutoClose(ticket.id, minutes);
}
export function unscheduleOrderTicketAutoClose(order) {
  const ticket = getOpenTicketForOrder(order);
  if (!ticket) return null;
  return ticket.auto_close_at ? unscheduleTicketAutoClose(ticket.id) : ticket;
}
export function getFeedbackAutoCloseState(ticketOrId) {
  const ticket = typeof ticketOrId === 'object'
    ? ticketOrId
    : getTicketById(Number(ticketOrId));
  if (!ticket) {
    return { eligible: false, reason: 'ticket_not_found', linkedOrders: [], blockingOrders: [] };
  }
  const linkedOrders = getOrdersLinkedToTicketStmt().all({
    guildId: String(ticket.guild_id),
    ticketId: Number.isInteger(Number(ticket.id)) && Number(ticket.id) > 0 ? Number(ticket.id) : null,
    channelId: String(ticket.channel_id || ''),
    relatedOrderCode: String(ticket.related_order_code || ''),
  });
  const retention = getUnpaidOrderTicketRetention(ticket, linkedOrders, config.unpaidOrderTicketHours);
  const heldCodes = new Set(retention && !retention.due ? retention.pending.map(order => order.order_code) : []);
  const relevantOrders = linkedOrders.filter((order) => (
    !['CANCELLED', 'REFUNDED'].includes(String(order.status || '').toUpperCase()) || heldCodes.has(order.order_code)
  ));
  const blockingOrders = relevantOrders.filter((order) => (
    String(order.status || '').toUpperCase() !== 'COMPLETED' || !order.feedback_submitted_at
  ));
  const feedbackedOrders = relevantOrders.filter((order) => (
    String(order.status || '').toUpperCase() === 'COMPLETED' && Boolean(order.feedback_submitted_at)
  ));
  return {
    eligible: feedbackedOrders.length > 0 && blockingOrders.length === 0,
    reason: blockingOrders.length
      ? 'linked_orders_pending'
      : (feedbackedOrders.length ? 'ready' : 'no_feedbacked_order'),
    linkedOrders,
    relevantOrders,
    feedbackedOrders,
    blockingOrders,
  };
}
export function scheduleMissingFeedbackTicketAutoCloses(guildId, limit=100, minutes=2) {
  const maximum = Number(limit);
  if (!Number.isSafeInteger(maximum) || maximum < 1) return [];
  const delayMs = Math.max(0, Number(minutes) || 0) * 60_000;
  const scheduled = [];
  let afterId = 0;
  while (scheduled.length < maximum) {
    const tickets = getFeedbackedTicketsMissingAutoCloseStmt().all(String(guildId), afterId, maximum - scheduled.length);
    if (!tickets.length) break;
    for (const ticket of tickets) {
      afterId = ticket.id;
      const state = getFeedbackAutoCloseState(ticket);
      if (!state.eligible) continue;
      const dates = state.feedbackedOrders
        .map((order) => Date.parse(order.feedback_submitted_at)).filter(Number.isFinite);
      // Recover the original deadline after restart without closing a recent
      // feedback immediately or restarting a full countdown for an overdue one.
      const latestFeedback = dates.length ? Math.max(...dates) : Date.now();
      scheduleAutoCloseStmt().run(new Date(Math.max(Date.now(), latestFeedback + delayMs)).toISOString(), ticket.id);
      scheduled.push(getTicketById(ticket.id));
    }
  }
  return scheduled;
}
export function updateTicketAiStatus(ticketId, status, pausedUntil = null){
  updateTicketAiStatusStmt().run(status, pausedUntil, ticketId);
  return getTicketById(ticketId);
}
export function pauseTicketAi(ticketId, minutes = 30){
  const safeMinutes = Math.min(240, Math.max(1, Number(minutes) || 30));
  return updateTicketAiStatus(ticketId, 'PAUSED', new Date(Date.now() + safeMinutes * 60_000).toISOString());
}
export function canTicketAiRespond(ticket, now = new Date()){
  if (!ticket || ticket.status !== 'OPEN') return false;
  if (ticket.ai_status !== 'PAUSED') return true;
  if (!ticket.ai_paused_until) return false;
  return new Date(ticket.ai_paused_until).getTime() <= now.getTime();
}
export function touchTicket(ticketId){touchTicketStmt().run(nowIso(), ticketId); return getTicketById(ticketId);}

export function isTicketChannel(channel, guildConfig) {
  if (!channel) return false;
  const name = channel.name || '';
  
  // 1. Check if registered in database
  const ticket = getTicketByChannelId(channel.id);
  if (ticket) return true;

  // 2. Check if inside ticket categories
  const parentId = channel.parentId;
  if (parentId && guildConfig) {
    const ticketCategories = [
      guildConfig.ticket_category_id,
      guildConfig.support_category_id,
      guildConfig.complaint_category_id,
      guildConfig.partnership_category_id,
      guildConfig.warranty_category_id
    ].filter(Boolean);
    if (ticketCategories.includes(parentId)) return true;
  }

  // 3. Fallback check for common prefixes
  const prefixes = ['ticket-', 'bao-hanh-', 'closed-', 'nitro-', 'netflix-', 'spotify-', 'ai-', 'game-', 'gearup-', 'capcut-', 'adobe-', 'office-', 'gemini-', 'gpt-'];
  if (prefixes.some(prefix => name.startsWith(prefix))) return true;

  return false;
}

