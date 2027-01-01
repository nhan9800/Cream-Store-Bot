// The day the shop promises to deliver an order. Nothing is promised until the owner sets the hours of a pack group.
import { STORE_ONE_GUILD_ID as STORE } from '../utils/locale.js';
import { classifyProduct } from '../utils/serviceDetection.js';

const HOUR = 3600000, DAY = 24 * HOUR, VN = 7 * HOUR;
export const MAX_DUE_HOURS = 720;
export const DUE_GROUPS = Object.freeze({ nitro: 'Nitro', decor: 'Decor', boost: 'Server Boost', netflix: 'Netflix', spotify: 'Spotify',
  youtube: 'YouTube', ai: 'AI, CapCut, Adobe', exitlag: 'ExitLag', other: 'Gói khác' });
const BY_FAMILY = { NITRO: 'nitro', NETFLIX: 'netflix', SPOTIFY: 'spotify', YOUTUBE: 'youtube' };
const BY_TYPE = { decor: 'decor', discord: 'boost', ai: 'ai', exitlag: 'exitlag' };

/** Null for custom work such as a server setup, whose date is agreed with the buyer. */
export function dueGroup(product) {
  const { serviceFamily, serviceType } = classifyProduct(product);
  return serviceType === 'service' ? null : BY_FAMILY[serviceFamily] ?? BY_TYPE[serviceType] ?? 'other';
}

const KEY = 'order-due-hours';
/** { nitro: { hours, since } } - `since` keeps a new promise away from orders paid before it. */
export function readDueHours(db) {
  try { return JSON.parse(db.prepare('SELECT value FROM system_settings WHERE key=?').get(KEY)?.value ?? '{}') ?? {}; } catch { return {}; }
}

export function saveDueHours(db, changes, now = Date.now()) {
  return db.transaction(() => {
    const saved = readDueHours(db);
    for (const [group, hours] of Object.entries(changes)) {
      if (!Object.hasOwn(DUE_GROUPS, group) || !Number.isSafeInteger(hours) || hours < 0 || hours > MAX_DUE_HOURS) throw new Error('INVALID_DUE_HOURS');
      if (hours) saved[group] = { hours, since: now }; else delete saved[group];
    }
    db.prepare(`INSERT INTO system_settings(key,value,updated_at) VALUES(?,?,?)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at`).run(KEY, JSON.stringify(saved), new Date(now).toISOString());
    return saved;
  }).immediate();
}

/** Whole hours, and never at night: a promise that ends between 22:00 and 9:00 in Vietnam ends at 9:00. */
export function promisedTime(from, hours) {
  const local = Math.ceil((from + hours * HOUR + VN) / HOUR) * HOUR, hour = new Date(local).getUTCHours(), midnight = local - local % DAY;
  if (hour >= 9 && hour < 22) return local - VN;
  return midnight + (hour >= 22 ? DAY : 0) + 9 * HOUR - VN;
}

const PAID_AT = 'COALESCE(unixepoch(o.paid_at),unixepoch(o.created_at))*1000';
// AutoBuy delivers by itself, so it needs no promise.
const OPEN = `o.guild_id IN ('${STORE}','WEB') AND o.status='PROCESSING' AND o.payment_status='PAID'
  AND o.delivered_at IS NULL AND COALESCE(o.fulfillment_mode,'')<>'SUPPLIER'`;

/** Saves the promise for paid orders that have none yet. One order, or every open one. */
export function promiseOrders(db, { code = null, now = Date.now() } = {}) {
  const hours = readDueHours(db);
  if (!Object.keys(hours).length) return 0;
  const rows = db.prepare(`SELECT o.order_code code,o.product_name product,${PAID_AT} paidAt FROM orders o
    LEFT JOIN order_due_dates d ON d.order_code=o.order_code WHERE ${OPEN} AND d.order_code IS NULL ${code ? 'AND o.order_code=?' : ''}`).all(...(code ? [code] : []));
  const save = db.prepare('INSERT OR IGNORE INTO order_due_dates(order_code,due_at,starts_at,updated_at) VALUES(?,?,?,?)');
  return rows.reduce((count, row) => {
    const rule = hours[dueGroup(row.product)];
    return rule && row.paidAt >= rule.since ? count + save.run(row.code, promisedTime(row.paidAt, rule.hours), row.paidAt, now).changes : count;
  }, 0);
}

export const dueOf = (db, code) => db.prepare(`SELECT d.due_at dueAt FROM order_due_dates d JOIN orders o ON o.order_code=d.order_code
  WHERE d.order_code=? AND ${OPEN}`).get(code)?.dueAt ?? null;

/** Right after a payment. A problem here must never hold back the receipt; the next round tries again. */
export function promiseFor(db, code) {
  try { promiseOrders(db, { code }); return dueOf(db, code); }
  catch { console.warn('[ORDER-DUE] PROMISE_DEFERRED', code); return null; }
}

