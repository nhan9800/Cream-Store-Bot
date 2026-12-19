import { db } from '../database/db.js';
import { STORE_ONE_GUILD_ID } from '../utils/locale.js';
import { deliverClaimedReminder, getDiscordSafetyHealth, reminderDmPaused } from './discordSafetyService.js';

const DAY = 86400_000;
const guildKey = guildId => guildId === 'WEB' ? STORE_ONE_GUILD_ID : String(guildId || '');

export function setReminderDmConsent({ guildId, customerId, enabled }) {
  if (!guildKey(guildId) || !customerId || typeof enabled !== 'boolean') throw new TypeError('Invalid reminder preference');
  db.prepare(`INSERT INTO reminder_dm_consents(guild_id,customer_id,enabled,updated_at) VALUES(?,?,?,?)
    ON CONFLICT(guild_id,customer_id) DO UPDATE SET enabled=excluded.enabled,updated_at=excluded.updated_at`)
    .run(guildKey(guildId), String(customerId), Number(enabled), Date.now());
}

export function hasReminderDmConsent(guildId, customerId) {
  try {
    return db.prepare('SELECT enabled FROM reminder_dm_consents WHERE guild_id=? AND customer_id=?')
      .get(guildKey(guildId), String(customerId || ''))?.enabled === 1;
  } catch { return false; }
}

/** Only automated customer reminders use this opt-in path; no marketing. */
export async function sendConsentedReminder({ guildId, user, payload }) {
  if (!user?.id || !hasReminderDmConsent(guildId, user.id)
    || reminderDmPaused(user.client)
    || (getDiscordSafetyHealth(user.client).complianceHold && guildKey(guildId) !== STORE_ONE_GUILD_ID)) return false;
  const now = Date.now(), guild = guildKey(guildId), customer = String(user.id);
  // Atomic attempt claim prevents parallel jobs and repeated/ambiguous sends.
  const claim = db.prepare(`UPDATE reminder_dm_consents SET last_attempt_at=?
    WHERE guild_id=? AND customer_id=? AND enabled=1
    AND (last_attempt_at IS NULL OR last_attempt_at<=?)
    AND (last_sent_at IS NULL OR last_sent_at<=?)`)
    .run(now, guild, customer, now - DAY, now - DAY);
  if (claim.changes !== 1) return false;
  try {
    // Discord can open the DM asynchronously. Recheck ownership and consent
    // immediately before posting, including after a newer worker claimed it.
    const stillClaimed = db.prepare(`SELECT 1 FROM reminder_dm_consents
      WHERE guild_id=? AND customer_id=? AND enabled=1 AND last_attempt_at=?`);
    await deliverClaimedReminder(user, payload, () => Boolean(stillClaimed.get(guild, customer, now)));
    db.prepare('UPDATE reminder_dm_consents SET last_sent_at=? WHERE guild_id=? AND customer_id=? AND last_attempt_at=?')
      .run(Date.now(), guild, customer, now);
    return true;
  } catch (error) {
    if (error?.requestNotSent === true) {
      db.prepare('UPDATE reminder_dm_consents SET last_attempt_at=NULL WHERE guild_id=? AND customer_id=? AND last_attempt_at=?')
        .run(guild, customer, now);
    }
    return false;
  }
}
