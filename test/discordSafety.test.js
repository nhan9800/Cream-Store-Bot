import { EventEmitter } from 'node:events';
import { ChannelType, OverwriteType, RESTEvents } from 'discord.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installDiscordSafetyBoundary, refreshDiscordSafetyState, getDiscordSafetyHealth } from '../src/services/discordSafetyService.js';

const ownerId = '1578440077367967970';
const otherId = '1578231809655840848';
const silent = { parse: [], roles: [], users: [], replied_user: false };
const error = (code, status = 403) => Object.assign(new Error('synthetic restriction'), { code, status });
const dm = recipient => ({ method: 'POST', fullRoute: '/users/@me/channels', body: { recipient_id: recipient } });
function fixture(options) {
  const rest = new EventEmitter();
  const original = vi.fn().mockResolvedValue({ id: '123' });
  rest.request = original;
  rest.get = (fullRoute, options) => rest.request({ fullRoute, method: 'GET', ...options });
  const client = { rest, application: { id: 'fixture-app' }, channels: { cache: new Map([
    ['111', { id: '111', guildId: 'guild', type: ChannelType.GuildText, guild: { roles: { everyone: {} } },
      permissionsFor: () => ({ has: () => false }), permissionOverwrites: { cache: new Map([
        [ownerId, { type: OverwriteType.Member, allow: { has: () => true } }],
        [otherId, { type: OverwriteType.Member, allow: { has: () => true } }],
      ]) } }],
    ['222', { isDMBased: () => true }],
    ['333', { guildId: 'guild', isDMBased: () => false }],
    ['444', { id: '444', guildId: 'guild', type: ChannelType.PrivateThread, members: { cache: new Set([ownerId]) } }],
  ]) } };
  installDiscordSafetyBoundary(client, { findTicketOwner: (_guild, id) => ['111', '444'].includes(id) ? ownerId : null, ...options });
  return { client, original, request: options => rest.request(options) };
}
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-28T16:00:00Z')); });
afterEach(() => vi.useRealTimers());

