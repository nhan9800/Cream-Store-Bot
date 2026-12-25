import { db, nowIso } from '../database/db.js';
import { encrypt, decrypt, isEncrypted } from '../utils/crypto.js';
import { plainOrderName } from '../utils/formatters.js';
import { STORE_ONE_GUILD_ID } from '../utils/locale.js';
import { createTelegramLinks } from './telegramLinkService.js';
import { isTelegramCustomer, telegramIdFrom } from '../utils/telegramCustomer.js';
import { buildVerifiedRefundVietQR } from '../utils/refundVietQR.js';
import { ctvContact, getCtvRecruitmentSnapshot, isCustomerCtv, readContact } from './ctvService.js';
import { resolveRefundBank } from './refundCaseService.js';
import { getOrCreateReferralCode, getReferralByCode, recordReferral, FRIEND_MIN_ORDER } from './referralService.js';

// Collaborator (CTV) commission. An order only remembers who referred it and at
// what rate. What it is worth is read from the order itself every time, so a
// refund, cancellation or price edit is never paid out and needs no extra step.

export const DEFAULT_SETTINGS = Object.freeze({ rate_bp: 500, hold_days: 7, link_days: 30, min_payout: 100_000 });
export const MAX_RATE_BP = 5000;
const DAY_MS = 86_400_000;
const CODE = /^REF_[A-F0-9]{6}$/;
const LOST = new Set(['CANCELLED', 'CANCELED', 'REFUNDED', 'FAILED', 'EXPIRED']);

export class CommissionError extends Error {
  constructor(code, message) { super(message); this.name = 'CommissionError'; this.code = code; }
}
const fail = (code, message) => { throw new CommissionError(code, message); };

/* ── Settings ─────────────────────────────────────────────────────────── */

export function commissionSettings(guildId) {
  return { ...DEFAULT_SETTINGS, ...db.prepare('SELECT rate_bp,hold_days,link_days,min_payout FROM ctv_commission_settings WHERE guild_id=?').get(guildId) };
}

const whole = (value, min, max, label) => {
  if (!Number.isSafeInteger(value) || value < min || value > max) fail('INVALID_SETTING', `${label} phải từ ${min.toLocaleString('vi-VN')} đến ${max.toLocaleString('vi-VN')}.`);
  return value;
};
/** 5 or 7.5 percent, never more than two decimals. */
export function percentToBp(value) {
  const bp = typeof value === 'number' ? Math.round(value * 100) : NaN;
  if (!Number.isFinite(bp) || Math.abs(bp - value * 100) > 1e-6 || bp < 0 || bp > MAX_RATE_BP) fail('INVALID_RATE', `Hoa hồng phải từ 0% đến ${MAX_RATE_BP / 100}%.`);
  return bp;
}

export function saveCommissionSettings(guildId, input, actorId) {
  const next = { rate: percentToBp(input.percent), hold: whole(input.holdDays, 0, 60, 'Số ngày chờ'), link: whole(input.linkDays, 1, 365, 'Số ngày giữ link'),
    min: whole(input.minPayout, 10_000, 10_000_000, 'Mức rút tối thiểu') };
  db.prepare(`INSERT INTO ctv_commission_settings VALUES(?,?,?,?,?,?,?) ON CONFLICT(guild_id) DO UPDATE SET rate_bp=excluded.rate_bp,hold_days=excluded.hold_days,
    link_days=excluded.link_days,min_payout=excluded.min_payout,updated_by=excluded.updated_by,updated_at=excluded.updated_at`)
    .run(guildId, next.rate, next.hold, next.link, next.min, String(actorId), nowIso());
  return commissionSettings(guildId);
}

