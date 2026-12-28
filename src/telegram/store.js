import { ensureStatusHistoryTable } from '../services/orderStateMachine.js';
import { ensureTelegramPackTable } from '../services/telegramPackOrderService.js';
import { telegramCustomerSql, telegramIdFrom } from '../utils/telegramCustomer.js';

const ORDER_STATES = `o.status AS status,o.payment_status AS paymentStatus,i.status AS deliveryStatus,i.last_error AS errorCode,
  i.encrypted_payload IS NOT NULL AS hasGoods,o.customer_id AS customerId,o.ticket_id AS ticketId`;
// The shop's own packs, and the supplier packs sold here before 2026-12-25.
const HAND_OVER_ROWS = ['supplier_autobuy_intents', 'telegram_pack_orders']
  .map(table => `SELECT order_code,status,last_error,encrypted_payload,product_name,term_text,warranty_text FROM ${table} WHERE ${telegramCustomerSql('customer_id')}`).join(' UNION ALL ');
const TELEGRAM_ORDERS = `FROM orders o JOIN (${HAND_OVER_ROWS}) i ON i.order_code=o.order_code LEFT JOIN telegram_shop_orders t ON t.order_code=o.order_code
  WHERE ${telegramCustomerSql('o.customer_id')}`;
const HAND_OVER = `o.order_code AS code,${ORDER_STATES},i.product_name AS productName,o.quantity AS quantity,o.total_amount AS totalAmount,o.paid_at AS paidAt,
  i.term_text AS termLabel,i.warranty_text AS warrantyLabel,t.owner_message_id AS ownerMessageId`;
const WAITING = "o.status='PROCESSING' AND o.payment_status='PAID' AND i.status='PENDING' AND i.encrypted_payload IS NULL";

// Packs with a real length only: "Trọn gói", "Vĩnh viễn" and API credit never end on a date.
const TIMED = ['ngày', 'tháng', 'năm'].map(unit => `p.term_text GLOB '[0-9]* ${unit}*'`).join(' OR ');
const DAY = 86400;
/** 3 = the early reminder, 1 = the last day. Short packs only get the last one. */
const RENEWAL_STAGE = `CASE WHEN unixepoch(o.expiry_at)-@now<=${DAY} THEN 1
  WHEN unixepoch(o.expiry_at)-@now<=${3 * DAY} AND unixepoch(o.expiry_at)-unixepoch(o.completed_at)>${7 * DAY} THEN 3 END`;

const TALK_LINK_MS = 90 * 24 * 3600_000;

