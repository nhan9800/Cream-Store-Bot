import fs from 'node:fs';
import { Client, ChannelType, User } from 'discord.js';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
vi.hoisted(() => Object.assign(process.env, { ENV_FILE: '.env.consent-test-not-present',
  DATABASE_PATH: `./data/test-reminder-consent-${process.pid}.sqlite`, ENCRYPTION_KEY: 'consent-test-only' }));
import { db, initDatabase } from '../src/database/db.js';
import { hasReminderDmConsent, setReminderDmConsent, sendConsentedReminder } from '../src/services/reminderDmConsentService.js';
import { execute } from '../src/commands/nhac-han.js';
import { getDiscordSafetyHealth, installDiscordSafetyBoundary, refreshDiscordSafetyState } from '../src/services/discordSafetyService.js';

beforeAll(() => initDatabase());
beforeEach(() => { db.exec('DELETE FROM reminder_dm_consents'); vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-28T16:00:00Z')); });
afterEach(() => vi.useRealTimers());
afterAll(() => { db.close(); for (const suffix of ['', '-wal', '-shm']) fs.rmSync(process.env.DATABASE_PATH + suffix, { force: true }); });

describe('explicit reminder DM permission', () => {
  it('defaults to no sends, scopes opt-in by user/guild and applies opt-out immediately', async () => {
    const user = { id: 'customer', send: vi.fn() };
    const send = guildId => sendConsentedReminder({ guildId, user, payload: 'synthetic reminder' });
    expect(await send('g1')).toBe(false);
    setReminderDmConsent({ guildId: 'g1', customerId: user.id, enabled: true });
    expect(await send('g2')).toBe(false);
    expect(await send('g1')).toBe(true);
    setReminderDmConsent({ guildId: 'g1', customerId: user.id, enabled: false });
    vi.advanceTimersByTime(86400_000);
    expect(await send('g1')).toBe(false);
    expect(user.send).toHaveBeenCalledTimes(1);
  });
  it('atomically permits at most one automatic attempt per day across parallel workers', async () => {
    const user = { id: 'customer', send: vi.fn().mockResolvedValue({}) };
    setReminderDmConsent({ guildId: 'g', customerId: user.id, enabled: true });
    const send = () => sendConsentedReminder({ guildId: 'g', user, payload: 'fixture' });
    expect(await Promise.all([send(), send(), send()])).toEqual([true, false, false]);
    expect(user.send).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(86400_000);
    expect(await send()).toBe(true);
  });
  it('does not repeatedly retry uncertain delivery or a blocked recipient, but releases a known unsent claim', async () => {
    const user = { id: 'customer', send: vi.fn().mockRejectedValue(new Error('uncertain delivery')) };
    setReminderDmConsent({ guildId: 'g', customerId: user.id, enabled: true });
    const send = () => sendConsentedReminder({ guildId: 'g', user, payload: 'fixture' });
    expect(await send()).toBe(false); expect(await send()).toBe(false);
    expect(user.send).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(86400_000);
    user.send.mockRejectedValueOnce(Object.assign(new Error('not sent'), { requestNotSent: true })).mockResolvedValueOnce({});
    expect(await send()).toBe(false); expect(await send()).toBe(true);
  });
  it('only the invoking member controls their own preference and receives an ephemeral acknowledgement', async () => {
    const interaction = { guildId: 'g', user: { id: 'invoker' }, options: { getBoolean: () => true }, reply: vi.fn() };
    await execute(interaction);
    expect(hasReminderDmConsent('g', 'invoker')).toBe(true);
    expect(hasReminderDmConsent('g', 'another')).toBe(false);
    expect(interaction.reply.mock.calls[0][0]).toMatchObject({ flags: 64, allowedMentions: { parse: [] } });
    for (const [choice, expected] of [[null, true], [false, false], [null, false]]) {
      await execute({ ...interaction, options: { getBoolean: () => choice } });
      expect(hasReminderDmConsent('g', 'invoker')).toBe(expected);
      expect(interaction.reply.mock.calls.at(-1)[0].content).toContain(expected ? 'bat:false' : 'bat:true');
    }
  });
});

it('Store 1 admits only the opted-in recipient once and keeps platform restrictions', async () => {
  const guildId = '1282637033340403754';
  const id = '1382729296724099132';
  const write = vi.fn(async () => ({ id: '456' }));
  const client = { user: { id }, rest: { request: write, get: async () => ({ id }) },
    channels: { cache: new Map([['456', { id:'456', recipientId:'123', isDMBased:()=>true }]]) } };
  installDiscordSafetyBoundary(client);
  await refreshDiscordSafetyState(client);
  const send = () => client.rest.request({ method:'POST', fullRoute:'/channels/456/messages', body:{ content:'fixture' } });
  const user = { id:'123', client, send };
  const remind = () => sendConsentedReminder({guildId, user, payload:'fixture'});
  expect(await remind()).toBe(false);
  setReminderDmConsent({guildId, customerId:user.id, enabled:true});
  await expect(send()).rejects.toMatchObject({code:20026});
  expect(await remind()).toBe(true);
  expect(await remind()).toBe(false);
  vi.advanceTimersByTime(86400000);
  user.send = async () => {
    setReminderDmConsent({ guildId, customerId:user.id, enabled:false });
    return send();
  };
  expect(await remind()).toBe(false);
  user.send = send;
  setReminderDmConsent({guildId, customerId:user.id, enabled:true});
  client.rest.get = async () => ({id, bot_quarantined:true});
  await refreshDiscordSafetyState(client);
  expect(await remind()).toBe(false);
  expect(write).toHaveBeenCalledTimes(1);
});

it('shares the 24h window between web and Discord, from actual delivery even after re-enabling', async () => {
  const guildId = '1282637033340403754';
  const user = { id: 'customer', send: vi.fn(async () => vi.advanceTimersByTime(10_000)) };
  const preference = enabled => setReminderDmConsent({ guildId, customerId: user.id, enabled });
  const send = guildId => sendConsentedReminder({ guildId, user, payload: 'fixture' });
  preference(true);
  expect(await send('WEB')).toBe(true);
  preference(false);
  preference(true);
  vi.advanceTimersByTime(86_399_999);
  expect(await send(guildId)).toBe(false);
  vi.advanceTimersByTime(1);
  expect(await send(guildId)).toBe(true);
  expect(user.send).toHaveBeenCalledTimes(2);
});

it('rejects a different recipient, failed identity reads and active Discord cooldowns', async () => {
  const id = '1382729296724099132', guildId = '1282637033340403754';
  const channel = { id: '456', recipientId: '999', isDMBased: () => true };
  const request = vi.fn().mockRejectedValueOnce(Object.assign(new Error('restricted'), { code: 20026 }));
  const client = { user: { id }, channels: { cache: new Map([['456', channel]]) },
    rest: { request, get: vi.fn().mockResolvedValueOnce({ id: 'wrong' }).mockResolvedValue({ id }) } };
  installDiscordSafetyBoundary(client);
  const user = { id: '123', client, send: () => client.rest.request({ method: 'POST', fullRoute: '/channels/456/messages' }) };
  const send = () => sendConsentedReminder({ guildId, user, payload: 'fixture' });
  setReminderDmConsent({ guildId, customerId: user.id, enabled: true });
  expect(await refreshDiscordSafetyState(client)).toMatchObject({ status: 'CHECK_FAILED', reminderDmPaused: true });
  expect(await send()).toBe(false);
  await refreshDiscordSafetyState(client);
  expect(await send()).toBe(false);
  expect(request).not.toHaveBeenCalled();
  channel.recipientId = user.id;
  expect(await send()).toBe(false);
  expect(await refreshDiscordSafetyState(client)).toMatchObject({ reminderDmPaused: true });
  expect(request).toHaveBeenCalledTimes(1);
});

it('runs order and subscription scans together without reviving stale or refunded reminders', async () => {
  vi.useRealTimers();
  const { runDeepNotifications, runSubscriptionNotifications } = await import('../src/services/deepNotificationService.js');
  const guildId = '1282637033340403754';
  const expiry = new Date(Date.now() + 3600_000).toISOString();
  const expired = new Date(Date.now() - 3600_000).toISOString();
  const staff = { cache: new Map(), fetch: async () => null };
  const delivered = [];
  const client = { guilds: staff, users: { fetch: vi.fn(async id => ({ id, client, send: async () => delivered.push(id) })) } };
  const ticket = db.prepare("INSERT INTO tickets(guild_id,channel_id,customer_id,opened_by_id) VALUES (?,'ch','a','a')").run(guildId);
  const order = db.prepare(`INSERT INTO orders (order_code,guild_id,ticket_id,ticket_channel_id,customer_id,product_name,
    status,payment_status,expiry_at,order_log_channel_id,created_by_id)
    VALUES (?, ?, ?, 'ch', ?, 'fixture', ?, 'PAID', ?, 'logs', 'staff')`);
  const sub = db.prepare(`INSERT INTO subscription_accounts
    (guild_id, renewal_mode, gmail_email, gmail_password, customer_id, related_order_code, purchase_date, expiry_at)
    VALUES ('WEB','one_time','fixture@example.test','fixture',?,?,?,?)`);
  for (const customerId of ['a', 'b', 'c', 'd']) setReminderDmConsent({ guildId, customerId, enabled: true });
  order.run('valid', guildId, ticket.lastInsertRowid, 'a', 'COMPLETED', expiry);
  order.run('void', 'WEB', ticket.lastInsertRowid, 'b', 'REFUNDED', expiry);
  for (let i = 0; i < 51; i++) sub.run('unregistered', null, expired, expiry);
  sub.run('a', 'valid', expired, expiry);
  sub.run('b', 'void', expired, expiry);
  sub.run('c', null, expired, expired);
  sub.run('d', null, expired, expiry);
  await Promise.all([runDeepNotifications(client), runSubscriptionNotifications(client)]);
  await runDeepNotifications(client);
  expect(delivered.sort()).toEqual(['a', 'd']);
  expect(client.users.fetch.mock.calls.flat()).not.toContain('unregistered');
});

it('checks the real discord.js createDM and send routes without any network calls', async () => {
  const client = new Client({ intents: [] });
  const guildId = '1282637033340403754';
  const bot = { id: '1382729296724099132', username: 'fixture', bot: true };
  const recipient = { id: '111111111111111111', username: 'test' };
  const channelId = '222222222222222222';
  const preference = enabled => setReminderDmConsent({ guildId, customerId: recipient.id, enabled });
  const sent = [];
  let revokeOnOpen = true;
  client.user = new User(client, bot);
  client.rest.request = vi.fn(async ({ fullRoute, body }) => {
    if (fullRoute === '/applications/@me') return bot;
    if (fullRoute === '/users/@me/channels' && body.recipient_id === recipient.id) {
      if (revokeOnOpen) preference(false);
      return { id: channelId, type: ChannelType.DM, recipients: [recipient] };
    }
    if (fullRoute !== `/channels/${channelId}/messages`) throw new Error('Unexpected mock route');
    sent.push(body);
    return { content: body.content, id: '333333333333333333', channel_id: channelId, author: bot, type: 0 };
  });
  try {
    installDiscordSafetyBoundary(client);
    const user = new User(client, recipient);
    const send = () => sendConsentedReminder({ guildId, user, payload: 'fixture' });
    preference(true);
    expect(await send()).toBe(false);
    await refreshDiscordSafetyState(client);
    expect(getDiscordSafetyHealth(client)).toMatchObject({ directMessagesPaused: true, reminderDmPaused: false });
    expect(await send()).toBe(false);
    expect(hasReminderDmConsent(guildId, recipient.id)).toBe(false);
    expect(sent).toHaveLength(0);
    revokeOnOpen = false;
    preference(true);
    client.channels.cache.clear();
    expect(await send()).toBe(true);
    await expect(user.send('unrelated')).rejects.toMatchObject({ code: 20026 });
    expect(await send()).toBe(false);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ content: 'fixture', enforce_nonce: true, nonce: expect.any(String) });
  } finally {
    await client.destroy();
  }
});
