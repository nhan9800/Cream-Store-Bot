import { db, nowIso } from '../database/db.js';
import { decrypt, encrypt, isEncrypted } from '../utils/crypto.js';

function recruitmentSnapshot(settings) {
  const active = Boolean(settings?.recruitment_campaign_started_at);
  const capacity = Math.max(0, Number(settings?.recruitment_capacity || 0));
  const filled = Math.min(capacity, Math.max(0, Number(settings?.recruitment_filled || 0)));
  const remaining = active ? Math.max(0, capacity - filled) : null;
  return {
    active,
    capacity,
    filled,
    remaining,
    isFull: active && remaining === 0,
    // Closed by the shop: a round with no places. Applications already sent can still be approved.
    isClosed: active && capacity === 0,
    startedAt: settings?.recruitment_campaign_started_at || null,
  };
}

export function getCtvSettings(guildId) {
  let row = db.prepare('SELECT * FROM ctv_settings WHERE guild_id = ?').get(guildId);
  if (!row) {
    db.prepare('INSERT OR IGNORE INTO ctv_settings (guild_id) VALUES (?)').run(guildId);
    row = db.prepare('SELECT * FROM ctv_settings WHERE guild_id = ?').get(guildId);
  }
  return row;
}

export function upsertCtvSettings({
  guild_id,
  recruit_channel_id,
  approve_channel_id,
  ctv_role_id,
  category_id,
  chat_channel_id,
  order_log_channel_id,
  price_channel_id,
  price_message_id,
  price_message_ids,
}) {
  db.prepare(`
    INSERT INTO ctv_settings (
      guild_id, recruit_channel_id, approve_channel_id, ctv_role_id,
      category_id, chat_channel_id, order_log_channel_id, price_channel_id,
      price_message_id, price_message_ids, updated_at
    )
    VALUES (
      @guild_id, @recruit_channel_id, @approve_channel_id, @ctv_role_id,
      @category_id, @chat_channel_id, @order_log_channel_id, @price_channel_id,
      @price_message_id, @price_message_ids, CURRENT_TIMESTAMP
    )
    ON CONFLICT(guild_id) DO UPDATE SET
      recruit_channel_id = COALESCE(excluded.recruit_channel_id, recruit_channel_id),
      approve_channel_id = COALESCE(excluded.approve_channel_id, approve_channel_id),
      ctv_role_id = COALESCE(excluded.ctv_role_id, ctv_role_id),
      category_id = COALESCE(excluded.category_id, category_id),
      chat_channel_id = COALESCE(excluded.chat_channel_id, chat_channel_id),
      order_log_channel_id = COALESCE(excluded.order_log_channel_id, order_log_channel_id),
      price_channel_id = COALESCE(excluded.price_channel_id, price_channel_id),
      price_message_id = COALESCE(excluded.price_message_id, price_message_id),
      price_message_ids = COALESCE(excluded.price_message_ids, price_message_ids),
      updated_at = CURRENT_TIMESTAMP
  `).run({
    guild_id,
    recruit_channel_id: recruit_channel_id ?? null,
    approve_channel_id: approve_channel_id ?? null,
    ctv_role_id: ctv_role_id ?? null,
    category_id: category_id ?? null,
    chat_channel_id: chat_channel_id ?? null,
    order_log_channel_id: order_log_channel_id ?? null,
    price_channel_id: price_channel_id ?? null,
    price_message_id: price_message_id ?? null,
    price_message_ids: price_message_ids ?? null,
  });
  return getCtvSettings(guild_id);
}

export function setCtvPriceMessage(guildId, messageId) {
  db.prepare('UPDATE ctv_settings SET price_message_id = ?, updated_at = CURRENT_TIMESTAMP WHERE guild_id = ?')
    .run(messageId, guildId);
  return getCtvSettings(guildId);
}

export function setCtvPriceMessages(guildId, messageIds) {
  const ids = [...new Set((messageIds || []).filter(Boolean).map(String))];
  db.prepare(`
    UPDATE ctv_settings
    SET price_message_id = ?, price_message_ids = ?, updated_at = CURRENT_TIMESTAMP
    WHERE guild_id = ?
  `).run(ids[0] ?? null, JSON.stringify(ids), guildId);
  return getCtvSettings(guildId);
}

export function getCtvRecruitmentSnapshot(guildId) {
  return recruitmentSnapshot(getCtvSettings(guildId));
}