/** `percent` null puts the pack back on the common rate. Orders already placed keep theirs. */
export function saveProductRate(guildId, productId, percent, actorId) {
  const product = Number.isSafeInteger(productId) && db.prepare("SELECT id FROM product_catalog WHERE id=? AND guild_id='WEB'").get(productId);
  if (!product) fail('PRODUCT_NOT_FOUND', 'Không tìm thấy gói này.');
  if (percent === null) db.prepare('DELETE FROM ctv_commission_rates WHERE guild_id=? AND product_id=?').run(guildId, productId);
  else db.prepare(`INSERT INTO ctv_commission_rates VALUES(?,?,?,?,?) ON CONFLICT(guild_id,product_id) DO UPDATE SET rate_bp=excluded.rate_bp,
    updated_by=excluded.updated_by,updated_at=excluded.updated_at`).run(guildId, productId, percentToBp(percent), String(actorId), nowIso());
}

/* ── Who referred this buyer ──────────────────────────────────────────── */

const normalCode = value => { const code = String(value ?? '').trim().toUpperCase(); return CODE.test(code) ? code : null; };
const linkedDiscord = customerId => (isTelegramCustomer(customerId) ? createTelegramLinks(db).of(telegramIdFrom(customerId))?.discordId ?? null : null);

/** The same person on Telegram and Discord counts as one, once they linked both accounts. */
function checkReferrer(guildId, referrerId, buyerId) {
  const identities = [String(buyerId), linkedDiscord(buyerId)].filter(Boolean);
  if (identities.includes(String(referrerId))) return 'SELF';
  // Collaborators already buy at the collaborator price.
  if (identities.some(id => !isTelegramCustomer(id) && isCustomerCtv(guildId, id))) return 'BUYER_CTV';
  return null;
}

/** The first code a buyer uses holds until it expires, so nobody can take over a buyer. */
export function bindReferral({ guildId, customerId, code, source, now = Date.now() }) {
  const row = guildId === STORE_ONE_GUILD_ID && normalCode(code) && getReferralByCode(guildId, normalCode(code));
  if (!row) return { ok: false, reason: 'UNKNOWN_CODE' };
  const refused = checkReferrer(guildId, row.customer_id, customerId);
  if (refused) return { ok: false, reason: refused };
  return db.transaction(() => {
    const current = db.prepare('SELECT * FROM referral_bindings WHERE guild_id=? AND customer_id=?').get(guildId, customerId);
    if (current && Date.parse(current.expires_at) > now) {
      return current.referrer_id === row.customer_id ? { ok: true, already: true, expiresAt: current.expires_at } : { ok: false, reason: 'ALREADY_BOUND', expiresAt: current.expires_at };
    }
    const expiresAt = new Date(now + commissionSettings(guildId).link_days * DAY_MS).toISOString();
    db.prepare('INSERT OR REPLACE INTO referral_bindings VALUES(?,?,?,?,?,?)').run(guildId, String(customerId), row.customer_id, source, new Date(now).toISOString(), expiresAt);
    return { ok: true, already: false, expiresAt };
  }).immediate();
}

/** Why staff's code was not recorded, ready to show. */
export const REFERRAL_REFUSED = Object.freeze({ UNKNOWN_CODE: 'mã CTV không đúng', SELF: 'khách không dùng được mã của chính mình', BUYER_CTV: 'khách đã là CTV nên không tính hoa hồng',
  RATE_OFF: 'gói này không có hoa hồng', NOT_FIRST_ORDER: 'mã này chỉ thưởng cho đơn đầu tiên từ 100.000đ', ALREADY_SET: 'đơn này đã có người giới thiệu',
  NOT_ELIGIBLE: 'đơn 0đ không tính hoa hồng' });

/**
 * Called once, right after an order is created, or when staff add a forgotten code.
 * `code` is what staff typed for this order; otherwise the buyer's own link is used.
 * `productId` finds the pack rate for orders that do not store their pack, such as
 * renewals. Never throws: an order must not fail because of a referral.
 */
