import fs from 'node:fs';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
vi.hoisted(() => Object.assign(process.env, { ENV_FILE: '.env.consent-test-not-present',
  DATABASE_PATH: `./data/test-reminder-consent-${process.pid}.sqlite`, ENCRYPTION_KEY: 'consent-test-only' }));
import { db, initDatabase } from '../src/database/db.js';
import { hasReminderDmConsent, setReminderDmConsent, sendConsentedReminder } from '../src/services/reminderDmConsentService.js';
import { execute } from '../src/commands/nhac-han.js';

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
import { installDiscordSafetyBoundary, refreshDiscordSafetyState } from '../src/services/discordSafetyService.js';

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
