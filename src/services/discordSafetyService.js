import { ChannelType, RESTEvents } from 'discord.js';
import { consumeManualAnnouncementRole } from '../utils/manualAnnouncementWrite.js';

const states = new WeakMap();
let latestClient = null;
// Discord denied restoration of this existing application on 2026-12-02.
// Keep the hold even during startup, failed reads, or missing application flags.
const RESTRICTED_APPLICATION_ID = '1382729296724099132';
const MAX_CACHE = 1000;
const PERMISSION_COOLDOWN = 5 * 60_000;
const DM_COOLDOWN = 24 * 60 * 60_000;
const RESTRICTION_COOLDOWN = 30 * 60_000;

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

export function isDiscordDirectMessagePaused(client) {
  const state = states.get(client);
  return complianceHold(client) || state?.quarantined === true || (state?.dmBlockedUntil ?? 0) > Date.now();
}

export function isDiscordMemberRecoveryPaused(client, applicationId) {
  return complianceHold(client, applicationId) || states.get(client)?.quarantined === true;
}

function restrictMessageMentions(payload, state, roleId = null) {
  const mentions = payload.allowed_mentions;
  if (mentions?.parse?.includes('everyone') || mentions?.parse?.includes('roles') || (!roleId && mentions?.roles?.length)) {
    state.massMentionSuppressions++;
  }
  return { ...payload, allowed_mentions: { parse: [], users: mentions?.users ?? [], roles: roleId ? [roleId] : [],
    replied_user: mentions?.replied_user ?? false } };
}

/** Restriction handling, not another rate limiter. discord.js owns 429 queues. */
export function installDiscordSafetyBoundary(client, { applicationId } = {}) {
  if (states.has(client)) return false;
  if (typeof client?.rest?.request !== 'function') return false;
  const state = { applicationId, quarantined: null, checkedAt: null, checkStatus: 'NOT_CHECKED',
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
    if (dm && write && isDiscordDirectMessagePaused(client)) {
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
      if (complianceHold(client) && options?.body && (method === 'POST' || method === 'PATCH')) {
        const body = options.body;
        if (/^\/interactions\/\d+\/[^/]+\/callback$/.test(route) && [4, 7].includes(body.type) && body.data) {
          options = { ...options, body: { ...body, data: restrictMessageMentions(body.data, state) } };
        } else if (/^\/(?:channels\/\d+\/messages(?:\/\d+)?|webhooks\/\d+\/[^/]+(?:\/messages\/[^/]+)?)$/.test(route)) {
          const roleId = dm ? null : consumeManualAnnouncementRole(this, options, guildId);
          options = { ...options, body: restrictMessageMentions(body, state, roleId) };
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
        if (!app.bot_quarantined) state.dmBlockedUntil = 0;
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
  return { status: state.checkStatus, applicationQuarantined: state.quarantined, checkedAt: state.checkedAt,
    complianceHold: complianceHold(client), directMessagesPaused: isDiscordDirectMessagePaused(client),
    memberRecoveryPaused: isDiscordMemberRecoveryPaused(client),
    invalidAuthentication: state.authInvalid, blockedRequests: state.blockedRequests, dmBlocks: state.dmBlocks,
    uploadBlocks: state.uploadBlocks, permissionBlocks: state.permissionBlocks, recoveryBlocks: state.recoveryBlocks,
    massMentionSuppressions: state.massMentionSuppressions,
    invalidRequestWarnings: state.invalidRequestWarnings, invalidRequestsInWindow: state.invalidRequestsInWindow,
    rateLimitEvents: state.rateLimitEvents, globalRateLimitEvents: state.globalRateLimitEvents,
    lastErrorCode: state.lastErrorCode };
}
