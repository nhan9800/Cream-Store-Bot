import { randomUUID } from 'node:crypto';
import { STORE_ONE_GUILD_ID } from '../utils/locale.js';
import { isTelegramCustomer, telegramTicketChannel } from '../utils/telegramCustomer.js';
import { dueOf } from './orderDueDates.js';
import { canCancelUnpaidOrder } from './orderStateMachine.js';

const QUOTE_ID = /^[a-f0-9-]{36}$/i;
const ORDER_CODE = /^CN_\d{6,20}$/;
const QUOTE_MS = 10 * 60_000;
/** A Noel request waits for the owner, who may be asleep. */
const REQUEST_MS = 24 * 3600_000;
const MAX_TOTAL = 100_000_000;
const deny = code => { throw Object.assign(new Error(code), { code }); };

/**
 * One row per quote, which becomes the order's hand-over row. The columns the
 * Telegram store reads have the same names as in supplier_autobuy_intents.
 */
export function ensureTelegramPackTable(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS telegram_pack_orders (
    quote_id TEXT PRIMARY KEY, order_code TEXT UNIQUE, guild_id TEXT NOT NULL, customer_id TEXT NOT NULL, pack_key TEXT NOT NULL,
    product_name TEXT NOT NULL, quantity INTEGER NOT NULL, unit_price INTEGER NOT NULL, term_text TEXT, warranty_text TEXT,
    needs_owner INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'PENDING', encrypted_payload TEXT, last_error TEXT,
    expires_at TEXT NOT NULL, delivered_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);`);
}

/**
 * Orders for the shop's own packs bought inside the Telegram chat. They live in
 * the ordinary order book as MANUAL orders: PayOS only, no supplier, no wallet,
 * and nothing is delivered until the owner hands it over.
 *
 * `findPack` reads the current catalogue. A price is never taken from a button.
 */
export function createTelegramPackOrders({ db, findPack, createOrder, readOrder, markOrderCompleted, saveDelivery, cancelOrder, createTicket,
  payosLink, syncPayos, verifyCancellation, paymentMetadata, encrypt, decrypt, guildConfig, customerFlag, ticketMute,
  attachReferral = () => {}, publishOrder = async () => {}, refreshOrder = async () => {}, now = Date.now, id = randomUUID }) {
  ensureTelegramPackTable(db);
  const stamp = (ms = now()) => new Date(ms).toISOString();
  const rowOf = code => db.prepare('SELECT * FROM telegram_pack_orders WHERE order_code=?').get(code);

  function guard(guildId, customerId, newSale = false) {
    if (guildId !== STORE_ONE_GUILD_ID || !isTelegramCustomer(customerId)) deny('AUTOBUY_DISABLED');
    if (newSale && (Number(customerFlag(guildId, customerId)?.is_blacklisted) === 1 || ticketMute(guildId, customerId)?.is_ticket_muted)) deny('CUSTOMER_RESTRICTED');
  }
  function owned(guildId, customerId, orderCode) {
    guard(guildId, customerId);
    const row = ORDER_CODE.test(orderCode ?? '') && rowOf(orderCode), order = row && readOrder(orderCode);
    if (!order || row.customer_id !== customerId || order.customer_id !== customerId || order.guild_id !== guildId) deny('ORDER_NOT_FOUND');
    return { row, order };
  }
  const view = ({ row, order }) => ({ orderCode: order.order_code, productName: row.product_name, quantity: order.quantity, totalAmount: order.total_amount,
    status: order.status, paymentStatus: order.payment_status, deliveryStatus: row.status, createdAt: order.created_at, paidAt: order.paid_at,
    termLabel: row.term_text, warrantyLabel: row.warranty_text, hasDelivery: Boolean(row.encrypted_payload), errorCode: null, dueAt: dueOf(db, order.order_code) });
  function pack(key, quantity) {
    const found = findPack(key);
    if (!found) deny('PRODUCT_UNAVAILABLE');
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 10 || !Number.isSafeInteger(found.unitPriceVnd) || found.unitPriceVnd <= 0
      || found.unitPriceVnd * quantity > MAX_TOTAL) deny('PRODUCT_UNAVAILABLE');
    return found;
  }

  function quote({ guildId, customerId, productKey, quantity = 1 }) {
    guard(guildId, customerId, true);
    const found = pack(productKey, quantity), quoteId = id(), time = stamp();
    db.prepare('DELETE FROM telegram_pack_orders WHERE order_code IS NULL AND expires_at<?').run(stamp(now() - REQUEST_MS));
    db.prepare(`INSERT INTO telegram_pack_orders(quote_id,guild_id,customer_id,pack_key,product_name,quantity,unit_price,term_text,warranty_text,needs_owner,expires_at,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(quoteId, guildId, customerId, productKey, found.name, quantity, found.unitPriceVnd, found.termLabel ?? null, found.warrantyLabel ?? null,
      found.needsOwner ? 1 : 0, stamp(now() + (found.needsOwner ? REQUEST_MS : QUOTE_MS)), time, time);
    return { quoteId, productName: found.name, quantity, totalPriceVnd: found.unitPriceVnd * quantity, termLabel: found.termLabel, warrantyLabel: found.warrantyLabel };
  }
  const readQuote = quoteId => (QUOTE_ID.test(quoteId ?? '') ? db.prepare('SELECT * FROM telegram_pack_orders WHERE quote_id=?').get(quoteId) : undefined);

  /** Pressing twice returns the same order. `byOwner` is only ever set by the owner's own button. */
  async function confirm({ client, guildId, customerId, quoteId, contact, byOwner = false }) {
    guard(guildId, customerId, true);
    const settings = guildConfig(guildId);
    if (!settings?.order_log_channel_id || !client?.user?.id) deny('TICKET_NOT_CONFIGURED');
    // Goods that cannot be stored must be found out before the buyer pays.
    if (!encrypt('ready')?.startsWith('enc:v1:')) deny('ENCRYPTION_UNAVAILABLE');
    const result = db.transaction(() => {
      const row = readQuote(quoteId);
      if (!row || row.customer_id !== customerId || row.guild_id !== guildId) deny('QUOTE_EXPIRED');
      if (row.order_code) return { orderCode: row.order_code, reused: true };
      if (row.needs_owner && !byOwner) deny('OWNER_APPROVAL_REQUIRED');
      if (Date.parse(row.expires_at) <= now()) deny('QUOTE_EXPIRED');
      const found = pack(row.pack_key, row.quantity);
      if (found.unitPriceVnd !== row.unit_price || found.name !== row.product_name || (found.termLabel ?? null) !== row.term_text
        || (found.warrantyLabel ?? null) !== row.warranty_text) deny('QUOTE_CHANGED');
      const channelId = telegramTicketChannel(quoteId);
      const ticket = createTicket({ guildId, customerId, channelId, openedById: customerId, ticketType: 'ORDER', supportSource: 'TELEGRAM_SHOP',
        ticketSubject: contact ? String(contact).slice(0, 100) : null, clientRequestId: `telegram-pack:${quoteId}` });
      const order = createOrder({ guildId, customerId, ticketId: ticket.id, ticketChannelId: channelId, orderLogChannelId: settings.order_log_channel_id,
        productId: found.productId ?? null, productName: found.name, serviceType: found.serviceType ?? null, quantity: row.quantity,
        totalAmount: row.unit_price * row.quantity, durationMonths: found.durationMonths ?? null, durationDays: found.durationDays ?? null, warrantyText: found.warrantyLabel ?? null,
        note: ['Mua trong bot Telegram', found.termLabel, found.warrantyLabel].filter(Boolean).join(' · '), createdById: customerId });
      db.prepare("UPDATE orders SET fulfillment_mode='MANUAL' WHERE order_code=?").run(order.order_code);
      db.prepare('UPDATE telegram_pack_orders SET order_code=?,updated_at=? WHERE quote_id=?').run(order.order_code, stamp(), quoteId);
      return { orderCode: order.order_code, reused: false };
    }).immediate();
    if (!result.reused) attachReferral(readOrder(result.orderCode), { now: now() });
    // Staff see the order on Discord. A failed post never blocks the buyer.
    if (!result.reused) await publishOrder(client, readOrder(result.orderCode)).catch(() => {});
    return result;
  }

  async function pay({ guildId, customerId, orderCode }) {
    guard(guildId, customerId, true);
    const paid = order => ({ orderCode, paid: true, status: order.status, totalAmount: order.total_amount });
    const payable = order => { if (order.status !== 'PENDING_PAYMENT' || order.payment_status !== 'UNPAID') deny('ORDER_NOT_PAYABLE'); };
    const { order } = owned(guildId, customerId, orderCode);
    if (order.payment_status === 'PAID') return paid(order);
    payable(order);
    try { await payosLink(order); }
    catch (error) {
      // An expired QR closes the order. That is not money waiting to be checked.
      if (readOrder(orderCode).status === 'CANCELLED') deny('ORDER_NOT_PAYABLE');
      throw error;
    }
    // Payment, cancellation or a staff edit may have landed while PayOS answered.
    const fresh = owned(guildId, customerId, orderCode).order;
    if (fresh.payment_status === 'PAID') return paid(fresh);
    payable(fresh);
    return paymentMetadata(fresh);
  }
  async function status({ client, guildId, customerId, orderCode }) {
    const { order } = owned(guildId, customerId, orderCode);
    if (order.status === 'PENDING_PAYMENT' && order.payment_link_id) await syncPayos({ client, orderCode }).catch(() => null);
    return view(owned(guildId, customerId, orderCode));
  }
  async function cancel({ client, guildId, customerId, orderCode }) {
    const { order } = owned(guildId, customerId, orderCode), reason = 'Khách hủy đơn chưa thanh toán trong bot Telegram';
    if (order.status === 'CANCELLED') return view(owned(guildId, customerId, orderCode));
    if (order.payment_status !== 'UNPAID' || !canCancelUnpaidOrder(order)) deny('ORDER_NOT_PAYABLE');
    if (order.payment_link_id) {
      try { await verifyCancellation(order, reason); }
      catch {
        // Money may be on its way: find out instead of closing the order.
        await syncPayos({ client, orderCode }).catch(() => null);
        const latest = readOrder(orderCode);
        if (latest.payment_status === 'PAID' || latest.status === 'CANCELLED') return view(owned(guildId, customerId, orderCode));
        deny('PAYMENT_RECONCILIATION_REQUIRED');
      }
    }
    const updated = cancelOrder(orderCode, reason, { actorId: customerId, expectedOrder: order });
    if (!updated) deny('ORDER_NOT_PAYABLE');
    await refreshOrder(client, updated).catch(() => {});
    return view(owned(guildId, customerId, orderCode));
  }

  const deliverable = order => order.payment_status === 'PAID' && ['PROCESSING', 'COMPLETED'].includes(order.status);
  function complete(orderCode) {
    db.prepare("UPDATE telegram_pack_orders SET status='DELIVERED',delivered_at=?,updated_at=? WHERE order_code=?").run(stamp(), stamp(), orderCode);
    if (readOrder(orderCode).status === 'COMPLETED') return;
    saveDelivery(orderCode, 'TELEGRAM_SHOP', null, null, null, null, null, 'Đã giao riêng trong Telegram', null, null);
    markOrderCompleted(orderCode, 'TELEGRAM_SHOP');
  }
  /** With `text` the goods wait encrypted for the bot to send; without it the owner has already delivered. */
  async function handOver({ client, guildId, orderCode, text = null }) {
    if (text !== null && (typeof text !== 'string' || !text.trim() || text.length > 4096)) deny('DELIVERY_UNAVAILABLE');
    db.transaction(() => {
      const row = rowOf(orderCode), order = row && readOrder(orderCode);
      if (!order || guildId !== STORE_ONE_GUILD_ID || order.guild_id !== guildId) deny('ORDER_NOT_FOUND');
      if (row.status !== 'PENDING' || row.encrypted_payload || order.status === 'COMPLETED') deny('ALREADY_HANDED_OVER');
      if (order.payment_status !== 'PAID' || order.status !== 'PROCESSING') deny('ORDER_NOT_DELIVERABLE');
      if (text === null) return complete(orderCode);
      const payload = encrypt(JSON.stringify({ items: [text], createdAt: stamp() }));
      if (!payload?.startsWith('enc:v1:')) deny('ENCRYPTION_UNAVAILABLE');
      return db.prepare("UPDATE telegram_pack_orders SET status='PURCHASED',encrypted_payload=?,updated_at=? WHERE order_code=?").run(payload, stamp(), orderCode);
    }).immediate();
    if (text === null) await refreshOrder(client, readOrder(orderCode)).catch(() => {});
  }
  async function goods({ guildId, customerId, orderCode }) {
    const { row, order } = owned(guildId, customerId, orderCode);
    if (!deliverable(order) || !row.encrypted_payload) deny('DELIVERY_UNAVAILABLE');
    const { items } = JSON.parse(decrypt(row.encrypted_payload));
    return { orderCode, productKey: row.pack_key, productName: row.product_name, termLabel: row.term_text, warrantyLabel: row.warranty_text, accountForm: '', items };
  }
  /** Called once Telegram has returned a message ID for the file. */
  async function delivered({ client, guildId, customerId, orderCode, messageId }) {
    if (!/^[1-9]\d{0,18}$/.test(String(messageId ?? ''))) deny('DELIVERY_UNAVAILABLE');
    const changed = db.transaction(() => {
      const { row, order } = owned(guildId, customerId, orderCode);
      if (row.status === 'DELIVERED') return false;
      if (!deliverable(order) || !row.encrypted_payload) deny('ORDER_NOT_DELIVERABLE');
      complete(orderCode);
      return true;
    }).immediate();
    if (changed) await refreshOrder(client, readOrder(orderCode)).catch(() => {});
  }

  return { quote, readQuote, confirm, pay, status, cancel, handOver, goods, delivered, has: code => Boolean(rowOf(code)),
    order: async ({ guildId, customerId, orderCode }) => view(owned(guildId, customerId, orderCode)) };
}
