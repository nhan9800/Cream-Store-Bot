import fs from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = await vi.hoisted(async () => {
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'youtube-match-'));
  Object.assign(process.env, {
    ENV_FILE: join(dir, 'missing'), DATABASE_PATH: join(dir, 'test-match.sqlite'), ENCRYPTION_KEY: 'fixture-only',
  });
  return { dir };
});

import { db, initDatabase } from '../src/database/db.js';
import { createTicket } from '../src/services/ticketService.js';
import { createOrder } from '../src/services/orderService.js';
import {
  classifyWarrantyProduct, ensureYoutubeWarrantyClaim, getYoutubeWarrantyClaimByTicket, syncYoutubeWarrantyClaims,
} from '../src/services/youtubeWarrantyClaimService.js';
import { STORE_ONE_GUILD_ID as guildId } from '../src/utils/locale.js';

const owner = '111111111111111111';
const botId = '222222222222222222';
let serial = 0;
let channels;
let client;

function openCase(productName, chat = []) {
  serial += 1;
  const channelId = String(333333333333333000n + BigInt(serial));
  const orderCode = `CN_${200000 + serial}`;
  const ticket = createTicket({
    guildId, channelId, customerId: owner, openedById: owner, ticketType: 'WARRANTY', relatedOrderCode: orderCode,
  });
  createOrder({ guildId, ticketId: ticket.id, ticketChannelId: channelId, customerId: owner, productName: 'Gói thử nghiệm', quantity: 1,
    totalAmount: 50000, orderLogChannelId: 'log', createdById: 'staff', orderCode });
  // Paused packs can no longer be ordered, so old names are written directly.
  db.prepare("UPDATE orders SET status = 'WARRANTY_OPEN', product_name = ? WHERE order_code = ?").run(productName, orderCode);
  const messages = new Map(chat.map(([content, bot], index) => [String(index), { content, author: { id: bot ? botId : owner, bot } }]));
  const panel = { edit: vi.fn(async () => panel) };
  const channel = {
    id: channelId, name: `bao-hanh-${200000 + serial}`, isTextBased: () => true,
    send: vi.fn(async () => ({ id: `panel-${channelId}` })),
    messages: { fetch: vi.fn(async (query) => (typeof query === 'string' ? panel : messages)) },
  };
  channels.set(channelId, channel);
  return { ticket, channel, panel, order: db.prepare('SELECT * FROM orders WHERE order_code = ?').get(orderCode) };
}
const sync = () => syncYoutubeWarrantyClaims(client, { guildId });

beforeAll(() => initDatabase());
afterAll(() => { db.close(); fs.rmSync(mocks.dir, { recursive: true, force: true }); });
beforeEach(() => {
  db.exec('DELETE FROM youtube_warranty_claims; DELETE FROM orders; DELETE FROM tickets;');
  channels = new Map();
  const guild = { id: guildId, channels: { cache: channels, fetch: vi.fn(async (id) => (id ? channels.get(id) : channels)) } };
  client = { user: { id: botId }, guilds: { cache: new Map([[guildId, guild]]) } };
});

describe('YouTube warranty product match', () => {
  it.each([
    'YouTube Premium 12 Tháng (Ổn Định Cao)', '<:cenar_ui27_mic:1569038365184233704> yt12m', 'x1 yt3m', 'ytb', 'yt premium', 'Combo Gemini + YouTube 1 tháng',
  ])('%s is YouTube', (name) => expect(classifyWarrantyProduct({ product_name: name })).toBe('YOUTUBE'));

  it.each([
    '<:cenar_gemini:1535690659954958446> gemini', 'gehihi', 'gemi18', 'gmni18m', 'gmi', 'Updatejio', 'spo12m', 'Sờ Pót Ti Fy 12 Tháng', 'Spotify Premium 12 Tháng', 'nichu12m', 'bst3m', 'nf1m',
  ])('%s is another product', (name) => expect(classifyWarrantyProduct({ product_name: name })).toBe('OTHER'));

  it('leaves Gemini and Spotify tickets alone when the chat mentions Google, Family or YouTube', async () => {
    const gemini = openCase('gemini', [['mở Google Family rồi, không phải youtube đâu', false]]);
    const spotify = openCase('spo12m', [['bị out family', false]]);
    const result = await sync();
    expect(result).toMatchObject({ created: 0, published: 0, withdrawn: 0, failed: 0 });
    expect(gemini.channel.send).not.toHaveBeenCalled();
    expect(spotify.channel.send).not.toHaveBeenCalled();
  });

  it('still opens the form for short YouTube names', async () => {
    const { channel, ticket } = openCase('yt12m');
    expect(await sync()).toMatchObject({ created: 1, published: 1, failed: 0 });
    expect(channel.send).toHaveBeenCalledTimes(2);
    expect(getYoutubeWarrantyClaimByTicket(ticket.id).status).toBe('AWAITING_CUSTOMER');
  });

  it('asks the chat only when the order name is unclear, and never trusts the bot itself', async () => {
    const said = openCase('premium 12m', [['mất youtube rồi shop', false]]);
    const botOnly = openCase('premium 12m', [['bảo hành YouTube', true], ['mất family', false]]);
    expect(await sync()).toMatchObject({ created: 1, failed: 0 });
    expect(said.channel.send).toHaveBeenCalled();
    expect(botOnly.channel.send).not.toHaveBeenCalled();
  });

  it('closes a form opened by mistake once, without a new message or ping', async () => {
    const { ticket, order, channel, panel } = openCase('gemini');
    ensureYoutubeWarrantyClaim({ order, ticket, allowLegacyYoutube: true });
    db.prepare("UPDATE youtube_warranty_claims SET notification_message_id = 'panel-1'").run();
    expect(await sync()).toMatchObject({ withdrawn: 1, failed: 0 });
    expect(await sync()).toMatchObject({ withdrawn: 0, failed: 0 });
    expect(panel.edit).toHaveBeenCalledTimes(1);
    const sent = panel.edit.mock.calls[0][0];
    expect(JSON.stringify(sent.components.map((part) => part.toJSON()))).toContain('gửi nhầm');
    expect(sent.allowedMentions).toEqual({ parse: [] });
    expect(channel.send).not.toHaveBeenCalled();
    expect(getYoutubeWarrantyClaimByTicket(ticket.id).status).toBe('CANCELLED');
  });

  it('keeps a form the buyer already filled in for staff', async () => {
    const { ticket, order, panel } = openCase('spo12m');
    ensureYoutubeWarrantyClaim({ order, ticket, allowLegacyYoutube: true });
    db.prepare("UPDATE youtube_warranty_claims SET status = 'SUBMITTED'").run();
    expect(await sync()).toMatchObject({ withdrawn: 0 });
    expect(panel.edit).not.toHaveBeenCalled();
    expect(getYoutubeWarrantyClaimByTicket(ticket.id).status).toBe('SUBMITTED');
  });
});
