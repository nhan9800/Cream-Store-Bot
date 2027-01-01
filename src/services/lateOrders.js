// A late paid order: the buyer says what they want in their own ticket, the shop acts on it.
// The answer is only recorded. It never changes the order, opens a refund or moves money.
import { STORE_ONE_GUILD_ID as STORE } from '../utils/locale.js';
import { classifyProduct, normalizeServiceSearch } from '../utils/serviceDetection.js';
import { isPrivateRefundTicket, openTickets } from './refundTicketNoticeService.js';
import { buildLateCard } from './lateOrderCards.js';

const DAY = 86400000;
export const LATE_DAYS = 3;
/** After this long, a buyer who chose to wait may be asked again. */
const ASK_AGAIN = 7 * DAY;
export const CHOICE_LABELS = Object.freeze({ wait: 'Chờ thêm', swap: 'Đổi gói', refund: 'Hoàn tiền', talk: 'Nói với shop' });

/** The source of these packs may already be paid for, so the shop answers a swap or refund in person. */
export function offersFor(product) {
  const { serviceType, serviceFamily } = classifyProduct(product);
  return serviceType === 'decor' || ['NITRO', 'YOUTUBE'].includes(serviceFamily) ? ['wait', 'talk'] : ['wait', 'swap', 'refund'];
}

/** Shared ExitLag packs start when five buyers have joined, which the shop announces as up to a week. */
const lateAfter = (product, days) => {
  const name = normalizeServiceSearch(product);
  return (/exit ?lag/.test(name) && /ghep/.test(name) ? Math.max(7, days) : days) * DAY;
};

const SELECT = `SELECT o.order_code code, o.guild_id guildId, o.customer_id customerId, o.product_name product, o.quantity,
    o.amount_paid paid, COALESCE(unixepoch(o.paid_at),unixepoch(o.created_at))*1000 since,
    d.due_at dueAt, c.state, c.choice, c.detail, c.channel_id channelId, c.message_id messageId, c.sent_at sentAt, c.chosen_at chosenAt,
    EXISTS(SELECT 1 FROM tickets t WHERE t.guild_id=o.guild_id AND t.customer_id=o.customer_id AND t.status='OPEN'
      AND (t.related_order_code=o.order_code OR t.channel_id=o.ticket_channel_id)) hasTicket
  FROM orders o LEFT JOIN late_order_choices c ON c.order_code=o.order_code LEFT JOIN order_due_dates d ON d.order_code=o.order_code
  WHERE o.guild_id IN ('${STORE}','WEB') AND o.status='PROCESSING' AND o.payment_status='PAID'
    AND o.delivered_at IS NULL AND COALESCE(o.fulfillment_mode,'')<>'SUPPLIER'`;

/** What to do with one row: ask, act on the answer, or reach the buyer another way. */
function group(row, now) {
  if (row.state && row.state !== 'SENT') return 'check';
  if (row.choice === 'wait') return now - row.chosenAt >= ASK_AGAIN && row.hasTicket ? 'ask' : 'wait';
  if (row.choice) return row.choice;
  if (row.state) return 'sent';
  return row.guildId === STORE && /^\d{17,20}$/.test(row.customerId) && row.hasTicket ? 'ask' : 'unreachable';
}

/** Paid, undelivered orders past their promised date, or older than `days` when nothing was promised. Oldest first. */
export function lateOrders(db, { now = Date.now(), days = LATE_DAYS } = {}) {
  return db.prepare(`${SELECT} ORDER BY since, o.id`).all()
    .filter(row => row.state || (row.dueAt ? now >= row.dueAt : now - row.since >= lateAfter(row.product, days)))
    .map(row => ({ ...row, group: group(row, now) }));
}

/** Counts for the morning card: buyers who chose something the shop still has to do. */
export function lateTotals(db) {
  const count = name => Number(db.prepare(`SELECT COUNT(*) n FROM late_order_choices c JOIN orders o ON o.order_code=c.order_code
    WHERE c.choice=? AND o.status='PROCESSING' AND o.delivered_at IS NULL`).get(name).n);
  return { refund: count('refund'), swap: count('swap'), talk: count('talk') };
}

const openOrder = (db, code) => db.prepare(`${SELECT} AND o.order_code=?`).get(code);

