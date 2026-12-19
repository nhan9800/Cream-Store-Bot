import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { ChannelType, OverwriteType, PermissionFlagsBits, RESTEvents } from 'discord.js';
import { consumeAnnouncementRoles } from '../utils/manualAnnouncementWrite.js';

const states = new WeakMap();
let latestClient = null;
// Local safeguard retained after the 2026-12-05 support update.
// General DMs and member recovery stay paused independently of reminders.
const RESTRICTED_APPLICATION_ID = '1382729296724099132';
const MAX_CACHE = 1000;
const PERMISSION_COOLDOWN = 5 * 60_000;
const DM_COOLDOWN = 24 * 60 * 60_000;
const RESTRICTION_COOLDOWN = 30 * 60_000;
const TICKET_PING_COOLDOWN = 5 * 60_000;

function remember(cache, key, deadline) {
  if (!key) return;
  for (const [entry, until] of cache) if (until <= Date.now()) cache.delete(entry);
  if (cache.size >= MAX_CACHE && !cache.has(key)) cache.delete(cache.keys().next().value);
  cache.set(key, deadline);
}
function active(cache, key) {
  const until = cache.get(key);
  if (until > Date.now()) return true;
  cache.delete(key);
  return false;
}
function blocked(code, message) {
  return Object.assign(new Error(message), { code, status: 403, requestNotSent: true });
}
function codeOf(error) { return Number(error?.code ?? error?.rawError?.code); }

function complianceHold(client, applicationId = states.get(client)?.applicationId) {
  return [applicationId, client?.application?.id, client?.user?.id].includes(RESTRICTED_APPLICATION_ID);
}

// Store 1 keeps its general hold. Only the consent service may scope a
// single reminder to a matching recipient after its persistent 24h claim.
const reminderScope = new AsyncLocalStorage();

export function reminderDmPaused(client) {
  const state = states.get(client);
  if (!complianceHold(client)) return isDiscordDirectMessagePaused(client);
  // UNKNOWN means a successful identity check without the optional flag.
  return !state || !['CHECKED', 'UNKNOWN'].includes(state.checkStatus)
    || state.authInvalid || state.quarantined === true || state.dmBlockedUntil > Date.now();
}

export function deliverClaimedReminder(user, payload, stillConsented) {
  // Preserve one nonce through any internal REST retries of this send.
  const message = typeof payload === 'string' ? { content: payload } : payload;
  return reminderScope.run({ user, stillConsented, used: false }, () => user.send({
    ...message, nonce: randomUUID().replaceAll('-', '').slice(0, 24), enforceNonce: true,
  }));
}

function allowReminder(client, route, recipientId, channel, method) {
  const scope = reminderScope.getStore();
  if (!scope || scope.used || scope.user.client !== client || method !== 'POST'
    || reminderDmPaused(client) || !scope.stillConsented()) return false;
  if (recipientId) return recipientId === scope.user.id;
  if (!channel?.isDMBased?.() || route !== `/channels/${channel.id}/messages`
    || channel.recipientId !== scope.user.id) return false;
  scope.used = true;
  return true;
}

export function isDiscordDirectMessagePaused(client) {
  const state = states.get(client);
  return complianceHold(client) || state?.quarantined === true || (state?.dmBlockedUntil ?? 0) > Date.now();
}

export function isDiscordMemberRecoveryPaused(client, applicationId) {
  return complianceHold(client, applicationId) || isDiscordDirectMessagePaused(client);
}

function ticketPingRecipient(channel, mentions, state) {
  const users = mentions?.users;
  if (!Array.isArray(users) || users.length !== 1) return null;
  const [recipient] = users;
  const guildId = channel?.guildId;
  if (!guildId || !/^\d{17,20}$/.test(recipient)) return null;

  if (channel.type === ChannelType.GuildText) {
    const viewer = channel.permissionOverwrites?.cache?.get(recipient);
    if (viewer?.type !== OverwriteType.Member || !viewer.allow.has(PermissionFlagsBits.ViewChannel)
      || channel.permissionsFor(channel.guild.roles.everyone)?.has(PermissionFlagsBits.ViewChannel) !== false) return null;
  } else if (channel.type !== ChannelType.PrivateThread || !channel.members?.cache?.has(recipient)) {
    return null;
  }

  try {
    if (state.findTicketOwner?.(guildId, channel.id) !== recipient) return null;
  } catch {
    // A lookup failure only suppresses the ping. The ticket update still goes out.
    return null;
  }
  if (active(state.ticketPings, channel.id)) return null;
  remember(state.ticketPings, channel.id, Date.now() + TICKET_PING_COOLDOWN);
  return recipient;
}

function restrictMessageMentions(payload, state, ticketChannel = null) {
  const mentions = payload.allowed_mentions;
  const recipient = ticketPingRecipient(ticketChannel, mentions, state);
  if (mentions?.parse?.length || mentions?.roles?.length || mentions?.replied_user
    || mentions?.users?.length > (recipient ? 1 : 0)) {
    state.massMentionSuppressions++;
  }
  return { ...payload, allowed_mentions: { parse: [], users: recipient ? [recipient] : [], roles: [], replied_user: false } };
}