/** Telegram presentation state only. Orders, payments and goods stay in the shared tables. */
export function createTelegramStore(db, { now = Date.now } = {}) {
  const stamp = (ms = now()) => new Date(ms).toISOString();
  db.exec(`CREATE TABLE IF NOT EXISTS telegram_shop_users (
      telegram_id TEXT PRIMARY KEY, first_name TEXT, username TEXT, screen_message_id INTEGER, screen_media TEXT,
      created_at TEXT NOT NULL, last_seen_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS telegram_shop_media (
      name TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, file_id TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS telegram_shop_guides (
      slug TEXT PRIMARY KEY, file_id TEXT NOT NULL, file_unique_id TEXT NOT NULL, duration INTEGER,
      as_document INTEGER NOT NULL, warned INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS telegram_shop_orders (
      order_code TEXT PRIMARY KEY, message_id INTEGER, shown_state TEXT, goods_message_id INTEGER, owner_message_id INTEGER,
      attempts INTEGER NOT NULL DEFAULT 0, retry_at TEXT, last_error TEXT, finished INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS telegram_shop_channel (chat_id TEXT PRIMARY KEY, since TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS telegram_shop_notices (order_code TEXT PRIMARY KEY, message_id INTEGER, created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS telegram_shop_reminders (order_code TEXT PRIMARY KEY, message_id INTEGER NOT NULL, sent_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS telegram_shop_renewals (order_code TEXT PRIMARY KEY, stage INTEGER NOT NULL, expiry_at TEXT, sent_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS telegram_shop_warranties (order_code TEXT PRIMARY KEY, owner_message_id INTEGER, told INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS telegram_shop_talks (telegram_id TEXT PRIMARY KEY, until TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS telegram_shop_talk_links (
      side TEXT NOT NULL, chat_id TEXT NOT NULL, message_id INTEGER NOT NULL, telegram_id TEXT NOT NULL, reply_to INTEGER, created_at TEXT NOT NULL,
      PRIMARY KEY(side,chat_id,message_id));`);
  ensureTelegramPackTable(db);
  ensureStatusHistoryTable(db);
  const track = code => db.prepare('INSERT INTO telegram_shop_orders(order_code,updated_at) VALUES(?,?) ON CONFLICT(order_code) DO NOTHING').run(code, stamp());
  function handOver(code) {
    const row = db.prepare(`SELECT ${HAND_OVER} ${TELEGRAM_ORDERS} AND o.order_code=?`).get(code);
    return row && { ...row, ...db.prepare('SELECT first_name AS firstName,username FROM telegram_shop_users WHERE telegram_id=?').get(telegramIdFrom(row.customerId)),
      earlier: db.prepare(`SELECT o.order_code AS code,o.expiry_at AS expiryAt FROM telegram_pack_orders c JOIN telegram_pack_orders p ON p.customer_id=c.customer_id AND p.pack_key=c.pack_key
        JOIN orders o ON o.order_code=p.order_code JOIN orders n ON n.order_code=c.order_code
        WHERE c.order_code=? AND o.id<n.id AND o.status='COMPLETED' AND (${TIMED}) AND unixepoch(o.expiry_at)>unixepoch(n.created_at)-${7 * DAY}
        ORDER BY unixepoch(o.expiry_at) LIMIT 1`).get(code) };
  }
  return {
    touchUser(user) {
      db.prepare(`INSERT INTO telegram_shop_users(telegram_id,first_name,username,created_at,last_seen_at) VALUES(?,?,?,?,?)
        ON CONFLICT(telegram_id) DO UPDATE SET first_name=excluded.first_name,username=excluded.username,last_seen_at=excluded.last_seen_at`)
        .run(String(user.id), String(user.first_name || '').slice(0, 64), user.username ? String(user.username).slice(0, 64) : null, stamp(), stamp());
    },
    screen: id => db.prepare('SELECT screen_message_id AS messageId,screen_media AS media FROM telegram_shop_users WHERE telegram_id=?').get(String(id)),
    saveScreen: (id, messageId, media) => db.prepare('UPDATE telegram_shop_users SET screen_message_id=?,screen_media=? WHERE telegram_id=?').run(messageId, media, String(id)),
    media: (name, fingerprint) => db.prepare('SELECT file_id FROM telegram_shop_media WHERE name=? AND fingerprint=?').get(name, fingerprint)?.file_id,
    saveMedia: (name, fingerprint, fileId) => db.prepare(`INSERT INTO telegram_shop_media VALUES(?,?,?)
      ON CONFLICT(name) DO UPDATE SET fingerprint=excluded.fingerprint,file_id=excluded.file_id`).run(name, fingerprint, fileId),
    forgetMedia: name => db.prepare('DELETE FROM telegram_shop_media WHERE name=?').run(name),
    guideSlugs: () => new Set(db.prepare('SELECT slug FROM telegram_shop_guides').pluck().all()),
    guide: slug => db.prepare('SELECT file_id AS fileId,as_document AS asDocument FROM telegram_shop_guides WHERE slug=?').get(slug),
    saveGuide: (slug, file, asDocument) => db.prepare(`INSERT INTO telegram_shop_guides(slug,file_id,file_unique_id,duration,as_document)
      VALUES(?,?,?,?,?) ON CONFLICT(slug) DO UPDATE SET file_id=excluded.file_id,file_unique_id=excluded.file_unique_id,
      duration=excluded.duration,as_document=excluded.as_document,warned=0`).run(slug, file.file_id, file.file_unique_id, file.duration ?? null, Number(asDocument)),
    removeGuide: slug => db.prepare('DELETE FROM telegram_shop_guides WHERE slug=?').run(slug).changes,
    markGuideWarned: (slug, fileId) => db.prepare('UPDATE telegram_shop_guides SET warned=1 WHERE slug=? AND file_id=? AND warned=0').run(slug, fileId).changes,
    openUnpaid: customerId => db.prepare("SELECT order_code AS code FROM orders WHERE customer_id=? AND status='PENDING_PAYMENT' ORDER BY id DESC").all(customerId).map(row => row.code),
    user: id => db.prepare('SELECT first_name AS firstName,username FROM telegram_shop_users WHERE telegram_id=?').get(String(id)),
    order: code => db.prepare('SELECT * FROM telegram_shop_orders WHERE order_code=?').get(code),
    saveOrderCard(code, messageId, state) {
      track(code);
      db.prepare('UPDATE telegram_shop_orders SET message_id=?,shown_state=?,updated_at=? WHERE order_code=?').run(messageId, state, stamp(), code);
    },
    /**
     * Paid or closed orders whose card is not final. Unpaid ones are left out so
     * abandoned QR codes cannot crowd out a paid order; the PayOS
     * reconciler already covers a missed payment webhook. Orders the buyer and
     * the owner both know are waiting for a hand-over are left out as well.
     */
    activeOrders(limit = 50) {
      return db.prepare(`SELECT o.order_code AS code,${ORDER_STATES},t.message_id AS messageId,t.shown_state AS shownState,
          t.goods_message_id AS goodsMessageId,t.owner_message_id AS ownerMessageId,COALESCE(t.attempts,0) AS attempts
        ${TELEGRAM_ORDERS} AND o.status<>'PENDING_PAYMENT' AND COALESCE(t.finished,0)=0
          AND NOT (COALESCE(t.shown_state,'')='working' AND t.owner_message_id IS NOT NULL AND ${WAITING})
          AND (t.retry_at IS NULL OR t.retry_at<=?) ORDER BY o.id LIMIT ?`).all(stamp(), limit)
        .map(row => ({ ...row, telegramId: telegramIdFrom(row.customerId) }));
    },
    handOver,
    /** The same order with what decides its warranty. `row` is the full order, for the shared coverage rule. */
    warrantyOrder(code) {
      const order = handOver(code), row = order && db.prepare('SELECT * FROM orders WHERE order_code=?').get(code);
      return order && { ...order, row, warrantyCount: Number(row.warranty_count ?? 0) };
    },
    openWarranties: limit => db.prepare(`SELECT o.order_code AS code,i.product_name AS productName ${TELEGRAM_ORDERS} AND o.status='WARRANTY_OPEN'
      ORDER BY unixepoch(o.status_changed_at),o.id LIMIT ?`).all(limit),
    warrantyCount: () => db.prepare(`SELECT COUNT(*) AS n ${TELEGRAM_ORDERS} AND o.status='WARRANTY_OPEN'`).get().n,
    warrantyCard: code => db.prepare('SELECT owner_message_id AS id FROM telegram_shop_warranties WHERE order_code=?').get(code)?.id ?? null,
    /** The owner's card for an open claim. The buyer hears about its result once. */
    saveWarranty: (code, messageId) => db.prepare(`INSERT INTO telegram_shop_warranties VALUES(?,?,0,?)
      ON CONFLICT(order_code) DO UPDATE SET owner_message_id=excluded.owner_message_id,told=0,updated_at=excluded.updated_at`).run(code, messageId, stamp()),
    closeWarranty: (code, told) => db.prepare('UPDATE telegram_shop_warranties SET told=?,updated_at=? WHERE order_code=?').run(Number(told), stamp(), code),
    /** Decided claims whose buyer has not been told. A refund that is still open may yet go back to warranty. */
    decidedWarranties: () => db.prepare(`SELECT w.order_code AS code,w.owner_message_id AS ownerMessageId,(SELECT h.reason FROM order_status_history h
        WHERE h.order_code=w.order_code AND h.old_status='WARRANTY_OPEN' ORDER BY h.id DESC LIMIT 1) AS reason
      FROM telegram_shop_warranties w JOIN orders o ON o.order_code=w.order_code
      WHERE w.told=0 AND o.status NOT IN ('WARRANTY','WARRANTY_OPEN','REFUND_PENDING') LIMIT 10`).all(),
    /**
     * Delivered packs that end soon and whose buyer has not been told yet. A pack bought
     * again in its last week is left out. A new end date set by staff starts over.
     */
    renewalsDue: (limit = 10) => db.prepare(`SELECT * FROM (SELECT o.order_code AS code,o.customer_id AS customerId,p.pack_key AS packKey,p.product_name AS productName,
          o.quantity AS quantity,o.expiry_at AS expiryAt,${RENEWAL_STAGE} AS stage,r.stage AS sentStage,r.expiry_at AS sentExpiry
        FROM telegram_pack_orders p JOIN orders o ON o.order_code=p.order_code LEFT JOIN telegram_shop_renewals r ON r.order_code=o.order_code
        WHERE o.status='COMPLETED' AND o.payment_status='PAID' AND (${TIMED}) AND unixepoch(o.expiry_at)>@now
          AND unixepoch(o.expiry_at)-unixepoch(o.completed_at)>${2 * DAY}
          AND NOT EXISTS (SELECT 1 FROM telegram_pack_orders q JOIN orders n ON n.order_code=q.order_code
            WHERE q.customer_id=p.customer_id AND q.pack_key=p.pack_key AND n.id>o.id AND n.payment_status='PAID' AND n.status NOT IN ('CANCELLED','REFUNDED')
              AND unixepoch(n.created_at)>unixepoch(o.expiry_at)-${7 * DAY}))
      WHERE stage IS NOT NULL AND (sentStage IS NULL OR (sentStage>0 AND (sentExpiry<>expiryAt OR sentStage>stage)))
      ORDER BY unixepoch(expiryAt) LIMIT @limit`).all({ now: Math.floor(now() / 1000), limit })
      .map(row => ({ ...row, telegramId: telegramIdFrom(row.customerId) })),
    /** Returns an undo for a message Telegram certainly refused for now. */
    saveRenewal(order) {
      const save = (stage, expiryAt) => db.prepare(`INSERT INTO telegram_shop_renewals VALUES(?,?,?,?)
        ON CONFLICT(order_code) DO UPDATE SET stage=excluded.stage,expiry_at=excluded.expiry_at,sent_at=excluded.sent_at WHERE stage>0`).run(order.code, stage, expiryAt, stamp());
      save(order.stage, order.expiryAt);
      return () => (order.sentStage ? save(order.sentStage, order.sentExpiry)
        : db.prepare('DELETE FROM telegram_shop_renewals WHERE order_code=? AND stage>0').run(order.code));
    },
    /** Stage 0: no more reminders for this order. Only its own buyer can ask for that. */
    muteRenewal: (code, customerId) => db.prepare(`INSERT INTO telegram_shop_renewals SELECT order_code,0,NULL,? FROM telegram_pack_orders WHERE order_code=? AND customer_id=?
      ON CONFLICT(order_code) DO UPDATE SET stage=0`).run(stamp(), code, customerId).changes > 0,
    waitingHandOver: limit => db.prepare(`SELECT ${HAND_OVER} ${TELEGRAM_ORDERS} AND ${WAITING} ORDER BY o.paid_at,o.id LIMIT ?`).all(limit),
    waitingCount: () => db.prepare(`SELECT COUNT(*) AS n ${TELEGRAM_ORDERS} AND ${WAITING}`).get().n,
    /** Paid at least `ms` ago and still not handed over, oldest first. */
    overdue: ms => db.prepare(`SELECT ${HAND_OVER},(SELECT sent_at FROM telegram_shop_reminders r WHERE r.order_code=o.order_code) AS remindedAt ${TELEGRAM_ORDERS}
      AND ${WAITING} AND o.paid_at<=? ORDER BY o.paid_at,o.id`).all(stamp(now() - ms)),
    /** Replaces every earlier reminder and returns their message IDs. No codes means nothing is waiting any more. */
    replaceReminders: (codes = [], messageId = null) => db.transaction(() => {
      const old = db.prepare('SELECT DISTINCT message_id AS id FROM telegram_shop_reminders').all().map(row => row.id);
      db.prepare('DELETE FROM telegram_shop_reminders').run();
      for (const code of codes) db.prepare('INSERT INTO telegram_shop_reminders VALUES(?,?,?)').run(code, messageId, stamp());
      return old;
    })(),
    saveOwnerMessage(code, messageId) {
      track(code);
      db.prepare('UPDATE telegram_shop_orders SET owner_message_id=?,updated_at=? WHERE order_code=?').run(messageId, stamp(), code);
    },
    saveGoodsMessage(code, messageId) {
      track(code);
      db.prepare('UPDATE telegram_shop_orders SET goods_message_id=?,attempts=0,retry_at=NULL,last_error=NULL,updated_at=? WHERE order_code=?').run(messageId, stamp(), code);
    },
    retryLater(code, error, minutes) {
      track(code);
      db.prepare('UPDATE telegram_shop_orders SET attempts=attempts+1,last_error=?,retry_at=?,updated_at=? WHERE order_code=?')
        .run(String(error).slice(0, 60), stamp(now() + minutes * 60_000), stamp(), code);
    },
    /** The buyer is back (for example after unblocking the bot): deliver now. */
    retryNow: customerId => db.prepare(`UPDATE telegram_shop_orders SET retry_at=NULL WHERE finished=0
      AND order_code IN (SELECT order_code FROM orders WHERE customer_id=?)`).run(customerId),
    finish(code) {
      track(code);
      db.prepare('UPDATE telegram_shop_orders SET finished=1,retry_at=NULL,updated_at=? WHERE order_code=?').run(stamp(), code);
    },
    /** Orders paid before the channel was connected are never announced. */
    channelSince(chatId) {
      db.prepare('INSERT INTO telegram_shop_channel VALUES(?,?) ON CONFLICT(chat_id) DO NOTHING').run(chatId, stamp());
      return db.prepare('SELECT since FROM telegram_shop_channel WHERE chat_id=?').get(chatId).since;
    },
    /** The next paid order from any storefront. `listed` names come from our catalogue; others were typed by staff. */
    nextNotice: since => db.prepare(`SELECT o.order_code AS code,COALESCE(p.name,o.product_name) AS productName,o.quantity AS quantity,o.paid_at AS paidAt,
        (p.id IS NOT NULL OR o.fulfillment_mode='SUPPLIER') AS listed,
        CASE WHEN ${telegramCustomerSql('o.customer_id')} THEN 'telegram' WHEN k.support_source LIKE 'WEBSITE%' THEN 'web' ELSE 'discord' END AS source
      FROM orders o LEFT JOIN tickets k ON k.id=o.ticket_id LEFT JOIN product_catalog p ON p.id=o.product_id
      WHERE o.payment_status='PAID' AND o.total_amount>0 AND o.status IN ('PROCESSING','COMPLETED') AND o.paid_at>=?
        AND NOT EXISTS (SELECT 1 FROM telegram_shop_notices n WHERE n.order_code=o.order_code) ORDER BY o.paid_at,o.id LIMIT 1`).get(since),
    saveNotice: (code, messageId) => db.prepare(`INSERT INTO telegram_shop_notices VALUES(?,?,?)
      ON CONFLICT(order_code) DO UPDATE SET message_id=excluded.message_id`).run(code, messageId, stamp()),
    forgetNotice: code => db.prepare('DELETE FROM telegram_shop_notices WHERE order_code=?').run(code),
    talking: id => Boolean(db.prepare('SELECT 1 FROM telegram_shop_talks WHERE telegram_id=? AND until>?').get(String(id), stamp())),
    saveTalk: (id, until) => db.prepare('INSERT INTO telegram_shop_talks VALUES(?,?) ON CONFLICT(telegram_id) DO UPDATE SET until=excluded.until').run(String(id), stamp(until)),
    endTalk: id => db.prepare('DELETE FROM telegram_shop_talks WHERE telegram_id=?').run(String(id)),
    /** `side` is who reads the message: a reply to it goes to the other one. No message text is stored. */
    talkLink: (side, chatId, messageId) => db.prepare(`SELECT telegram_id AS telegramId,reply_to AS replyTo FROM telegram_shop_talk_links
      WHERE side=? AND chat_id=? AND message_id=?`).get(side, String(chatId), messageId),
    saveTalkLink(side, chatId, messageId, telegramId, replyTo) {
      db.prepare('DELETE FROM telegram_shop_talk_links WHERE created_at<?').run(stamp(now() - TALK_LINK_MS));
      db.prepare(`INSERT INTO telegram_shop_talk_links VALUES(?,?,?,?,?,?) ON CONFLICT(side,chat_id,message_id)
        DO UPDATE SET telegram_id=excluded.telegram_id,reply_to=excluded.reply_to,created_at=excluded.created_at`)
        .run(side, String(chatId), messageId, String(telegramId), replyTo, stamp());
    },
    health: () => db.prepare(`SELECT COUNT(*) AS tracked,COALESCE(SUM(finished=0),0) AS active,
      COALESCE(SUM(finished=0 AND last_error IS NOT NULL),0) AS retrying FROM telegram_shop_orders`).get(),
  };
}
