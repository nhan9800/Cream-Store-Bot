import fs from 'node:fs';
import path from 'node:path';
import { ChannelType, PermissionFlagsBits as P } from 'discord.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const databasePath = vi.hoisted(() => {
  const value = `./data/test-ticket-waiting-${process.pid}-${Date.now()}.sqlite`;
  Object.assign(process.env, { ENV_FILE: '.env.ticket-waiting-not-present', DATABASE_PATH: value, ENCRYPTION_KEY: 'test-ticket-waiting' });
  return value;
});

import { db, initDatabase } from '../src/database/db.js';
import { dailyRunner } from '../src/services/dailyOperations.js';
import { STORE_ONE_REMINDER_CHANNEL_ID } from '../src/services/reminderRoutingService.js';
import { isOnlyThanks, readWaitingTickets, waitingSince } from '../src/services/ticketWaiting.js';
import { STORE_ONE_GUILD_ID, STORE_TWO_GUILD_ID } from '../src/utils/locale.js';

const now = Date.parse('2026-12-28T01:05:00Z'); // 08:05 VN
const day = 86400_000;
const customer = '200000000000000001', shop = '200000000000000002';
const say = (who, daysAgo, content = 'nội dung riêng', extra = {}) => ({ author: { id: who, bot: who === 'bot' },
  createdTimestamp: now - daysAgo * day, content, ...extra });
const ticket = (over = {}) => ({ customer_id: customer, opened_by_id: customer, ticket_type: 'ORDER',
  created_at: new Date(now - 20 * day).toISOString(), ...over });

let serial = 0;
function open(messages, over = {}) {
  const id = String(300000000000000000n + BigInt(++serial));
  const row = { guild: STORE_ONE_GUILD_ID, status: 'OPEN', source: null, ...ticket(), ...over };
  db.prepare(`INSERT INTO tickets(ticket_code,guild_id,channel_id,customer_id,opened_by_id,ticket_type,support_source,status,created_at)
    VALUES(?,?,?,?,?,?,?,?,?)`).run('T' + serial, row.guild, id, row.customer_id, row.opened_by_id, row.ticket_type, row.source, row.status, row.created_at);
  const fetch = messages instanceof Error ? vi.fn().mockRejectedValue(messages)
    : vi.fn().mockResolvedValue(new Map(messages.map((message, index) => [String(index), message])));
  return [id, { id, messages: { fetch } }];
}

