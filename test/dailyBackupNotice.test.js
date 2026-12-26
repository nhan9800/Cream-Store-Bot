import fs from 'node:fs';
import path from 'node:path';
import { ChannelType, PermissionFlagsBits as P } from 'discord.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const databasePath = vi.hoisted(() => {
  const value = `./data/test-daily-backup-${process.pid}-${Date.now()}.sqlite`;
  process.env.ENV_FILE = '.env.daily-backup-not-present';
  process.env.DATABASE_PATH = value;
  process.env.ENCRYPTION_KEY = 'test-daily-backup';
  return value;
});

import { db, initDatabase } from '../src/database/db.js';
import { BACKUP_LATE_MS, backupHealth } from '../src/services/backupHealth.js';
import { dailyRunner } from '../src/services/dailyOperations.js';
import { readStoreHealth } from '../src/services/operationsSnapshot.js';
import { STORE_ONE_REMINDER_CHANNEL_ID } from '../src/services/reminderRoutingService.js';
import { STORE_ONE_GUILD_ID } from '../src/utils/locale.js';

const now = Date.parse('2026-12-27T01:05:00Z'); // 08:05 VN
const hour = 3600_000;
const status = (over = {}) => ({ completedAt: new Date(now - 5 * hour).toISOString(), local: { status: 'success' },
  restoreVerification: { status: 'success' }, telegram: { status: 'success' },
  googleDrive: { status: 'skipped', reason: 'not_configured' }, ...over });
const sent = (ms) => new Date(now - ms).toISOString();

async function morningCard(stores, probe = null) {
  const bot = 'bot';
  const channel = { id: STORE_ONE_REMINDER_CHANNEL_ID, guildId: STORE_ONE_GUILD_ID, type: ChannelType.GuildText,
    permissionOverwrites: { cache: new Map([[STORE_ONE_GUILD_ID, { id: STORE_ONE_GUILD_ID,
      deny: { has: (bit) => bit === P.ViewChannel }, allow: { has: () => false } }]]) },
    permissionsFor: () => ({ has: () => true }), send: vi.fn().mockResolvedValue({ id: 'card' }) };
  const guild = { id: STORE_ONE_GUILD_ID, ownerId: 'owner', roles: { cache: new Map() }, channels: { fetch: async () => channel } };
  const client = { user: { id: bot }, guilds: { cache: new Map([[guild.id, guild]]) } };
  await dailyRunner({ db, client, now: () => now, read: () => ({ enabled: false }), settings: () => null,
    readStores: async () => stores, readProbe: async () => probe }).tick();
  expect(channel.send).toHaveBeenCalledOnce();
  const [payload] = channel.send.mock.calls[0];
  const card = JSON.parse(JSON.stringify(payload.components[0]));
  return { text: JSON.stringify(card), color: card.accent_color, payload };
}

describe('the owner hears about backups that stopped', () => {
  beforeAll(() => initDatabase());
  beforeEach(() => db.prepare('DELETE FROM admin_daily_ops').run());
  afterAll(() => {
    db.close();
    const file = path.resolve(process.cwd(), databasePath);
    for (const suffix of ['', '-shm', '-wal']) fs.rmSync(file + suffix, { force: true });
  });

  it('separates a failing copy on the hosting from a missing copy outside it', () => {
    expect(backupHealth(status(), sent(5 * hour), now)).toEqual({ state: 'READY', localAt: now - 5 * hour, offsiteAt: now - 5 * hour });
    expect(backupHealth(null, null, now).state).toBe('UNKNOWN');
    expect(backupHealth(status({ restoreVerification: { status: 'failed' } }), sent(hour), now).state).toBe('LOCAL_FAILED');
    expect(backupHealth(status({ completedAt: sent(BACKUP_LATE_MS + 1) }), sent(hour), now).state).toBe('LOCAL_LATE');
    expect(backupHealth(status({ telegram: { status: 'skipped', reason: 'not_configured' } }), null, now).state).toBe('OFFSITE_OFF');
    // One refused upload is retried within the hour; two missed slots are not a hiccup.
    const refused = status({ telegram: { status: 'failed', error: 'HTTP_401' } });
    expect(backupHealth(refused, sent(13 * hour), now).state).toBe('READY');
    expect(backupHealth(refused, sent(BACKUP_LATE_MS + 1), now).state).toBe('OFFSITE_LATE');
    expect(backupHealth(refused, null, now).state).toBe('OFFSITE_LATE');
    expect(backupHealth(status({ telegram: { status: 'skipped', reason: 'not_configured' }, googleDrive: { status: 'success' } }), null, now).state).toBe('READY');
  });

  it('passes only the state and times between the two stores', async () => {
    const answer = (backup) => async () => ({ status: 200, json: async () => ({ service: 'cenar-store-bot', discordReady: true, backup }) });
    const good = { state: 'OFFSITE_LATE', localAt: now, offsiteAt: null, path: '/home/secret' };
    expect((await readStoreHealth(answer(good), {}))[0].backup).toEqual({ state: 'OFFSITE_LATE', localAt: now, offsiteAt: null });
    expect((await readStoreHealth(answer({ state: '@everyone' }), {}))[0].backup).toBeNull();
    expect((await readStoreHealth(answer(undefined), {}))[0].backup).toBeNull();
  });

  it('puts a stopped off-host copy in the morning card, without a ping', async () => {
    const { text, color, payload } = await morningCard([
      { store: 1, backup: { state: 'OFFSITE_LATE', localAt: now, offsiteAt: now - 40 * hour } },
      { store: 2, backup: { state: 'READY', localAt: now, offsiteAt: now - 5 * hour } },
    ]);
    expect(text).toContain('Cenar Store · **Bản gửi ra ngoài hosting đã ngừng**');
    expect(text).toContain(`<t:${(now - 40 * hour) / 1000}:f>`);
    expect(text).toContain('Cenar Booking · Đang ổn');
    expect(color).toBe(0xf2ae55);
    expect(payload.allowedMentions).toEqual({ parse: [], users: [], roles: [], repliedUser: false });
  });

  it('reports faults that healed before anyone looked', async () => {
    const backup = { state: 'READY', localAt: now, offsiteAt: now };
    const stores = [{ store: 1, backup }, { store: 2, backup }];
    const probe = { samples: 96, stale: false, trouble: { failed: 0, recovered: 2, slow: 3, lastAt: now - hour } };
    const { text } = await morningCard(stores, probe);
    expect(text).toContain('96 lần đo · 2 lần lỗi ngắn, thử lại thì được · 3 lần chậm từ 5 giây · gần nhất <t:' + (now - hour) / 1000 + ':t>');
    db.prepare('DELETE FROM admin_daily_ops').run();
    expect((await morningCard(stores, { ...probe, trouble: { failed: 0, recovered: 0, slow: 0, lastAt: null } })).text)
      .toContain('96 lần đo · Không ghi nhận lỗi');
    db.prepare('DELETE FROM admin_daily_ops').run();
    expect((await morningCard(stores)).text).toContain('Chưa đọc được kết quả đo');
  });

  it('still sends the morning card when a store does not answer', async () => {
    const { text } = await morningCard([{ store: 1, backup: { state: 'READY', localAt: now, offsiteAt: now } }, { store: 2, ready: null }]);
    expect(text).toContain('Cenar Booking · Chưa đọc được tình trạng sao lưu');
  });
});