/** Restriction handling, not another rate limiter. discord.js owns 429 queues. */
export function installDiscordSafetyBoundary(client, { applicationId, findTicketOwner } = {}) {
  if (states.has(client)) return false;
  if (typeof client?.rest?.request !== 'function') return false;
  const state = { applicationId, findTicketOwner, ticketPings: new Map(), quarantined: null, checkedAt: null, checkStatus: 'NOT_CHECKED',
    blockedRequests: 0, dmBlocks: 0, uploadBlocks: 0, permissionBlocks: 0, recoveryBlocks: 0, massMentionSuppressions: 0,
    invalidRequestWarnings: 0, invalidRequestsInWindow: 0, lastErrorCode: null,
    rateLimitEvents: 0, globalRateLimitEvents: 0,
    authInvalid: false, dmBlockedUntil: 0, dmRecipients: new Map(), dmChannels: new Map(),
    inaccessible: new Map(), forbiddenWrites: new Map(), uploadGuilds: new Map(), uploadChannels: new Map(),
    knownDmChannels: new Map(), refresh: null, timer: null };
  const original = client.rest.request;
  client.rest.request = async function(options) {
    const route = String(options?.fullRoute || '').split('?')[0];
    const method = String(options?.method || 'GET').toUpperCase();
    const channelId = route.match(/^\/channels\/(\d+)(?:\/|$)/)?.[1];
    const channel = channelId ? client.channels?.cache?.get(channelId) : null;
    const dmCreate = method === 'POST' && route === '/users/@me/channels';
    const recipientId = dmCreate && String(options?.body?.recipient_id || '');
    const dm = dmCreate || Boolean(channelId && (channel?.isDMBased?.() || active(state.knownDmChannels, channelId)));
    const guildId = channel?.guildId;
    const write = !['GET', 'HEAD'].includes(method);
    const deny = (code, reason, counter) => {
      state.blockedRequests++;
      if (counter) state[counter]++;
      throw blocked(code, reason);
    };
    if (state.authInvalid) deny(401, 'Discord authentication failed; stop requests until credentials are corrected.');
    const reminderWrite = reminderScope.getStore()?.user.client === client && method === 'POST' && channelId;
    if ((dm || reminderWrite) && write && isDiscordDirectMessagePaused(client)
      && !allowReminder(client, route, recipientId, channel, method)) {
      deny(20026, 'Discord has restricted this application. Direct messages are paused.', 'dmBlocks');
    }
    if (method === 'PUT' && /^\/guilds\/\d+\/members\/\d+$/.test(route) && isDiscordMemberRecoveryPaused(client)) {
      deny(20026, 'Discord has restricted this application. Adding members is paused.', 'recoveryBlocks');
    }
    if ((recipientId && active(state.dmRecipients, recipientId)) || (channelId && active(state.dmChannels, channelId))) {
      deny(50007, 'Discord does not permit direct messages to this recipient.', 'dmBlocks');
    }
    if (channelId && (active(state.inaccessible, channelId) || write && active(state.forbiddenWrites, channelId))) {
      deny(50013, 'Discord channel access was denied; retry is paused.', 'permissionBlocks');
    }
    if (options?.files?.length && (guildId && active(state.uploadGuilds, guildId)
      || channelId && active(state.uploadChannels, channelId))) {
      deny(400001, 'Discord has limited file uploads for this guild.', 'uploadBlocks');
    }
    try {
      if (options?.body && (method === 'POST' || method === 'PATCH')) {
        const body = options.body;
        if (/^\/interactions\/\d+\/[^/]+\/callback$/.test(route) && [4, 7].includes(body.type) && body.data) {
          options = { ...options, body: { ...body, data: restrictMessageMentions(body.data, state) } };
        } else if (/^\/(?:channels\/\d+\/messages(?:\/\d+)?|webhooks\/\d+\/[^/]+(?:\/messages\/[^/]+)?)$/.test(route)) {
          const ticketChannel = method === 'POST' && route === `/channels/${channelId}/messages` ? channel : null;
          const roles = consumeAnnouncementRoles(this, options, guildId);
          if (roles && (state.quarantined === true || state.dmBlockedUntil > Date.now())) {
            deny('ANNOUNCEMENT_ROLE_BLOCKED', 'Discord has restricted this application.');
          }
          options = { ...options, body: roles
            ? { ...body, allowed_mentions: { parse: [], users: [], roles, replied_user: false } }
            : restrictMessageMentions(body, state, ticketChannel) };
        }
      }
      const response = await original.call(this, options);
      const dmRead = method === 'GET' && route === `/channels/${channelId}`
        && [ChannelType.DM, ChannelType.GroupDM].includes(response?.type);
      if ((dmCreate || dmRead) && response?.id) remember(state.knownDmChannels, String(response.id), Date.now() + DM_COOLDOWN);
      return response;
    } catch (error) {
      const code = codeOf(error);
      if ([20026, 50007, 50001, 50013, 400001].includes(code)) state.lastErrorCode = code;
      if (code === 20026) state.dmBlockedUntil = Date.now() + RESTRICTION_COOLDOWN;
      if (code === 50007) {
        if (recipientId) remember(state.dmRecipients, recipientId, Date.now() + DM_COOLDOWN);
        if (channelId) remember(state.dmChannels, channelId, Date.now() + DM_COOLDOWN);
      }
      if (code === 50001 && channelId) remember(state.inaccessible, channelId, Date.now() + PERMISSION_COOLDOWN);
      if (code === 50013 && write && channelId) remember(state.forbiddenWrites, channelId, Date.now() + PERMISSION_COOLDOWN);
      if (code === 400001) {
        if (guildId) remember(state.uploadGuilds, guildId, Date.now() + RESTRICTION_COOLDOWN);
        else if (channelId) remember(state.uploadChannels, channelId, Date.now() + RESTRICTION_COOLDOWN);
      }
      if (error?.status === 401 || code === 401) state.authInvalid = true;
      throw error;
    }
  };
  client.rest.on?.(RESTEvents.InvalidRequestWarning, info => {
    state.invalidRequestWarnings++;
    state.invalidRequestsInWindow = Number.isSafeInteger(info?.count) && info.count >= 0 ? info.count : state.invalidRequestsInWindow;
  });
  client.rest.on?.(RESTEvents.RateLimited, info => {
    state.rateLimitEvents++;
    if (info?.global === true) state.globalRateLimitEvents++;
  });
  states.set(client, state);
  latestClient = client;
  return true;
}