/** Every open order with a promise, the most urgent first. */
export const dueOrders = db => db.prepare(`SELECT o.order_code code,o.customer_id customerId,o.product_name product,o.quantity,d.due_at dueAt,
    d.starts_at startsAt,d.warned_at warnedAt,(SELECT t.channel_id FROM tickets t WHERE t.guild_id=o.guild_id AND t.customer_id=o.customer_id
      AND t.status='OPEN' AND (t.related_order_code=o.order_code OR t.channel_id=o.ticket_channel_id) ORDER BY t.id DESC LIMIT 1) channelId
  FROM order_due_dates d JOIN orders o ON o.order_code=d.order_code WHERE ${OPEN} ORDER BY d.due_at,o.id`).all();

/** Counts for the morning card. */
export function dueTotals(db, now = Date.now()) {
  const rows = dueOrders(db), tonight = Math.floor((now + VN) / DAY) * DAY + DAY - VN;
  return { late: rows.filter(row => row.dueAt <= now).length, today: rows.filter(row => row.dueAt > now && row.dueAt < tonight).length };
}

/** A manager gives one order a new date. Returns the order, or null when it is not open any more. */
export function moveDue(db, { code, dueAt, actorId, reason = null, now = Date.now() }) {
  return db.transaction(() => {
    const row = db.prepare(`SELECT o.order_code code,o.guild_id guildId,o.customer_id customerId,o.product_name product,o.quantity FROM orders o
      WHERE ${OPEN} AND o.order_code=?`).get(code);
    if (!row) return null;
    db.prepare(`INSERT INTO order_due_dates(order_code,due_at,starts_at,updated_at,updated_by,reason,moves) VALUES(?,?,?,?,?,?,1)
      ON CONFLICT(order_code) DO UPDATE SET due_at=excluded.due_at,starts_at=excluded.starts_at,updated_at=excluded.updated_at,
      updated_by=excluded.updated_by,reason=excluded.reason,moves=moves+1,warned_at=NULL`).run(code, dueAt, now, now, actorId, reason);
    return { ...row, dueAt, reason };
  }).immediate();
}

/** Warn a day ahead, or for a short promise when two thirds of it have passed. */
const warnFrom = row => row.dueAt - Math.min(DAY, Math.max(2 * HOUR, (row.dueAt - row.startsAt) / 3));

/** Orders that are close to their date and were not reported yet. Claimed here, so a restart cannot report them twice. */
export function takeWarnings(db, now = Date.now()) {
  return db.transaction(() => {
    const claim = db.prepare('UPDATE order_due_dates SET warned_at=? WHERE order_code=? AND warned_at IS NULL');
    return dueOrders(db).filter(row => !row.warnedAt && now >= warnFrom(row) && claim.run(now, row.code).changes);
  }).immediate();
}
export const releaseWarnings = (db, rows) => rows.forEach(row => db.prepare('UPDATE order_due_dates SET warned_at=NULL WHERE order_code=?').run(row.code));

const STEPS = [24, 48, 72, 96, 120, 168, 240, 336, 504, 720];
/**
 * How long buyers really waited in the last 90 days, per group. Orders still open after a day count with the time
 * they have waited so far, so the slow ones are not left out. `suggested` covers 8 in 10 orders.
 */
export function deliverySpeed(db, now = Date.now()) {
  const rows = db.prepare(`SELECT o.product_name product,${PAID_AT} paidAt,unixepoch(COALESCE(o.delivered_at,o.completed_at))*1000 doneAt,o.status
    FROM orders o WHERE o.guild_id IN ('${STORE}','WEB') AND o.payment_status='PAID' AND COALESCE(o.fulfillment_mode,'')<>'SUPPLIER'
      AND o.status IN ('PROCESSING','COMPLETED','WARRANTY','WARRANTY_OPEN') AND unixepoch(o.created_at)*1000>=?`).all(now - 90 * DAY);
  const waits = Object.fromEntries(Object.keys(DUE_GROUPS).map(group => [group, []]));
  for (const { product, paidAt, doneAt, status } of rows) {
    const group = dueGroup(product), wait = ((doneAt ?? now) - paidAt) / HOUR;
    if (group && wait >= 0 && (doneAt || (status === 'PROCESSING' && wait > 24))) waits[group].push(wait);
  }
  return Object.fromEntries(Object.entries(waits).map(([group, list]) => {
    const at = part => list[Math.min(list.length - 1, Math.floor(list.length * part))];
    list.sort((a, b) => a - b);
    return [group, list.length ? { count: list.length, half: at(0.5), most: at(0.8),
      suggested: list.length < 5 ? null : STEPS.find(step => step >= at(0.8)) ?? null } : { count: 0, half: null, most: null, suggested: null }];
  }));
}