export function attachReferral(order, { code = null, source = 'LINK', productId = order?.product_id, now = Date.now() } = {}) {
  try {
    if (!order || order.guild_id !== STORE_ONE_GUILD_ID || !(Number(order.total_amount) > 0)) return { ok: false, reason: 'NOT_ELIGIBLE' };
    const guildId = order.guild_id, buyerId = String(order.customer_id);
    let referrerId;
    if (code) {
      referrerId = normalCode(code) && getReferralByCode(guildId, normalCode(code))?.customer_id;
      if (!referrerId) return { ok: false, reason: 'UNKNOWN_CODE' };
    } else {
      const bound = db.prepare('SELECT * FROM referral_bindings WHERE guild_id=? AND customer_id=?').get(guildId, buyerId);
      if (!bound || Date.parse(bound.expires_at) <= now) return { ok: false, reason: 'NO_CODE' };
      referrerId = bound.referrer_id; source = bound.source;
    }
    const refused = checkReferrer(guildId, referrerId, buyerId);
    if (refused) return { ok: false, reason: refused };
    const kind = isCustomerCtv(guildId, referrerId) ? 'CTV' : 'FRIEND';
    let rate = 0;
    if (kind === 'CTV') {
      rate = db.prepare('SELECT rate_bp FROM ctv_commission_rates WHERE guild_id=? AND product_id=?').get(guildId, productId ?? -1)?.rate_bp ?? commissionSettings(guildId).rate_bp;
      if (rate <= 0) return { ok: false, reason: 'RATE_OFF' };
    } else if (Number(order.total_amount) < FRIEND_MIN_ORDER
      || db.prepare("SELECT 1 FROM orders WHERE guild_id=? AND customer_id=? AND order_code<>? AND payment_status IN ('PAID','REFUNDED') LIMIT 1").get(guildId, buyerId, order.order_code)) {
      return { ok: false, reason: 'NOT_FIRST_ORDER' };
    }
    const saved = db.prepare('INSERT OR IGNORE INTO order_referrals(order_code,guild_id,referrer_id,buyer_id,kind,rate_bp,source,created_at) VALUES(?,?,?,?,?,?,?,?)')
      .run(order.order_code, guildId, referrerId, buyerId, kind, rate, source, new Date(now).toISOString());
    return { ok: saved.changes === 1, reason: saved.changes ? null : 'ALREADY_SET', kind, referrerId, rateBp: rate };
  } catch (error) {
    console.error('[CTV] Không ghi được người giới thiệu:', error.code || error.name);
    return { ok: false, reason: 'ERROR' };
  }
}

/* ── What it is worth ─────────────────────────────────────────────────── */

const ROWS = `SELECT r.order_code,r.referrer_id,r.kind,r.rate_bp,r.source,r.created_at,r.settled_at,o.product_name,o.total_amount,o.status,o.payment_status,o.completed_at
  FROM order_referrals r JOIN orders o ON o.order_code=r.order_code AND o.guild_id=r.guild_id AND o.customer_id=r.buyer_id`;

/** LOST: worth nothing. WAITING: not delivered or not paid. HOLDING: inside the waiting days. READY: can be withdrawn. */
export function commissionOf(row, holdDays, now = Date.now()) {
  const amount = Math.floor(Number(row.total_amount) * row.rate_bp / 10_000);
  if (LOST.has(row.status) || ['REFUNDED', 'CANCELLED'].includes(row.payment_status)) return { state: 'LOST', amount: 0, readyAt: null };
  const done = Date.parse(row.completed_at);
  if (row.payment_status !== 'PAID' || !Number.isFinite(done) || row.status === 'REFUND_PENDING') return { state: 'WAITING', amount, readyAt: null };
  const readyAt = done + holdDays * DAY_MS;
  return { state: readyAt > now ? 'HOLDING' : 'READY', amount, readyAt: new Date(readyAt).toISOString() };
}

/** Staff type some names by hand, so one that may identify the buyer is hidden. */
function productLabel(name) {
  const text = plainOrderName(name);
  return !text || /@|https?:|www\.|\d(?:[\s.-]?\d){7,}/i.test(text) ? 'Dịch vụ tại Cenar Store' : text.slice(0, 120);
}
const publicOrder = (row, value) => ({ orderCode: row.order_code, productName: productLabel(row.product_name), orderAmount: row.total_amount, percent: row.rate_bp / 100, source: row.source,
  createdAt: row.created_at, ...value });

