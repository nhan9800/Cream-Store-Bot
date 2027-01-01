import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const dbPath = vi.hoisted(() => {
  const file = `./data/test-order-emoji-${process.pid}-${Date.now()}.sqlite`;
  process.env.ENV_FILE = '.env.test-order-emoji-not-present';
  process.env.DATABASE_PATH = file;
  return file;
});

import { db, initDatabase } from '../src/database/db.js';
import { createOrder } from '../src/services/orderService.js';
import { createTicket } from '../src/services/ticketService.js';
import { formatProductDisplayName, resolveLiveCustomEmoji, sanitizeCustomEmojiText } from '../src/services/emojiService.js';
import { sendOrderCreatedMessage } from '../src/services/orderCreatedMessageService.js';
import { normalizeMessagePresentation } from '../src/utils/discordEmojiBoundary.js';

const G = '123456789012345670';
const server = [
  { id: '223456789012345671', name: 'cenar_spotify', animated: false },
  { id: '223456789012345672', name: 'cenar_star', animated: true },
  { id: '223456789012345673', name: 'cenar_money', animated: false, available: false },
];
const app = [
  { id: '323456789012345671', name: 'cenar_ui27_brand_spotify', animated: false },
  { id: '323456789012345672', name: 'spotify', animated: false },
];
const inventory = (list) => ({ emojis: { cache: new Map(list.map((e) => [e.id, e])) } });
const chosen = '<:cenar_spotify:223456789012345671>';
const previousClient = global.discordClient;

describe('emoji the staff typed in an order', () => {
  beforeAll(() => {
    initDatabase();
    global.discordClient = { guilds: { cache: new Map([[G, inventory(server)]]) }, application: inventory(app) };
  });
  afterAll(() => {
    global.discordClient = previousClient;
    db.close();
    for (const s of ['', '-shm', '-wal']) fs.rmSync(path.resolve(dbPath + s), { force: true });
  });

  it('is replaced by the bot pack while no order uses it', () => {
    expect(resolveLiveCustomEmoji(chosen, G)).toMatch(/^<:\w+:323456789012345\d{3}>$/);
    expect(sanitizeCustomEmojiText(G, chosen)).toBe(resolveLiveCustomEmoji(chosen, G));
  });

  it('stays in the card the customer receives', async () => {
    const ticket = createTicket({
      guildId: G, channelId: 'ticket-1', customerId: '123456789012345678', openedById: 'staff',
      ticketType: 'ORDER', relatedOrderCode: 'CN_820001',
    });
    const order = createOrder({
      orderCode: 'CN_820001', guildId: G, ticketId: ticket.id, ticketChannelId: 'ticket-1',
      customerId: '123456789012345678', productName: `${chosen} spo13m <a:cenar_star:223456789012345672>`,
      quantity: 1, totalAmount: 100_000, durationMonths: 13, orderLogChannelId: 'log-1', createdById: 'staff',
    });
    const send = vi.fn(async () => ({ id: 'm1' }));
    await sendOrderCreatedMessage({
      ticketChannel: { id: 'ticket-1', isTextBased: () => true, send }, order, orderChannelId: 'log-1',
    });
    const wire = JSON.stringify(normalizeMessagePresentation(send.mock.calls[0][0], G));
    expect(wire).toContain(`${chosen} spo13m <a:cenar_star:223456789012345672>`);
  });

  it('stays in the product name of warranty and staff cards', () => {
    expect(formatProductDisplayName(G, `${chosen} spo13m`)).toBe(`${chosen} spo13m`);
  });

  it('stays on a button or menu option built from the product name', () => {
    const [row] = normalizeMessagePresentation({
      components: [{ type: 1, components: [{ type: 2, style: 2, custom_id: 'x', label: `${chosen} spo13m` }] }],
    }, G).components;
    expect(row.components[0]).toMatchObject({
      label: 'spo13m', emoji: { id: '223456789012345671', name: 'cenar_spotify', animated: false },
    });
  });

  it.each([
    ['an outdated name', '<:spotify:223456789012345671>'],
    ['a deleted ID', '<:cenar_spotify:999999999999999999>'],
  ])('still uses the pack artwork for %s', (_, token) => {
    expect(sanitizeCustomEmojiText(G, `${token} gói`)).toBe(`${resolveLiveCustomEmoji(chosen, G)} gói`);
  });

  it('never sends an emoji Discord marks unavailable', () => {
    expect(sanitizeCustomEmojiText(G, '<:cenar_money:223456789012345673> gói')).not.toContain('223456789012345673');
  });
});