/** Sends one card into the buyer's private ticket. Claims first, so two managers cannot send it twice. */
export async function sendLateCard(db, { code, guild, guildConfig, actorId, now = Date.now(), days = LATE_DAYS }) {
  const row = lateOrders(db, { now, days }).find(item => item.code === code);
  if (!row) return { ok: false, message: 'đơn đã xử lý hoặc chưa trễ' };
  if (row.group !== 'ask') return { ok: false, message: row.group === 'unreachable' ? 'không có ticket riêng đang mở' : 'đã gửi thẻ trước đó' };
  let channel = null;
  for (const id of openTickets(db, { guildId: guild.id, customerId: row.customerId, orderCode: code })) {
    const found = await guild.channels.fetch(id).catch(() => null);
    if (await isPrivateRefundTicket(found, guild, row.customerId, guildConfig)) { channel = found; break; }
  }
  if (!channel) return { ok: false, message: 'ticket không còn riêng tư giữa khách và shop' };
  const claimed = db.prepare(`INSERT INTO late_order_choices(order_code,customer_id,channel_id,state,sent_by,sent_at)
    VALUES(?,?,?,'SENDING',?,?) ON CONFLICT(order_code) DO UPDATE SET channel_id=excluded.channel_id,message_id=NULL,
    state='SENDING',choice=NULL,detail=NULL,chosen_at=NULL,sent_by=excluded.sent_by,sent_at=excluded.sent_at
    WHERE choice='wait' AND chosen_at IS ?`).run(code, row.customerId, channel.id, actorId, now, row.chosenAt).changes;
  if (!claimed) return { ok: false, message: 'người khác vừa gửi thẻ này' };
  try {
    const message = await channel.send({ ...buildLateCard({ ...row, choice: null, offers: offersFor(row.product) }, { ping: true, now }),
      nonce: `late-${code}`.slice(0, 25), enforceNonce: true });
    db.prepare("UPDATE late_order_choices SET state='SENT',message_id=? WHERE order_code=?").run(message.id, code);
    return { ok: true, message: `<#${channel.id}>` };
  } catch (error) {
    // A numbered Discord error means nothing was posted. Anything else may have arrived, so never send again blindly.
    const refused = Number.isSafeInteger(error?.code);
    if (refused) db.prepare("DELETE FROM late_order_choices WHERE order_code=? AND state='SENDING'").run(code);
    else db.prepare("UPDATE late_order_choices SET state='UNCERTAIN' WHERE order_code=?").run(code);
    return { ok: false, message: refused ? `Discord từ chối (mã ${error.code})` : 'chưa chắc đã gửi, mở ticket kiểm tra' };
  }
}

/** The buyer's card, or the sentence that explains why it cannot be used. */
export function readLateCard(db, { code, userId, messageId }) {
  const card = db.prepare('SELECT * FROM late_order_choices WHERE order_code=?').get(code);
  if (!card) return { error: 'Thẻ này không còn hiệu lực. Bạn nhắn shop ngay trong ticket nhé.' };
  if (card.customer_id !== userId) return { error: 'Chỉ chủ đơn mới chọn được trên thẻ này.' };
  if (card.message_id !== messageId) return { error: 'Shop đã gửi thẻ mới hơn. Bạn chọn trên thẻ mới nhất nhé.' };
  const row = openOrder(db, code);
  if (!row) return { error: 'Shop đang xử lý đơn này rồi nên thẻ đã đóng. Bạn cần gì thêm thì nhắn ngay trong ticket nhé.' };
  return { row: { ...row, offers: offersFor(row.product) } };
}

/** Records the answer. The buyer may change it for as long as the order is still open. */
export function saveLateChoice(db, { code, userId, messageId, choice, detail = null, now = Date.now() }) {
  return db.transaction(() => {
    const { row, error } = readLateCard(db, { code, userId, messageId });
    if (error) return { error };
    if (!row.offers.includes(choice)) return { error: 'Lựa chọn này không áp dụng cho đơn của bạn.' };
    const changed = row.choice !== choice || (row.detail ?? null) !== detail;
    if (changed) db.prepare('UPDATE late_order_choices SET choice=?,detail=?,chosen_at=? WHERE order_code=?').run(choice, detail, now, code);
    return { row: { ...row, choice, detail, chosenAt: changed ? now : row.chosenAt }, changed };
  }).immediate();
}