export function commissionSummary(guildId, ctvId, { now = Date.now(), limit = 50 } = {}) {
  const settings = commissionSettings(guildId);
  const orders = db.prepare(`${ROWS} WHERE r.guild_id=? AND r.referrer_id=? AND r.kind='CTV' ORDER BY r.created_at DESC,r.order_code DESC`).all(guildId, String(ctvId))
    .map(row => publicOrder(row, commissionOf(row, settings.hold_days, now)));
  const sum = (...states) => orders.reduce((total, row) => total + (states.includes(row.state) ? row.amount : 0), 0);
  const money = db.prepare(`SELECT COALESCE(SUM(CASE WHEN status='PAID' THEN amount END),0) AS paid, COALESCE(SUM(CASE WHEN status='PENDING' THEN amount END),0) AS requested
    FROM ctv_payouts WHERE guild_id=? AND ctv_id=?`).get(guildId, String(ctvId));
  const ready = sum('READY');
  return { orderCount: orders.filter(row => row.state !== 'LOST').length, waiting: sum('WAITING', 'HOLDING'), ready, paid: money.paid, requested: money.requested,
    // Below zero when an order was refunded after its commission was paid. Later orders make up for it.
    available: ready - money.paid - money.requested, orders: orders.slice(0, limit) };
}

const payoutView = row => ({ id: row.id, amount: row.amount, status: row.status, bankName: row.bank_name, accountTail: row.account_tail, reason: row.reason,
  requestedAt: row.requested_at, decidedAt: row.decided_at });

/** The collaborator's own page, only for someone who holds the CTV role (see `hasLiveCtvRole`). Buyers are never named. */
export function ctvPage(guildId, ctvId, { hasRole, now = Date.now() }) {
  if (hasRole !== true) return { isCtv: false };
  const payouts = db.prepare('SELECT * FROM ctv_payouts WHERE guild_id=? AND ctv_id=? ORDER BY id DESC LIMIT 30').all(guildId, String(ctvId)).map(payoutView);
  const settings = commissionSettings(guildId);
  return { isCtv: true, code: getOrCreateReferralCode(guildId, String(ctvId)).code, percent: settings.rate_bp / 100, holdDays: settings.hold_days, linkDays: settings.link_days,
    minPayout: settings.min_payout, ...commissionSummary(guildId, ctvId, { now }), payouts };
}

/* ── Withdrawals ──────────────────────────────────────────────────────── */

