import { PermissionFlagsBits } from 'discord.js';
import { config } from '../config.js';
import { db } from '../database/db.js';
import { validAnnouncementRoles } from '../utils/manualAnnouncementWrite.js';

const DAY = 86_400_000;
const CENAR_BOT = '1382729296724099132';

export function canSelectAnnouncementRoles(interaction) {
  return interaction.guildId === config.storeOneGuildId
    && interaction.guild?.id === interaction.guildId && interaction.guild.client?.user?.id === CENAR_BOT;
}

export function roleSelectionError(interaction, ids) {
  if (!canSelectAnnouncementRoles(interaction) || !validAnnouncementRoles(interaction.guildId, ids)) {
    return 'Chọn tối đa 2 vai trò khác nhau của Cenar Store hoặc bỏ chọn để đăng không tag.';
  }
  for (const id of ids) {
    const role = interaction.guild.roles.cache.get(id);
    if (!role || role.managed) return 'Vai trò đã bị xóa hoặc do ứng dụng quản lý. Hãy chọn lại.';
    if (!role.mentionable && !(interaction.memberPermissions.has(PermissionFlagsBits.MentionEveryone)
        && interaction.appPermissions?.has(PermissionFlagsBits.MentionEveryone))) {
      return 'Bạn hoặc bot thiếu quyền nhắc vai trò đã chọn trong kênh này. Hãy chọn lại hoặc bỏ tag.';
    }
  }
  return null;
}

// One atomic slot shared by all channels, operators and bot processes on this
// guild database. Never allow an ambiguous request to release the slot.
export function reserveAnnouncementPing(draft) {
  const now = Date.now();
  const result = db.prepare(`INSERT INTO announcement_role_cooldowns (guild_id,draft_id,attempted_at)
    VALUES (?,?,?) ON CONFLICT(guild_id) DO UPDATE SET
    draft_id=excluded.draft_id, attempted_at=excluded.attempted_at
    WHERE announcement_role_cooldowns.attempted_at <= ?`)
    .run(draft.guildId, draft.id, now, now - DAY);
  if (result.changes === 1) return;
  const row = db.prepare('SELECT attempted_at FROM announcement_role_cooldowns WHERE guild_id=?').get(draft.guildId);
  throw Object.assign(new Error('Announcement role cooldown'), {
    code: 'ANNOUNCEMENT_ROLE_COOLDOWN', retryAt: (row?.attempted_at ?? now) + DAY, requestNotSent: true,
  });
}

export function releaseUnsentPing(draft) {
  db.prepare('DELETE FROM announcement_role_cooldowns WHERE guild_id=? AND draft_id=?')
    .run(draft.guildId, draft.id);
}