describe('customers waiting for an answer', () => {
  beforeAll(() => initDatabase());
  beforeEach(() => { db.prepare('DELETE FROM tickets').run(); db.prepare('DELETE FROM admin_daily_ops').run(); });
  afterAll(() => {
    db.close();
    const file = path.resolve(process.cwd(), databasePath);
    for (const suffix of ['', '-shm', '-wal']) fs.rmSync(file + suffix, { force: true });
  });

  it('counts from the first message the shop has not answered', () => {
    expect(waitingSince(ticket(), [say(customer, 1), say(customer, 4), say(shop, 5), say(customer, 9)])).toBe(now - 4 * day);
    expect(waitingSince(ticket(), [say(shop, 1), say(customer, 4)])).toBeNull();
    // A card or reminder from the bot is not an answer.
    expect(waitingSince(ticket(), [say('bot', 1), say(customer, 4)])).toBe(now - 4 * day);
    // A form with no message after it is a request; an order card nobody wrote under is not.
    expect(waitingSince(ticket({ ticket_type: 'WARRANTY' }), [say('bot', 20)])).toBe(now - 20 * day);
    expect(waitingSince(ticket({ ticket_type: 'WARRANTY', opened_by_id: shop }), [say('bot', 20)])).toBeNull();
    expect(waitingSince(ticket(), [say('bot', 20)])).toBeNull();
  });

  it('lets a thank-you close the talk but never hides a question', () => {
    for (const text of ['Dạ cảm ơn shop ạ', 'ok thanks', 'Cám ơn bạn nhiều nha 🥰', 'tks ad <:heart:123456789012345678>']) expect(isOnlyThanks(text)).toBe(true);
    for (const text of ['ok', 'dạ', 'shop ơi', 'cảm ơn shop, khi nào có hàng?', 'cảm ơn nhưng chưa được', '', null]) expect(isOnlyThanks(text)).toBe(false);
    expect(waitingSince(ticket(), [say(customer, 1, 'cảm ơn shop'), say(shop, 2)])).toBeNull();
    expect(waitingSince(ticket(), [say(customer, 1, 'cảm ơn shop'), say(customer, 2, 'gia hạn giúp mình'), say(shop, 3)])).toBe(now - 2 * day);
    expect(waitingSince(ticket(), [say(customer, 1, 'cảm ơn shop', { attachments: { size: 1 } }), say(shop, 3)])).toBe(now - day);
  });

  it('reads only open Store 1 tickets and keeps no message text', async () => {
    const rows = [open([say(customer, 8)]), open([say(customer, 3)]), open([say(customer, 1)]), open([say(shop, 1), say(customer, 2)]),
      open(new Error('Missing Access')), open([say(customer, 9)], { status: 'CLOSED' }),
      open([say(customer, 9)], { guild: STORE_TWO_GUILD_ID }), open([say(customer, 9)], { source: 'WEBSITE_AI' })];
    open([say(customer, 9)]); // its channel was deleted in Discord
    const result = await readWaitingTickets({ db, now, guild: { channels: { cache: new Map(rows) } } });
    expect(result).toEqual({ total: 3, three: 2, week: 1, unread: 1, oldest: [
      { channel: rows[0][0], since: now - 8 * day }, { channel: rows[1][0], since: now - 3 * day }, { channel: rows[2][0], since: now - day }] });
    for (const [, channel] of rows.slice(5)) expect(channel.messages.fetch).not.toHaveBeenCalled();
    expect(rows[0][1].messages.fetch).toHaveBeenCalledExactlyOnceWith({ limit: 50, cache: false });
  });

  async function card(channels, readWaiting) {
    const channel = { id: STORE_ONE_REMINDER_CHANNEL_ID, guildId: STORE_ONE_GUILD_ID, type: ChannelType.GuildText,
      permissionOverwrites: { cache: new Map([[STORE_ONE_GUILD_ID, { id: STORE_ONE_GUILD_ID,
        deny: { has: bit => bit === P.ViewChannel }, allow: { has: () => false } }]]) },
      permissionsFor: () => ({ has: () => true }), send: vi.fn().mockResolvedValue({ id: 'card' }) };
    const guild = { id: STORE_ONE_GUILD_ID, ownerId: 'owner', roles: { cache: new Map() },
      channels: { cache: new Map(channels), fetch: async () => channel } };
    const client = { user: { id: 'bot' }, guilds: { cache: new Map([[guild.id, guild]]) } };
    const backup = { state: 'READY', localAt: now, offsiteAt: now };
    await dailyRunner({ db, client, now: () => now, read: () => ({ enabled: false }), settings: () => null,
      readStores: async () => [{ store: 1, backup }, { store: 2, backup }], readProbe: async () => null,
      ...(readWaiting ? { readWaiting } : {}) }).tick();
    expect(channel.send).toHaveBeenCalledOnce();
    const [payload] = channel.send.mock.calls[0];
    expect(payload.allowedMentions).toEqual({ parse: [], users: [], roles: [], repliedUser: false });
    return JSON.stringify(payload.components[0]);
  }

  it('lists the five longest waits in the private morning card and stores no ticket', async () => {
    const rows = [9, 8, 7, 4, 3, 2].map(days => open([say(customer, days)]));
    const text = await card(rows);
    expect(text).toContain('**6 ticket** · Từ 3 ngày: 5 · Từ 7 ngày: 3');
    for (const [id] of rows.slice(0, 5)) expect(text).toContain(`<#${id}>`);
    expect(text).toContain(`<t:${(now - 9 * day) / 1000}:R>`);
    expect(text).not.toContain(rows[5][0]);
    expect(text).not.toContain('nội dung riêng');
    const stored = db.prepare('SELECT summary FROM admin_daily_ops').get().summary;
    for (const [id] of rows) expect(stored).not.toContain(id);
  });

  it('still sends the card when nobody waits or the tickets cannot be read', async () => {
    expect(await card([])).toContain('Không có khách nào đang chờ');
    db.prepare('DELETE FROM admin_daily_ops').run();
    expect(await card([], async () => { throw new Error('closed'); })).toContain('Chưa đọc được các ticket đang mở');
  });
});