/** Recruiting with a limit: the form locks once this many people are approved. */
export function startCtvRecruitmentCampaign(guildId, capacity) {
  const normalizedCapacity = Math.max(1, Math.min(50, Math.trunc(Number(capacity) || 0)));
  const startedAt = nowIso();
  getCtvSettings(guildId);
  db.prepare(`
    UPDATE ctv_settings
    SET recruitment_capacity = ?, recruitment_filled = 0,
        recruitment_campaign_started_at = ?, recruitment_full_notice_message_id = NULL,
        updated_at = CURRENT_TIMESTAMP
    WHERE guild_id = ?
  `).run(normalizedCapacity, startedAt, guildId);
  return getCtvRecruitmentSnapshot(guildId);
}

/** Recruiting without a limit: no round is counted, so the form never locks. */
export function openCtvRecruitment(guildId) {
  getCtvSettings(guildId);
  db.prepare(`
    UPDATE ctv_settings
    SET recruitment_capacity = 0, recruitment_filled = 0,
        recruitment_campaign_started_at = NULL, recruitment_full_notice_message_id = NULL,
        updated_at = CURRENT_TIMESTAMP
    WHERE guild_id = ?
  `).run(guildId);
  return getCtvRecruitmentSnapshot(guildId);
}

/** Stops new applications until the shop opens again. */
export function closeCtvRecruitment(guildId) {
  getCtvSettings(guildId);
  db.prepare(`
    UPDATE ctv_settings
    SET recruitment_capacity = 0, recruitment_filled = 0,
        recruitment_campaign_started_at = ?, recruitment_full_notice_message_id = NULL,
        updated_at = CURRENT_TIMESTAMP
    WHERE guild_id = ?
  `).run(nowIso(), guildId);
  return getCtvRecruitmentSnapshot(guildId);
}

export function setCtvRecruitmentMessage(guildId, messageId) {
  getCtvSettings(guildId);
  db.prepare(`
    UPDATE ctv_settings
    SET recruitment_message_id = ?, updated_at = CURRENT_TIMESTAMP
    WHERE guild_id = ?
  `).run(messageId ? String(messageId) : null, guildId);
  return getCtvSettings(guildId);
}

export function setCtvRecruitmentFullNotice(guildId, messageId) {
  getCtvSettings(guildId);
  db.prepare(`
    UPDATE ctv_settings
    SET recruitment_full_notice_message_id = ?, updated_at = CURRENT_TIMESTAMP
    WHERE guild_id = ?
  `).run(messageId ? String(messageId) : null, guildId);
  return getCtvSettings(guildId);
}

/** Digits people type as 0912 345 678 or +84 912 345 678; other countries keep their + number. */
function phoneNumber(value) {
  const text = String(value ?? '').replace(/[\s().-]/g, '');
  const local = /^(?:\+?84|0)([35789]\d{8})$/.exec(text);
  return local ? `0${local[1]}` : /^\+(?!84)[1-9]\d{7,14}$/.test(text) ? text : null;
}

