import { STORE_ONE_GUILD_ID } from '../utils/locale.js';

const STEPS = new Set(['view', 'cart']);
const MAX_EVENTS = 200;
const MAX_COUNT = 5_000;
const KEEP_DAYS = 180;
const DAY_MS = 86_400_000;

const vnDay = (ms) => new Date(ms + 7 * 3_600_000).toISOString().slice(0, 10);

/**
 * Anonymous daily counters from the website. There is no visitor, account or IP
 * in this table. The website batches visits, so one call carries many products.
 */
export function recordFunnel(db, events, now = Date.now()) {
  if (!Array.isArray(events) || !events.length || events.length > MAX_EVENTS) return null;
  const valid = events.every((e) => e && STEPS.has(e.step) && Number.isSafeInteger(e.product) && e.product > 0
    && Number.isSafeInteger(e.count) && e.count > 0 && e.count <= MAX_COUNT);
  if (!valid) return null;
  const add = db.prepare(`INSERT INTO web_funnel_daily (day, product_id, step, hits)
    SELECT ?, id, ?, ? FROM product_catalog WHERE id=? AND guild_id='WEB'
    ON CONFLICT (day, product_id, step) DO UPDATE SET hits = hits + excluded.hits`);
  return db.transaction(() => {
    const day = vnDay(now);
    const saved = events.reduce((total, e) => total + add.run(day, e.step, e.count, e.product).changes, 0);
    db.prepare('DELETE FROM web_funnel_daily WHERE day < ?').run(vnDay(now - KEEP_DAYS * DAY_MS));
    return saved;
  }).immediate();
}

/** Visits and carts are approximate counters. Orders and payments come from real website orders. */
export function readFunnel(db, days = 30, now = Date.now()) {
  const from = vnDay(now - (days - 1) * DAY_MS);
  const visits = db.prepare(`SELECT product_id id,
      SUM(CASE WHEN step='view' THEN hits ELSE 0 END) AS views,
      SUM(CASE WHEN step='cart' THEN hits ELSE 0 END) AS carts
    FROM web_funnel_daily WHERE day >= ? GROUP BY product_id`).all(from);
  // checkout_requests is written only by the website checkout, so Discord orders stay out.
  const orders = db.prepare(`SELECT o.product_id id, COUNT(*) AS orders,
      COUNT(CASE WHEN o.payment_status IN ('PAID','REFUNDED') OR o.paid_at IS NOT NULL THEN 1 END) AS paid
    FROM checkout_requests c JOIN orders o ON o.order_code = c.order_code
    WHERE o.guild_id = ? AND date(c.created_at, '+7 hours') >= ? GROUP BY o.product_id`).all(STORE_ONE_GUILD_ID, from);

  const total = { view: 0, cart: 0, orders: 0, paid: 0 };
  const rows = new Map();
  const add = (id, values) => {
    // Multi-product or legacy orders have no single catalog row. They still count in the total.
    const row = id == null ? null : rows.get(id) ?? { view: 0, cart: 0, orders: 0, paid: 0 };
    for (const [key, value] of Object.entries(values)) {
      total[key] += value;
      if (row) row[key] += value;
    }
    if (row) rows.set(id, row);
  };
  for (const r of visits) add(r.id, { view: r.views, cart: r.carts });
  for (const r of orders) add(r.id, { orders: r.orders, paid: r.paid });

  const name = db.prepare('SELECT name FROM product_catalog WHERE id=?').pluck();
  const products = [...rows].map(([id, values]) => ({ id, name: name.get(id) ?? `Sản phẩm #${id}`, ...values }))
    .sort((a, b) => b.view - a.view || b.orders - a.orders || a.id - b.id)
    .slice(0, 15);
  const since = db.prepare('SELECT MIN(day) FROM web_funnel_daily WHERE day >= ?').pluck().get(from) ?? null;
  return { days, since, total, products };
}