export function requestPayout(guildId, ctvId, { amount, bank: bankInput, account, name }, { now = Date.now() } = {}) {
  const bank = resolveRefundBank(String(bankInput ?? ''));
  if (!bank) fail('INVALID_BANK', 'Chưa nhận ra ngân hàng. Nhập tên viết tắt như VCB, MB, ACB hoặc BIDV.');
  const cleanAccount = String(account ?? '').replace(/[\s.-]/g, '');
  if (!/^[A-Za-z0-9]{6,19}$/.test(cleanAccount)) fail('INVALID_ACCOUNT', 'Số tài khoản phải có 6 đến 19 chữ số.');
  const holder = String(name ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd').toUpperCase().replace(/\s+/g, ' ').trim();
  if (!/^[A-Z][A-Z .'-]{1,59}$/.test(holder)) fail('INVALID_NAME', 'Tên chủ tài khoản chưa đúng.');
  const sealed = encrypt(JSON.stringify({ bankBin: bank.bin, bankName: bank.shortName, account: cleanAccount, name: holder }));
  if (!isEncrypted(sealed)) fail('ENCRYPTION_UNAVAILABLE', 'Chưa thể lưu thông tin an toàn. Vui lòng thử lại sau.');
  return db.transaction(() => {
    const { min_payout: min } = commissionSettings(guildId);
    if (db.prepare("SELECT 1 FROM ctv_payouts WHERE guild_id=? AND ctv_id=? AND status='PENDING'").get(guildId, String(ctvId))) fail('PAYOUT_PENDING', 'Bạn đang có một yêu cầu rút chờ shop duyệt.');
    if (!Number.isSafeInteger(amount) || amount < min) fail('BELOW_MINIMUM', `Mỗi lần rút tối thiểu ${min.toLocaleString('vi-VN')}đ.`);
    if (amount > commissionSummary(guildId, ctvId, { now }).available) fail('NOT_ENOUGH', 'Số tiền vượt quá phần đang rút được.');
    const { lastInsertRowid } = db.prepare('INSERT INTO ctv_payouts(guild_id,ctv_id,amount,bank_name,account_tail,bank_encrypted,requested_at) VALUES(?,?,?,?,?,?,?)')
      .run(guildId, String(ctvId), amount, bank.shortName, cleanAccount.slice(-4), sealed, new Date(now).toISOString());
    return payoutView(db.prepare('SELECT * FROM ctv_payouts WHERE id=?').get(lastInsertRowid));
  }).immediate();
}

/** Bank details and a transfer QR, for the admin who sends the money. */
export function payoutTransfer(guildId, id) {
  const row = db.prepare("SELECT * FROM ctv_payouts WHERE id=? AND guild_id=? AND status='PENDING'").get(id, guildId);
  if (!row || !isEncrypted(row.bank_encrypted)) fail('PAYOUT_CLOSED', 'Yêu cầu này đã được xử lý.');
  const bank = JSON.parse(decrypt(row.bank_encrypted)), content = `HOA HONG CTV ${row.id}`;
  return { id: row.id, amount: row.amount, bankName: bank.bankName, account: bank.account, name: bank.name, content,
    qr: buildVerifiedRefundVietQR({ bankBin: bank.bankBin, account: bank.account, amount: row.amount, purpose: content }) };
}

/** The admin has already sent the money, or refuses. The bank details are erased either way. */
export function decidePayout(guildId, id, { paid, amount, reason = null }, actorId, { now = Date.now() } = {}) {
  return db.transaction(() => {
    const row = db.prepare('SELECT * FROM ctv_payouts WHERE id=? AND guild_id=?').get(id, guildId);
    if (!row || row.status !== 'PENDING') fail('PAYOUT_CLOSED', 'Yêu cầu này đã được xử lý.');
    if (paid && amount !== row.amount) fail('PAYOUT_CHANGED', 'Số tiền không khớp yêu cầu. Tải lại trang rồi kiểm tra.');
    const text = String(reason ?? '').trim().slice(0, 200) || null;
    if (!paid && !text) fail('REASON_REQUIRED', 'Hãy ghi lý do từ chối để CTV biết.');
    db.prepare('UPDATE ctv_payouts SET status=?,reason=?,bank_encrypted=NULL,decided_at=?,decided_by=? WHERE id=?')
      .run(paid ? 'PAID' : 'REJECTED', paid ? null : text, new Date(now).toISOString(), String(actorId), row.id);
    return payoutView(db.prepare('SELECT * FROM ctv_payouts WHERE id=?').get(row.id));
  }).immediate();
}

/** Staff type many names by hand, so the admin can correct the rate of one order. */
export function saveOrderRate(guildId, orderCode, percent, actorId) {
  const bp = percentToBp(percent);
  const { changes } = db.prepare("UPDATE order_referrals SET rate_bp=?,edited_by=?,edited_at=? WHERE order_code=? AND guild_id=? AND kind='CTV'").run(bp, String(actorId), nowIso(), String(orderCode), guildId);
  if (!changes) fail('ORDER_NOT_FOUND', 'Đơn này không có hoa hồng CTV.');
}

export function commissionAdmin(guildId, { now = Date.now() } = {}) {
  const settings = commissionSettings(guildId);
  const ids = db.prepare(`SELECT customer_id AS id FROM customer_profiles WHERE guild_id=? AND is_ctv=1 UNION SELECT referrer_id FROM order_referrals WHERE guild_id=? AND kind='CTV'
    UNION SELECT ctv_id FROM ctv_payouts WHERE guild_id=?`).all(guildId, guildId, guildId).map(row => row.id);
  const nameOf = db.prepare('SELECT COALESCE(discord_username,display_name) AS name FROM web_users WHERE discord_id=?');
  const members = global.discordClient?.guilds?.cache?.get(String(guildId))?.members?.cache;
  const name = id => members?.get(String(id))?.user?.username ?? nameOf.get(id)?.name ?? `CTV …${String(id).slice(-4)}`;
  const people = ids.map(id => { const { orders, ...totals } = commissionSummary(guildId, id, { now, limit: 0 }); return { id, name: name(id), contact: ctvContact(guildId, id), ...totals }; })
    .sort((a, b) => b.available - a.available || b.orderCount - a.orderCount);
  const orders = db.prepare(`${ROWS} WHERE r.guild_id=? AND r.kind='CTV' ORDER BY r.created_at DESC,r.order_code DESC LIMIT 100`).all(guildId)
    .map(row => ({ ...publicOrder(row, commissionOf(row, settings.hold_days, now)), ctvId: row.referrer_id, ctvName: name(row.referrer_id) }));
  const payouts = db.prepare("SELECT * FROM ctv_payouts WHERE guild_id=? ORDER BY status='PENDING' DESC,id DESC LIMIT 100").all(guildId)
    .map(row => ({ ...payoutView(row), ctvId: row.ctv_id, ctvName: name(row.ctv_id),
      // The request itself is already taken off `available`, so below zero means an order was refunded since.
      covered: row.status !== 'PENDING' || commissionSummary(guildId, row.ctv_id, { now, limit: 0 }).available >= 0 }));
  const products = db.prepare(`SELECT p.id,p.name,p.price,p.ctv_price AS ctvPrice,r.rate_bp AS bp FROM product_catalog p LEFT JOIN ctv_commission_rates r ON r.product_id=p.id AND r.guild_id=?
    WHERE p.guild_id='WEB' AND p.is_active=1 ORDER BY p.service_type,p.price`).all(guildId).map(({ bp, ...row }) => ({ ...row, percent: bp === null ? null : bp / 100 }));
  const applications = db.prepare("SELECT * FROM ctv_applications WHERE guild_id=? AND status='PENDING' ORDER BY id DESC LIMIT 50").all(guildId)
    .map(row => ({ id: row.id, applicantId: row.applicant_id, name: name(row.applicant_id), contact: readContact(row), source: row.source, reason: row.reason, createdAt: row.created_at }));
  return { applications, recruitment: getCtvRecruitmentSnapshot(guildId), settings: { percent: settings.rate_bp / 100, holdDays: settings.hold_days, linkDays: settings.link_days, minPayout: settings.min_payout }, people, orders, payouts, products };
}

/* ── /referral: a friend's first order ────────────────────────────────── */

/** Credits the reward `/referral` promises, once the friend's first order is past the waiting days. */
export function settleFriendRewards({ guildId = STORE_ONE_GUILD_ID, now = Date.now() } = {}) {
  const holdDays = commissionSettings(guildId).hold_days;
  let credited = 0;
  for (const row of db.prepare(`${ROWS} WHERE r.guild_id=? AND r.kind='FRIEND' AND r.settled_at IS NULL AND o.payment_status='PAID' AND o.completed_at IS NOT NULL`).all(guildId)) {
    if (commissionOf(row, holdDays, now).state !== 'READY' || Number(row.total_amount) < FRIEND_MIN_ORDER) continue;
    db.transaction(() => {
      if (db.prepare('UPDATE order_referrals SET settled_at=? WHERE order_code=? AND settled_at IS NULL').run(new Date(now).toISOString(), row.order_code).changes !== 1) return;
      const buyer = db.prepare('SELECT buyer_id FROM order_referrals WHERE order_code=?').get(row.order_code).buyer_id;
      if (recordReferral(guildId, row.referrer_id, buyer, row.order_code)) credited += 1;
    }).immediate();
  }
  return credited;
}
