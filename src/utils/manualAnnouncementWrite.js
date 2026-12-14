import { AsyncLocalStorage } from 'node:async_hooks';

const manualWrite = new AsyncLocalStorage();
export const MAX_ANNOUNCEMENT_ROLES = 2;

export function validAnnouncementRoles(guildId, ids) {
  return Array.isArray(ids) && ids.length <= MAX_ANNOUNCEMENT_ROLES
    && new Set(ids).size === ids.length
    && ids.every(id => typeof id === 'string' && /^\d{17,20}$/.test(id) && id !== guildId);
}

// A permission-checked /thongbao confirmation or a dated owner-authorized
// campaign release grants this one send. Historical automatic jobs do not.
// Keep the grant local to its async task, REST client, channel and draft nonce.
export async function withManualAnnouncementWrite({ rest, channelId, nonce, guildId, roleIds = [] }, operation) {
  if (!validAnnouncementRoles(guildId, roleIds)) throw new Error('Invalid announcement role selection');
  const grant = { rest, channelId: String(channelId), nonce: String(nonce), guildId, roleIds: [...roleIds],
    method: 'POST', active: true, used: false };
  try {
    return await manualWrite.run(grant, operation);
  } finally {
    grant.active = false;
  }
}

/** An owner-reviewed, silent edit of one exact existing message. */
export async function withOwnerMessageEdit({ rest, channelId, messageId }, operation) {
  const grant = { rest, channelId: String(channelId), messageId: String(messageId),
    method: 'PATCH', active: true, used: false };
  try { return await manualWrite.run(grant, operation); }
  finally { grant.active = false; }
}

function matchesAnnouncementCreate(grant, options) {
  return String(options?.fullRoute) === `/channels/${grant.channelId}/messages`
    && String(options?.body?.nonce) === grant.nonce && options?.body?.enforce_nonce === true;
}

// Only the manual draft handler supplies roles. A public renderer or scheduled
// campaign cannot opt itself in by adding roleIds to its payload.
export function announcementRolesForSend(rest, guildId, channelId, nonce) {
  const g = manualWrite.getStore();
  if (!g?.active || g.method !== 'POST' || !rest || g.rest !== rest || !guildId || g.guildId !== guildId
    || g.channelId !== channelId || !nonce || g.nonce !== String(nonce) || g.roleUsed) return [];
  return [...g.roleIds];
}

// Separate from the marketing write grant: both REST wrappers must see the
// same POST, and neither can authorize another request in the async context.
export function consumeAnnouncementRoles(rest, options, guildId) {
  const g = manualWrite.getStore();
  if (!g?.active || !g.roleIds?.length || g.roleUsed || g.rest !== rest || g.method !== 'POST'
    || String(options.method).toUpperCase() !== 'POST' || !matchesAnnouncementCreate(g, options)) return null;
  const allow = options.body.allowed_mentions;
  if (!guildId || g.guildId !== guildId || !validAnnouncementRoles(guildId, allow?.roles)
    || allow.roles.length !== g.roleIds.length || !g.roleIds.every((id, i) => id === allow.roles[i])
    || allow.parse?.length || allow.users?.length || allow.replied_user) {
    throw Object.assign(new Error('Announcement target mismatch'), {
      code: 'ANNOUNCEMENT_ROLE_BLOCKED', requestNotSent: true,
    });
  }
  g.roleUsed = true;
  return [...g.roleIds];
}

export function consumeManualAnnouncementWrite(rest, options) {
  const grant = manualWrite.getStore();
  if (!grant?.active || grant.used || !grant.rest || grant.rest !== rest
    || String(options?.method).toUpperCase() !== grant.method) return false;
  if (grant.method === 'PATCH') {
    const mentions = options?.body?.allowed_mentions;
    if (!/^\d{17,20}$/.test(grant.messageId)
      || String(options?.fullRoute) !== `/channels/${grant.channelId}/messages/${grant.messageId}`
      || !mentions || !['parse', 'roles', 'users'].every(key => Array.isArray(mentions[key]) && mentions[key].length === 0)) return false;
  } else if (!options?.body?.nonce || !matchesAnnouncementCreate(grant, options)) return false;
  grant.used = true;
  return true;
}