/** Name, phone and Zalo are required for every application. `error` is ready to show. */
export function parseCtvContact({ name, phone, zalo }) {
  const fullName = String(name ?? '').replace(/\s+/g, ' ').trim();
  if (!/^[\p{L}\p{M}][\p{L}\p{M} .'-]{1,59}$/u.test(fullName)) return { error: 'Họ tên chưa đúng. Hãy ghi tên thật để shop dễ liên hệ.' };
  const cleanPhone = phoneNumber(phone), cleanZalo = phoneNumber(zalo);
  if (!cleanPhone) return { error: 'Số điện thoại chưa đúng. Ví dụ: 0912 345 678.' };
  if (!cleanZalo) return { error: 'Số Zalo chưa đúng. Ví dụ: 0912 345 678.' };
  return { contact: { name: fullName, phone: cleanPhone, zalo: cleanZalo } };
}

/** Phone numbers are encrypted at rest and only opened for reviewers. */
export function readContact(row) {
  try { return isEncrypted(row?.contact_encrypted) ? JSON.parse(decrypt(row.contact_encrypted)) : null; } catch { return null; }
}
export const ctvContact = (guildId, customerId) => readContact(db.prepare(`SELECT contact_encrypted FROM ctv_applications
  WHERE guild_id=? AND applicant_id=? AND status='APPROVED' AND contact_encrypted IS NOT NULL ORDER BY id DESC LIMIT 1`).get(guildId, String(customerId)));

/** A submission nobody could be told about is removed, so the applicant can send it again. */
export const discardCtvApplication = id => db.prepare("DELETE FROM ctv_applications WHERE id=? AND status='PENDING'").run(id).changes === 1;

export function addCtvApplication(guildId, applicantId, source, reason, contact = null) {
  const sealed = contact ? encrypt(JSON.stringify(contact)) : null;
  if (contact && !isEncrypted(sealed)) throw new Error('Chưa thể lưu số liên hệ an toàn. Vui lòng thử lại sau.');
  return db.transaction(() => {
    const snapshot = getCtvRecruitmentSnapshot(guildId);
    if (snapshot.isFull) return { created: false, reason: 'FULL', snapshot, application: null };

    const existing = db.prepare(`
      SELECT * FROM ctv_applications
      WHERE guild_id = ? AND applicant_id = ? AND status = 'PENDING'
      ORDER BY id DESC LIMIT 1
    `).get(guildId, applicantId);
    if (existing) return { created: false, reason: 'PENDING', snapshot, application: existing };

    const result = db.prepare(`
      INSERT INTO ctv_applications (guild_id, applicant_id, source, reason, contact_encrypted)
      VALUES (?, ?, ?, ?, ?)
    `).run(guildId, applicantId, source, reason, sealed);
    return {
      created: true,
      reason: null,
      snapshot,
      application: db.prepare('SELECT * FROM ctv_applications WHERE id = ?').get(result.lastInsertRowid),
    };
  }).immediate();
}

export function getCtvApplicationById(applicationId) {
  return db.prepare('SELECT * FROM ctv_applications WHERE id = ?').get(applicationId);
}

/** Someone has at most one open application, and it is always their newest one. */
export const getLatestCtvApplication = (guildId, applicantId) => db.prepare(`SELECT * FROM ctv_applications
  WHERE guild_id=? AND applicant_id=? ORDER BY id DESC LIMIT 1`).get(guildId, String(applicantId));

export function getPendingCtvApplication(guildId, applicantId) {
  return db.prepare(`
    SELECT * FROM ctv_applications
    WHERE guild_id = ? AND applicant_id = ? AND status = 'PENDING'
    ORDER BY id DESC LIMIT 1
  `).get(guildId, applicantId);
}

export function approveCtvApplication(guildId, applicationId, reviewerId) {
  return db.transaction(() => {
    const application = getCtvApplicationById(applicationId);
    const before = getCtvRecruitmentSnapshot(guildId);
    if (!application || application.guild_id !== guildId) {
      return { approved: false, reason: 'NOT_FOUND', application: null, snapshot: before };
    }
    if (application.status !== 'PENDING') {
      return { approved: false, reason: 'PROCESSED', application, snapshot: before };
    }
    const existingProfile = db.prepare(`
      SELECT is_ctv FROM customer_profiles WHERE guild_id = ? AND customer_id = ?
    `).get(guildId, application.applicant_id);
    if (existingProfile?.is_ctv === 1) {
      db.prepare(`
        UPDATE ctv_applications
        SET status = 'APPROVED', reviewed_by = ?, reviewed_at = ?
        WHERE id = ? AND status = 'PENDING'
      `).run(reviewerId, nowIso(), applicationId);
      return {
        approved: true,
        reason: null,
        application: getCtvApplicationById(applicationId),
        snapshot: before,
        becameFull: false,
        alreadyCtv: true,
      };
    }
    if (before.isFull && !before.isClosed) {
      return { approved: false, reason: 'FULL', application, snapshot: before };
    }

    if (before.active) {
      db.prepare(`
        UPDATE ctv_settings
        SET recruitment_filled = recruitment_filled + 1, updated_at = CURRENT_TIMESTAMP
        WHERE guild_id = ? AND recruitment_filled < recruitment_capacity
      `).run(guildId);
    }
    db.prepare(`
      UPDATE ctv_applications
      SET status = 'APPROVED', reviewed_by = ?, reviewed_at = ?
      WHERE id = ? AND status = 'PENDING'
    `).run(reviewerId, nowIso(), applicationId);

    const snapshot = getCtvRecruitmentSnapshot(guildId);
    return {
      approved: true,
      reason: null,
      application: getCtvApplicationById(applicationId),
      snapshot,
      becameFull: before.active && !before.isFull && snapshot.isFull,
    };
  }).immediate();
}

export function rejectCtvApplication(guildId, applicationId, reviewerId) {
  return db.transaction(() => {
    const application = getCtvApplicationById(applicationId);
    if (!application || application.guild_id !== guildId) {
      return { rejected: false, reason: 'NOT_FOUND', application: null };
    }
    if (application.status !== 'PENDING') {
      return { rejected: false, reason: 'PROCESSED', application };
    }
    db.prepare(`
      UPDATE ctv_applications
      SET status = 'REJECTED', reviewed_by = ?, reviewed_at = ?, contact_encrypted = NULL
      WHERE id = ? AND status = 'PENDING'
    `).run(reviewerId, nowIso(), applicationId);
    return { rejected: true, reason: null, application: getCtvApplicationById(applicationId) };
  }).immediate();
}

export function memberHasCtvRole(member, roleId) {
  if (!member || !roleId) return false;
  if (member.roles?.cache?.has) return member.roles.cache.has(String(roleId));
  if (Array.isArray(member.roles)) return member.roles.map(String).includes(String(roleId));
  return false;
}

export function isCustomerCtv(guildId, customerId, member = null) {
  const stored = db.prepare('SELECT is_ctv FROM customer_profiles WHERE guild_id = ? AND customer_id = ?').get(guildId, customerId)?.is_ctv === 1;
  const roleId = getCtvSettings(guildId)?.ctv_role_id;
  const cachedMember = member
    || global.discordClient?.guilds?.cache?.get(String(guildId))?.members?.cache?.get(String(customerId))
    || null;
  if (!roleId || !cachedMember) return stored;

  // The Discord role decides whenever Discord can show it: a role given by hand
  // counts at once, and taking it away ends the CTV price and new commission.
  const hasRole = memberHasCtvRole(cachedMember, roleId);
  if (hasRole !== stored) setCustomerCtvStatus(guildId, customerId, hasRole);
  return hasRole;
}

export async function resolveCustomerCtvStatus(guildId, customerId, client = global.discordClient) {
  if (isCustomerCtv(guildId, customerId)) return true;
  if (!client) return false;

  let guild = client.guilds?.cache?.get(String(guildId)) || null;
  if (!guild && client.guilds?.fetch) {
    guild = await client.guilds.fetch(String(guildId)).catch(() => null);
  }
  if (!guild) return false;
  let member = guild.members?.cache?.get(String(customerId)) || null;
  if (!member && guild.members?.fetch) {
    member = await guild.members.fetch(String(customerId)).catch(() => null);
  }
  return isCustomerCtv(guildId, customerId, member);
}

/**
 * Who may open the CTV page: the Discord role decides. The stored flag is used only
 * when no role is set up or Discord cannot answer, so an outage locks nobody out.
 */
export async function hasLiveCtvRole(guildId, customerId, client = global.discordClient) {
  const roleId = getCtvSettings(guildId)?.ctv_role_id, stored = () => db.prepare('SELECT is_ctv FROM customer_profiles WHERE guild_id=? AND customer_id=?').get(guildId, String(customerId))?.is_ctv === 1;
  const guild = client?.guilds?.cache?.get(String(guildId)) ?? null;
  if (!roleId || !guild) return stored();
  let member = guild.members?.cache?.get(String(customerId)) ?? null;
  if (!member) {
    try { member = await guild.members.fetch(String(customerId)); }
    // 10007 and 10013: not in the server, or no such account.
    catch (error) { return [10007, 10013].includes(error?.code) ? false : stored(); }
  }
  if (!memberHasCtvRole(member, roleId)) return false;
  if (!stored()) setCustomerCtvStatus(guildId, String(customerId), true);
  return true;
}

/** Everyone the bot counts as a collaborator, including people who left the server. */
export const listCtvIds = guildId => db.prepare('SELECT customer_id AS id FROM customer_profiles WHERE guild_id=? AND is_ctv=1').all(guildId).map(row => String(row.id));

export function setCustomerCtvStatus(guildId, customerId, isCtv) {
  const timestamp = nowIso();
  // Ensure profile exists
  db.prepare(`
    INSERT INTO customer_profiles (guild_id, customer_id, is_ctv, ctv_joined_at, first_seen_at, last_seen_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(guild_id, customer_id) DO UPDATE SET
      is_ctv = excluded.is_ctv,
      ctv_joined_at = COALESCE(excluded.ctv_joined_at, ctv_joined_at),
      last_seen_at = excluded.last_seen_at
  `).run(guildId, customerId, isCtv ? 1 : 0, isCtv ? timestamp : null, timestamp, timestamp);
}