/** One documented application read, with a bounded deadline and no retries. */
export function refreshDiscordSafetyState(client) {
  const state = states.get(client);
  if (!state) return Promise.resolve(getDiscordSafetyHealth(client));
  if (state.refresh) return state.refresh;
  state.refresh = (async () => {
    try {
      const app = await client.rest.get('/applications/@me', { signal: AbortSignal.timeout(10_000) });
      const expectedId = client.application?.id || client.user?.id;
      if (!expectedId || String(app?.id) !== String(expectedId)) throw new Error('Application identity mismatch');
      if (typeof app.bot_quarantined === 'boolean') {
        state.quarantined = app.bot_quarantined;
        // Application metadata must not cancel a live 20026 cooldown or
        // the compliance hold imposed after a support decision.
        state.checkStatus = app.bot_quarantined ? 'QUARANTINED' : 'CHECKED';
      } else state.checkStatus = 'UNKNOWN';
      state.checkedAt = new Date().toISOString();
    } catch {
      state.checkStatus = 'CHECK_FAILED';
    }
    return getDiscordSafetyHealth(client);
  })().finally(() => { state.refresh = null; });
  return state.refresh;
}

export async function startDiscordSafetyMonitor(client) {
  installDiscordSafetyBoundary(client);
  const state = states.get(client);
  if (!state) return getDiscordSafetyHealth(client);
  const result = await refreshDiscordSafetyState(client);
  if (!state.timer) {
    const tick = async () => {
      await refreshDiscordSafetyState(client);
      state.timer = setTimeout(tick, RESTRICTION_COOLDOWN);
      state.timer.unref?.();
    };
    state.timer = setTimeout(tick, RESTRICTION_COOLDOWN);
    state.timer.unref?.();
  }
  return result;
}

// No routes, recipient IDs, message bodies, credentials or request headers.
export function getDiscordSafetyHealth(client = latestClient) {
  const state = states.get(client);
  if (!state) return { status: 'NOT_INSTALLED', applicationQuarantined: null };
  const hold = complianceHold(client);
  const pauseReason = hold ? 'COMPLIANCE_HOLD' : state.quarantined === true ? 'APPLICATION_QUARANTINED'
    : state.dmBlockedUntil > Date.now() ? 'DISCORD_20026_COOLDOWN' : null;
  return { status: state.checkStatus, applicationQuarantined: state.quarantined, checkedAt: state.checkedAt,
    complianceHold: hold, pauseReason, reminderDmPaused: reminderDmPaused(client), directMessagesPaused: isDiscordDirectMessagePaused(client),
    memberRecoveryPaused: isDiscordMemberRecoveryPaused(client),
    invalidAuthentication: state.authInvalid, blockedRequests: state.blockedRequests, dmBlocks: state.dmBlocks,
    uploadBlocks: state.uploadBlocks, permissionBlocks: state.permissionBlocks, recoveryBlocks: state.recoveryBlocks,
    massMentionSuppressions: state.massMentionSuppressions,
    invalidRequestWarnings: state.invalidRequestWarnings, invalidRequestsInWindow: state.invalidRequestsInWindow,
    rateLimitEvents: state.rateLimitEvents, globalRateLimitEvents: state.globalRateLimitEvents,
    lastErrorCode: state.lastErrorCode };
}
