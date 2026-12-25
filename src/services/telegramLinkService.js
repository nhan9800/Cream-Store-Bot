import { createHash, randomBytes } from 'node:crypto';
import { plainOrderName } from '../utils/formatters.js';

const TOKEN_MS = 10 * 60_000;
const TOKEN = /^[A-Za-z0-9_-]{32}$/;
const hash = token => createHash('sha256').update(token).digest('hex');

/**
 * Lets a buyer see their Discord and website orders in Telegram. The link starts
 * in Discord, where the account is proven, and ends in Telegram with a one-time
 * code. It opens order names, totals and states only: never goods or passwords.
 */
export function createTelegramLinks(db, { now = Date.now } = {}) {
  const stamp = (ms = now()) => new Date(ms).toISOString();
  db.exec(`CREATE TABLE IF NOT EXISTS telegram_link_codes (code_hash TEXT PRIMARY KEY, discord_id TEXT NOT NULL UNIQUE, discord_name TEXT, expires_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS telegram_links (telegram_id TEXT PRIMARY KEY, discord_id TEXT NOT NULL UNIQUE, discord_name TEXT, created_at TEXT NOT NULL);`);
  return {
    /** A new code replaces the previous one of the same account. Only its hash is stored. */
    issue(discordId, discordName) {
      const token = randomBytes(24).toString('base64url');
      db.prepare('INSERT OR REPLACE INTO telegram_link_codes VALUES(?,?,?,?)').run(hash(token), String(discordId), String(discordName ?? '').slice(0, 64) || null, stamp(now() + TOKEN_MS));
      return token;
    },
    /** One Telegram account per Discord account; the newest link wins on both sides. */
    redeem: (token, telegramId) => db.transaction(() => {
      const row = TOKEN.test(token ?? '') && db.prepare('DELETE FROM telegram_link_codes WHERE code_hash=? RETURNING *').get(hash(token));
      if (!row || Date.parse(row.expires_at) <= now()) return null;
      db.prepare('INSERT OR REPLACE INTO telegram_links VALUES(?,?,?,?)').run(String(telegramId), row.discord_id, row.discord_name, stamp());
      return { discordId: row.discord_id, discordName: row.discord_name };
    }).immediate(),
    of: telegramId => db.prepare('SELECT discord_id AS discordId,discord_name AS discordName FROM telegram_links WHERE telegram_id=?').get(String(telegramId)) ?? null,
    isLinked: discordId => Boolean(db.prepare('SELECT 1 FROM telegram_links WHERE discord_id=?').get(String(discordId))),
    remove: telegramId => db.prepare('DELETE FROM telegram_links WHERE telegram_id=?').run(String(telegramId)).changes > 0,
    removeDiscord: discordId => db.transaction(() => {
      db.prepare('DELETE FROM telegram_link_codes WHERE discord_id=?').run(String(discordId));
      return db.prepare('DELETE FROM telegram_links WHERE discord_id=?').run(String(discordId)).changes > 0;
    }).immediate(),
    orders: (discordId, guildId, limit, offset) => db.prepare(`SELECT order_code AS orderCode,product_name AS productName,quantity,total_amount AS totalAmount,status,
        payment_status AS paymentStatus,created_at AS createdAt FROM orders WHERE customer_id=? AND guild_id=? ORDER BY id DESC LIMIT ? OFFSET ?`)
      .all(String(discordId), guildId, limit, offset).map(row => ({ ...row, productName: plainOrderName(row.productName) || 'Dịch vụ tại Cenar Store' })),
  };
}
