import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const dbPath = vi.hoisted(() => {
  const file = `./data/test-order-card-${process.pid}-${Date.now()}.sqlite`;
  process.env.ENV_FILE = '.env.test-order-card-not-present';
  process.env.DATABASE_PATH = file;
  return file;
});

import { db, initDatabase } from '../src/database/db.js';
import { createOrder, getOrderByCode } from '../src/services/orderService.js';
import { createTicket } from '../src/services/ticketService.js';
import { buildOrderActionComponents } from '../src/utils/embeds.js';
import {
  isOrderCreatedCard, sendOrderCreatedMessage, syncOrderCreatedMessage,
} from '../src/services/orderCreatedMessageService.js';

const guildId = 'guild-order-card';
const json = (list) => list.map((c) => (c.toJSON ? c.toJSON() : c));
let seq = 0;

function newOrder() {
  seq += 1;
  const orderCode = `CN_${810000 + seq}`;
  const ticket = createTicket({
    guildId, channelId: `ticket-${seq}`, customerId: '123456789012345678', openedById: 'staff',
    ticketType: 'ORDER', relatedOrderCode: orderCode,
  });
  return createOrder({
    orderCode, guildId, ticketId: ticket.id, ticketChannelId: 'ticket-1', customerId: '123456789012345678',
    productName: 'Gói cũ', quantity: 1, totalAmount: 100_000, durationMonths: 1,
    orderLogChannelId: 'log-1', createdById: 'staff',
  });
}

function discord() {
  const messages = new Map();
  const add = (components, author = 'bot') => {
    const m = { id: `m${messages.size + 1}`, author: { id: author }, components: json(components) };
    m.edit = vi.fn(async (p) => { m.components = json(p.components); m.payload = p; return m; });
    messages.set(m.id, m);
    return m;
  };
  const channel = {
    id: 'ticket-1', isTextBased: () => true,
    send: vi.fn(async (p) => add(p.components)),
    messages: { fetch: vi.fn(async (q) => {
      if (typeof q !== 'string') return new Map([...messages].reverse());
      if (messages.has(q)) return messages.get(q);
      throw Object.assign(new Error('Unknown Message'), { code: 10008 });
    }) },
  };
  const guild = { id: guildId, client: { user: { id: 'bot' } }, channels: { fetch: vi.fn(async () => channel) } };
  return { add, channel, guild, messages };
}

const cancelButton = (m) => m.components[1].components[0];
const update = (order, fields) => {
  for (const [k, v] of Object.entries(fields)) db.prepare(`UPDATE orders SET ${k}=? WHERE order_code=?`).run(v, order.order_code);
  return getOrderByCode(order.order_code);
};

describe('order card in the ticket', () => {
  let d;
  beforeAll(() => initDatabase());
  beforeEach(() => { d = discord(); });
  afterAll(() => {
    db.close();
    for (const s of ['', '-shm', '-wal']) fs.rmSync(path.resolve(dbPath + s), { force: true });
  });

  it('stores the message on send and redraws that same message after an edit', async () => {
    const order = newOrder();
    const queue = { type: 17, components: [{ type: 10, content: 'hàng chờ' }] };
    const sent = await sendOrderCreatedMessage({ ticketChannel: d.channel, order, orderChannelId: 'log-1', extraComponents: [queue] });
    const saved = getOrderByCode(order.order_code);
    expect(saved.order_created_message_id).toBe(sent.id);
    expect(saved.updated_at).toBe(order.updated_at);

    const result = await syncOrderCreatedMessage(d.guild, update(order, { product_name: 'Gói mới' }));
    expect(result).toEqual({ updated: true, messageId: sent.id });
    expect(JSON.stringify(sent.components)).toContain('Gói mới');
    expect(sent.components[2]).toEqual(queue);
    expect(sent.payload.allowedMentions).toEqual({ parse: [] });
    expect(d.channel.messages.fetch).toHaveBeenCalledTimes(1);
  });

  it('finds the card of an older order without touching look-alike messages', async () => {
    const order = newOrder();
    const card = await sendOrderCreatedMessage({ ticketChannel: d.channel, order, orderChannelId: 'log-1' });
    const embedMessage = d.add(buildOrderActionComponents(order.order_code));
    const foreign = d.add(card.components, 'someone-else');
    const result = await syncOrderCreatedMessage(d.guild, update(order, { order_created_message_id: null }));
    expect(result.messageId).toBe(card.id);
    expect(embedMessage.edit).not.toHaveBeenCalled();
    expect(foreign.edit).not.toHaveBeenCalled();
    expect(getOrderByCode(order.order_code).order_created_message_id).toBe(card.id);
    expect(isOrderCreatedCard(card, 'CN_000000', 'bot')).toBe(false);
  });

  it.each(['COMPLETED', 'CANCELLED', 'REFUND_PENDING', 'REFUNDED', 'WARRANTY_OPEN'])(
    'keeps cancel disabled when a %s order is edited', async (status) => {
      const order = newOrder();
      const card = await sendOrderCreatedMessage({ ticketChannel: d.channel, order, orderChannelId: 'log-1' });
      expect(cancelButton(card).disabled).toBe(false);
      await syncOrderCreatedMessage(d.guild, update(order, { status }));
      expect(cancelButton(card).disabled).toBe(true);
      expect(JSON.stringify(card.components)).not.toContain('phương thức thanh toán');
    },
  );

  it('stops asking a paid customer to choose a payment method', async () => {
    const order = newOrder();
    const card = await sendOrderCreatedMessage({ ticketChannel: d.channel, order, orderChannelId: 'log-1' });
    expect(JSON.stringify(card.components)).toContain('phương thức thanh toán');
    await syncOrderCreatedMessage(d.guild, update(order, { status: 'PROCESSING', payment_status: 'PAID' }));
    expect(JSON.stringify(card.components)).toContain('đã nhận thanh toán');
  });

  it('reports a missing card but surfaces real Discord failures', async () => {
    const order = newOrder();
    expect(await syncOrderCreatedMessage(d.guild, order)).toEqual({ updated: false, reason: 'order_card_not_found' });
    expect(await syncOrderCreatedMessage({ ...d.guild, id: 'other' }, order)).toEqual({ updated: false, reason: 'missing_ticket_reference' });
    d.guild.channels.fetch = vi.fn(async () => { throw Object.assign(new Error('Missing Access'), { code: 50001 }); });
    await expect(syncOrderCreatedMessage(d.guild, order)).rejects.toThrow('Missing Access');
  });
});
