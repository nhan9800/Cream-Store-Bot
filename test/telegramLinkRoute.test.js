import fs from 'node:fs';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => Object.assign(process.env, { ENV_FILE: '.env.telegram-link-absent', DATABASE_PATH: `./data/test-telegram-link-${process.pid}-${Date.now()}.sqlite`,
  ENCRYPTION_KEY: 'synthetic-link-key-never-used-in-production', BOT_API_KEY: 'link-local-test-key', WEB_CHECKOUT_ENABLED: 'true', GUILD_ID: '1282637033340403754', PAYMENT_PROVIDER: 'VIETQR' }));
const username = vi.hoisted(() => vi.fn(() => 'CenarStoreBot'));
vi.mock('../src/telegram/index.js', async original => ({ ...await original(), getTelegramShopUsername: username }));

import { config } from '../src/config.js';
import { db, initDatabase } from '../src/database/db.js';
import { registerBotApiRoutes } from '../src/services/botApiRoutes.js';
import { createTelegramLinks } from '../src/services/telegramLinkService.js';

const MEMBER = '1555555555555555101', OTHER = '1555555555555555102';
let server, base;
const link = async (id, { userId = `web-${id}`, key = process.env.BOT_API_KEY } = {}) => {
  const response = await fetch(`${base}/telegram/link`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-bot-api-key': key, 'x-discord-id': id, 'x-user-id': userId, 'x-user-role': 'member' } });
  return { status: response.status, cache: response.headers.get('cache-control'), body: await response.json() };
};

beforeAll(async () => {
  initDatabase();
  for (const id of [MEMBER, OTHER]) db.prepare("INSERT INTO web_users (id,email,discord_id,role) VALUES (?,?,?,'member')").run(`web-${id}`, `${id}@example.com`, id);
  const app = express(); app.use(express.json());
  app.locals.discordClient = { users: { cache: new Map([[MEMBER, { username: 'binh.an' }]]) } };
  registerBotApiRoutes(app);
  server = await new Promise(resolve => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
  base = `http://127.0.0.1:${server.address().port}/api/bot`;
});
afterAll(async () => {
  await new Promise(resolve => server.close(resolve));
  db.close();
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(process.env.DATABASE_PATH + suffix, { force: true });
});

describe('Telegram link from the website', () => {
  it('gives the signed-in person a one-time button for their own orders only', async () => {
    const first = await link(MEMBER);
    expect(first).toMatchObject({ status: 200, cache: 'private, no-store', body: { ok: true, data: { linked: false } } });
    const token = /^https:\/\/t\.me\/CenarStoreBot\?start=l_([\w-]{32})$/.exec(first.body.data.url)[1], links = createTelegramLinks(db);
    expect(JSON.stringify(db.prepare('SELECT * FROM telegram_link_codes').all())).not.toContain(token);
    expect(links.redeem(token, 42)).toEqual({ discordId: MEMBER, discordName: 'binh.an' });
    expect(links.redeem(token, 43)).toBeNull();
    expect((await link(MEMBER)).body.data.linked).toBe(true);
    expect((await link(OTHER)).body.data.linked).toBe(false);
  });

  it('refuses another account, an unknown person, a wrong key and the second store', async () => {
    const count = () => db.prepare('SELECT COUNT(*) AS n FROM telegram_link_codes').get().n, before = count();
    expect((await link(OTHER, { userId: `web-${MEMBER}` })).status).toBe(403);
    expect((await link('')).status).toBe(403);
    expect((await link('1555555555555555199')).status).toBe(403);
    expect((await link(MEMBER, { key: 'wrong' })).status).toBe(401);
    const saved = config.guildId;
    try { config.guildId = '1'; expect((await link(MEMBER)).status).toBe(403); } finally { config.guildId = saved; }
    expect(count()).toBe(before);
  });

  it('says so while the bot is off', async () => {
    username.mockReturnValueOnce(null);
    expect(await link(MEMBER)).toMatchObject({ status: 503, body: { ok: false, error: expect.stringContaining('tạm nghỉ') } });
  });
});