describe('Discord restriction circuit breakers', () => {
  it('applies the final compliance hold before startup and after incomplete metadata reads', async () => {
    const f = fixture({ applicationId: '1382729296724099132' });
    await expect(f.request(dm('new-recipient'))).rejects.toMatchObject({ code: 20026, requestNotSent: true });
    await expect(f.request({ method: 'PUT', fullRoute: '/guilds/111/members/999' }))
      .rejects.toMatchObject({ code: 20026, requestNotSent: true });
    expect(f.original).not.toHaveBeenCalled();
    f.original.mockResolvedValueOnce({ id: 'fixture-app' });
    await refreshDiscordSafetyState(f.client);
    await expect(f.request({ method: 'POST', fullRoute: '/channels/222/messages', body: { content: 'DM' } }))
      .rejects.toMatchObject({ code: 20026, requestNotSent: true });
    f.original.mockResolvedValueOnce({ id: '247', type: 1 });
    await f.request({ method: 'GET', fullRoute: '/channels/247' });
    await expect(f.request({ method: 'POST', fullRoute: '/channels/247/messages', body: { content: 'uncached DM' } }))
      .rejects.toMatchObject({ requestNotSent: true });
    expect(getDiscordSafetyHealth(f.client)).toMatchObject({
      status: 'UNKNOWN', complianceHold: true, pauseReason: 'COMPLIANCE_HOLD', directMessagesPaused: true, memberRecoveryPaused: true,
      dmBlocks: 3, recoveryBlocks: 1,
    });
  });

  it.each(['1382729296724099132', 'second-store'])('silences public posts, interactions, edits, and webhooks for %s', async applicationId => {
    const f = fixture({ applicationId });
    const body = { content: 'order update', allowed_mentions: {
      parse: ['everyone', 'users', 'roles'], roles: ['99'], users: [ownerId], replied_user: true,
    } };
    for (const [method, fullRoute] of [
      ['POST', '/channels/333/messages'],
      ['POST', '/channels/999/messages'],
      ['PATCH', '/channels/111/messages/123'],
      ['POST', '/webhooks/123/synthetic'],
      ['PATCH', '/webhooks/123/synthetic/messages/@original'],
    ]) {
      await f.request({ method, fullRoute, body });
      expect(f.original.mock.calls.at(-1)[0].body).toEqual({ ...body, allowed_mentions: silent });
    }
    await f.request({ method: 'POST', fullRoute: '/interactions/123/synthetic/callback', body: { type: 4, data: body } });
    expect(f.original.mock.calls.at(-1)[0].body.data.allowed_mentions).toEqual(silent);
    expect(getDiscordSafetyHealth(f.client).massMentionSuppressions).toBe(6);
    expect(body.allowed_mentions.replied_user).toBe(true);
  });

  it('only pings the matching owner of an open private ticket, at most once every five minutes', async () => {
    const f = fixture();
    const send = async (users, channel = '111') => {
      await f.request({ method: 'POST', fullRoute: `/channels/${channel}/messages`,
        body: { content: 'ticket update', allowed_mentions: { users, roles: ['99'], parse: ['everyone'] } } });
      return f.original.mock.calls.at(-1)[0].body.allowed_mentions;
    };
    expect(await send([ownerId, otherId])).toEqual(silent);
    expect(await send([otherId])).toEqual(silent);
    expect(await send([ownerId])).toEqual({ ...silent, users: [ownerId] });
    expect(await send([ownerId])).toEqual(silent);
    expect(await send([ownerId], '444')).toEqual({ ...silent, users: [ownerId] });
    vi.advanceTimersByTime(5 * 60_000);
    expect(await send([ownerId])).toEqual({ ...silent, users: [ownerId] });
    expect(f.original.mock.calls.every(([request]) => request.body.content === 'ticket update')).toBe(true);
  });

  it('still sends the text if a ticket is unavailable or visibility no longer matches', async () => {
    const f = fixture({ findTicketOwner: () => { throw new Error('database unavailable'); } });
    const body = { content: 'ticket update', allowed_mentions: { users: [ownerId] } };
    await f.request({ method: 'POST', fullRoute: '/channels/111/messages', body });
    expect(f.original.mock.calls[0][0].body).toEqual({ ...body, allowed_mentions: silent });
    const publicTicket = fixture();
    publicTicket.client.channels.cache.get('111').permissionsFor = () => ({ has: () => true });
    await publicTicket.request({ method: 'POST', fullRoute: '/channels/111/messages', body });
    expect(publicTicket.original.mock.calls[0][0].body.allowed_mentions).toEqual(silent);
  });

  it('does not make requests on install/read and records safe metrics for each store', () => {
    const f = fixture();
    expect(installDiscordSafetyBoundary(f.client)).toBe(false);
    expect(getDiscordSafetyHealth(f.client)).toMatchObject({ status: 'NOT_CHECKED', applicationQuarantined: null });
    expect(f.original).not.toHaveBeenCalled();
    f.client.rest.emit(RESTEvents.InvalidRequestWarning, { count: 50 });
    f.client.rest.emit(RESTEvents.RateLimited, { global: true, route: '/secret-route', headers: { authorization: 'secret' } });
    const health = getDiscordSafetyHealth(f.client);
    expect(health).toMatchObject({ invalidRequestsInWindow: 50, rateLimitEvents: 1, globalRateLimitEvents: 1 });
    expect(JSON.stringify(health)).not.toMatch(/secret|route|authorization/);
  });

  it('pauses DM creation and existing DM sends for a quarantined app, keeping guild transactions available', async () => {
    const f = fixture();
    f.original.mockResolvedValueOnce({ id: 'fixture-app', bot_quarantined: true });
    await refreshDiscordSafetyState(f.client);
    await expect(f.request(dm('a'))).rejects.toMatchObject({ code: 20026, requestNotSent: true });
    await expect(f.request({ method: 'POST', fullRoute: '/channels/222/messages', body: { content: 'private' } }))
      .rejects.toMatchObject({ code: 20026 });
    await f.request({ method: 'POST', fullRoute: '/channels/111/messages', body: { content: 'private ticket transaction' } });
    expect(f.original).toHaveBeenCalledTimes(2);
    expect(getDiscordSafetyHealth(f.client)).toMatchObject({ applicationQuarantined: true, dmBlocks: 2 });
    f.original.mockResolvedValueOnce({ id: 'fixture-app', bot_quarantined: false });
    await refreshDiscordSafetyState(f.client);
    await f.request(dm('a'));
    expect(getDiscordSafetyHealth(f.client).directMessagesPaused).toBe(false);
  });

  it('does not erase a known restriction when a refresh fails or omits the flag', async () => {
    const f = fixture();
    f.original.mockResolvedValueOnce({ id: 'fixture-app', bot_quarantined: true });
    await refreshDiscordSafetyState(f.client);
    f.original.mockRejectedValueOnce(new Error('network unavailable'));
    await refreshDiscordSafetyState(f.client);
    f.original.mockResolvedValueOnce({ id: 'fixture-app' });
    await refreshDiscordSafetyState(f.client);
    expect(getDiscordSafetyHealth(f.client)).toMatchObject({ status: 'UNKNOWN', applicationQuarantined: true });
  });

  it('does not resume DM or member imports when metadata contradicts a live restriction', async () => {
    const f = fixture();
    f.original.mockRejectedValueOnce(error(20026));
    await expect(f.request(dm('a'))).rejects.toMatchObject({ code: 20026 });
    f.original.mockResolvedValueOnce({ id: 'fixture-app', bot_quarantined: false });
    expect(await refreshDiscordSafetyState(f.client)).toMatchObject({
      status: 'CHECKED', pauseReason: 'DISCORD_20026_COOLDOWN', directMessagesPaused: true, memberRecoveryPaused: true,
    });
    await expect(f.request(dm('b'))).rejects.toMatchObject({ requestNotSent: true });
    await expect(f.request({ method: 'PUT', fullRoute: '/guilds/111/members/999' }))
      .rejects.toMatchObject({ requestNotSent: true });
    vi.advanceTimersByTime(30 * 60_000);
    expect(getDiscordSafetyHealth(f.client)).toMatchObject({ pauseReason: null, directMessagesPaused: false });
    const held = fixture({ applicationId: '1382729296724099132' });
    held.original.mockResolvedValueOnce({ id: 'fixture-app', bot_quarantined: false });
    expect(await refreshDiscordSafetyState(held.client)).toMatchObject({
      status: 'CHECKED', pauseReason: 'COMPLIANCE_HOLD', directMessagesPaused: true, memberRecoveryPaused: true,
    });
  });

  it('stops repeated DM API requests after20026 and respects individual50007 blocks', async () => {
    const f = fixture();
    f.original.mockRejectedValueOnce(error(20026));
    await expect(f.request(dm('a'))).rejects.toMatchObject({ code: 20026 });
    await expect(f.request(dm('b'))).rejects.toMatchObject({ requestNotSent: true });
    expect(f.original).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(30 * 60_000);
    f.original.mockRejectedValueOnce(error(50007));
    await expect(f.request(dm('a'))).rejects.toMatchObject({ code: 50007 });
    await expect(f.request(dm('a'))).rejects.toMatchObject({ requestNotSent: true });
    await f.request(dm('b'));
    expect(f.original).toHaveBeenCalledTimes(3);
  });

  it('avoids repeating permission failures and guild file uploads without retrying the original call', async () => {
    const f = fixture(), payload = { method: 'POST', fullRoute: '/channels/111/messages', body: { content: 'fixture' } };
    f.original.mockRejectedValueOnce(error(50013));
    await expect(f.request(payload)).rejects.toMatchObject({ code: 50013 });
    await expect(f.request(payload)).rejects.toMatchObject({ requestNotSent: true });
    await f.request({ method: 'GET', fullRoute: '/channels/111/messages' });
    vi.advanceTimersByTime(5 * 60_000);
    f.original.mockRejectedValueOnce(error(400001));
    await expect(f.request({ ...payload, files: ['fixture'] })).rejects.toMatchObject({ code: 400001 });
    await expect(f.request({ ...payload, fullRoute: '/channels/333/messages', files: ['fixture'] }))
      .rejects.toMatchObject({ code: 400001, requestNotSent: true });
    await f.request(payload);
    expect(f.original).toHaveBeenCalledTimes(4);
  });

  it('makes no further authenticated requests after401, and leaves429 retry handling to discord.js', async () => {
    const f = fixture();
    f.original.mockRejectedValueOnce(error(429, 429));
    await expect(f.request(dm('a'))).rejects.toMatchObject({ status: 429 });
    expect(f.original).toHaveBeenCalledTimes(1);
    f.original.mockRejectedValueOnce(error(0, 401));
    await expect(f.request(dm('a'))).rejects.toMatchObject({ status: 401 });
    await expect(f.request({ method: 'GET', fullRoute: '/applications/@me' })).rejects.toMatchObject({ requestNotSent: true });
    expect(f.original).toHaveBeenCalledTimes(2);
  });
});
