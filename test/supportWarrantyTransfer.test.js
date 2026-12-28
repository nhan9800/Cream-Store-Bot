import fs from 'node:fs';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = await vi.hoisted(async () => {
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'support-warranty-'));
  Object.assign(process.env, {
    ENV_FILE: join(dir, 'missing'), DATABASE_PATH: join(dir, 'test-transfer.sqlite'),
    ENCRYPTION_KEY: 'fixture-only', SUPPORT_TO_WARRANTY_ENABLED: 'true',
  });
  return { dir, open: vi.fn(), archive: vi.fn(), delay: vi.fn() };
});
vi.mock('node:timers/promises', async original => ({ ...await original(), setTimeout: mocks.delay }));
vi.mock('../src/services/warrantyService.js', () => ({ openWarrantyTicket: mocks.open }));
vi.mock('../src/services/ticketClosureService.js', () => ({ archiveTicketConversation: mocks.archive }));

import { db, initDatabase } from '../src/database/db.js';
import { config } from '../src/config.js';
import { createTicket, getTicketById, getOpenWarrantyTicket, pauseTicketAi } from '../src/services/ticketService.js';
import { createOrder } from '../src/services/orderService.js';
import { handleAiSupportInteraction, triageSupportForm, triageWarrantyMessage } from '../src/services/aiSupportAutomationService.js';
import { resumeWarrantyTransfers } from '../src/services/supportWarrantyTransferService.js';
import { readSupportQuality } from '../src/services/supportQuality.js';
import { STORE_ONE_GUILD_ID as guildId } from '../src/utils/locale.js';

const owner = '111111111111111111';
const code = 'CN_100001';
const bot = { id: '222222222222222222', bot: true };
const targetId = '333333333333333333';
const sourceId = '444444444444444444';
const client = { user: bot, guilds: { cache: new Map() } };
const guild = { id: guildId, client, channels: { fetch: vi.fn() } };
let ticket, channel, target, prompt, messages, copied;
const row = () => db.prepare('SELECT * FROM support_warranty_transfers WHERE source_ticket_id=?').get(ticket.id);
const json = () => JSON.stringify(prompt.payload.components);
const text = (content, author = owner) => ({ id: String(messages.size + 1), content, author: { id: author }, attachments: new Map() });
function order(orderCode = code, customerId = owner, server = guildId) {
  createOrder({ guildId: server, ticketId: ticket.id, ticketChannelId: channel.id, customerId, productName: 'Gói thử nghiệm',
    quantity: 1, totalAmount: 50000, orderLogChannelId: 'log', createdById: 'staff', orderCode });
  db.prepare(`UPDATE orders SET status='COMPLETED',paid_at='2026-12-01 01:00:00',amount_paid=45000,
    completed_at=?,warranty_text='Bảo hành 12 giờ' WHERE order_code=?`).run(new Date().toISOString(), orderCode);
}
function source(type = 'SUPPORT') {
  return createTicket({ guildId, channelId: sourceId, customerId: owner, openedById: owner, ticketType: type });
}
function warranty() {
  return createTicket({ guildId, channelId: targetId, customerId: owner, openedById: owner,
    ticketType: 'WARRANTY', relatedOrderCode: code });
}
async function chat(content = 'Netflix mất premium từ hôm qua ' + code) {
  const m = text(content);
  messages.set(m.id, m);
  return triageWarrantyMessage({ ...m, channel, guildId, guild, client }, ticket);
}
async function click(action = 'confirm:' + code, overrides = {}) {
  const i = {
    customId: `ai:support:transfer:${ticket.id}:${action}`, inGuild: () => true,
    channel, channelId: sourceId, guild, guildId, client, message: prompt, user: { id: owner },
    isButton: () => action !== 'select', isStringSelectMenu: () => action === 'select', values: [code],
    update: prompt.edit, reply: vi.fn(), deferUpdate: vi.fn(), deferReply: vi.fn(), editReply: vi.fn(), ...overrides,
  };
  await handleAiSupportInteraction(i);
  return i;
}
function attachment() {
  const m = text('@everyone');
  m.attachments.set('1', { id: '1', size: 3, name: 'a.png', url: 'https://cdn.discordapp.com/attachments/1/2/a.png' });
  messages.set(m.id, m);
}
beforeAll(() => initDatabase());
afterAll(() => {
  db.close();
  fs.rmSync(mocks.dir, { recursive: true, force: true });
});
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('fetch', vi.fn(async () => new Response('abc')));
  config.supportToWarrantyEnabled = true;
  db.exec('BEGIN');
  messages = new Map();
  copied = new Map();
  client.guilds.cache.set(guildId, guild);
  prompt = { id: 'prompt', author: bot, edit: vi.fn(async payload => {
    prompt.payload = payload;
    return prompt;
  }) };
  channel = {
    id: sourceId, client, guildId, guild, isTextBased: () => true, delete: vi.fn(),
    send: vi.fn(async payload => {
      prompt.payload = payload;
      messages.set(prompt.id, prompt);
      return prompt;
    }),
    messages: { edit: vi.fn((id, payload) => prompt.edit(payload)),
      fetch: vi.fn(async options => options.message ? messages.get(options.message) : new Map([...messages].reverse())) },
  };
  target = { id: targetId, guildId, client, isTextBased: () => true,
    messages: { fetch: vi.fn(async () => copied) },
    send: vi.fn(async payload => {
      const sent = { id: String(copied.size + 1), author: bot, components: payload.components.map(c => c.toJSON()),
        attachments: new Map(payload.files?.map(file => [file.name, { size: file.attachment.length }])) };
      copied.set(sent.id, sent);
      return sent;
    }) };
  guild.channels.fetch.mockImplementation(async id => id === sourceId ? channel : id === targetId ? target : null);
  mocks.open.mockImplementation(async () => {
    const existing = getOpenWarrantyTicket(guildId, owner, code);
    return { ticket: existing || warranty(), reused: Boolean(existing), channel: target };
  });
  mocks.archive.mockImplementation(async ({ minimumCreatedAt }) => ({
    archived: true, reused: false, transcriptResult: { archiveId: 42, savedToDisk: true, partial: false },
    transcript: { id: 42, ticketId: ticket.id, createdAt: minimumCreatedAt, messageCount: messages.size, partial: false },
  }));
  ticket = source();
});
afterEach(() => {
  db.exec('ROLLBACK');
  vi.unstubAllGlobals();
});

describe('support to warranty', () => {
  it('recognizes a form and edits one message in place, with up to five owned orders', async () => {
    for (let n = 1; n <= 7; n++) order('CN_10000' + n);
    order('CN_900001', 'other');
    order('CN_900002', owner, 'other');
    await triageSupportForm(channel, ticket, { topic: 'Bảo hành', issue: 'Không đăng nhập được', code });
    expect(json()).toContain('Đúng đơn này, mở bảo hành');
    expect(json()).toContain('08:00');
    expect(json()).toContain('45.000');
    expect(json()).toContain('Hạn bảo hành');
    await click('choose');
    const options = prompt.payload.components[0].toJSON().components[1].components[0].options;
    expect(options).toHaveLength(5);
    expect(options[0].value).toBe(code);
    expect(json()).not.toContain('CN_9');
    await chat('Netflix bị lỗi');
    await click('select');
    expect(row().order_code).toBe(code);
    expect(channel.send).toHaveBeenCalledOnce();
    expect(mocks.open).not.toHaveBeenCalled();
  });
  it('uses a description alone and preserves the customer issue and time', async () => {
    order();
    await triageSupportForm(channel, ticket, { topic: 'Tài khoản', issue: 'Mất premium từ 8h hôm nay', code });
    await click();
    expect(mocks.open.mock.calls[0][0].formData).toMatchObject({ issue: expect.stringContaining('Mất premium'), issueSince: '8h hôm nay' });
  });
  it('does not guess a missing order or open the only match before selection', async () => {
    await chat();
    expect(json()).toContain('chưa tìm thấy');
    order();
    await chat('Netflix bị lỗi');
    expect(json()).toContain(':select');
    expect(row().order_code).toBeNull();
    expect(mocks.open).not.toHaveBeenCalled();
  });
  it('does not prompt for policy, pre-purchase questions or staff takeover', async () => {
    await chat('Chính sách bảo hành thế nào?');
    await chat('Mình chưa mua, hỏi bảo hành');
    await triageSupportForm(channel, ticket, { topic: 'Bảo hành', issue: 'Có bảo hành bao lâu?' });
    pauseTicketAi(ticket.id);
    await chat();
    await triageSupportForm(channel, ticket, { topic: 'Hỗ trợ', issue: 'Mất premium' });
    expect(channel.send).not.toHaveBeenCalled();
  });
  it('persists refusal', async () => {
    order();
    await chat();
    await click('decline');
    await chat();
    await click();
    expect(row().status).toBe('DECLINED');
    expect(channel.send).toHaveBeenCalledOnce();
    expect(mocks.open).not.toHaveBeenCalled();
  });
  it('accepts a code-only reply to an existing question and lets the owner change an expired order', async () => {
    order();
    order('CN_100002');
    await chat('Netflix bị lỗi từ hôm qua');
    await chat(code);
    expect(row().order_code).toBe(code);
    expect(row().issue).toContain('Netflix');
    db.prepare("UPDATE orders SET warranty_text='Không bảo hành' WHERE order_code=?").run(code);
    await click();
    await click('choose');
    await click('select', { values: ['CN_100002'] });
    await click('confirm:' + code);
    expect(row()).toMatchObject({ status: 'ASKED', order_code: 'CN_100002', confirmed_at: null });
    expect(mocks.open).not.toHaveBeenCalled();
  });
  it.each(["status='CLOSED'", "ticket_type='ORDER'", "channel_id='other'", "customer_id='other'"])(
    'does not rely on the original source when %s', async change => {
      order();
      await chat();
      db.prepare('UPDATE tickets SET ' + change + ' WHERE id=?').run(ticket.id);
      await click();
      expect(mocks.open).not.toHaveBeenCalled();
      expect(channel.delete).not.toHaveBeenCalled();
    });
  it.each([{ user: { id: 'stranger' } }, { guildId: 'other' }, { channelId: 'other' },
    { message: { id: 'copy', author: bot } }, { customId: 'ai:support:transfer:1:confirm:CN_999999' }])
    ('rejects a mismatched interaction %o', async overrides => {
      order();
      await chat();
      await click(undefined, overrides);
      expect(row().status).toBe('ASKED');
      expect(mocks.open).not.toHaveBeenCalled();
    });
  it.each(["customer_id='other'", "guild_id='other'", "status='PROCESSING'", "warranty_text=NULL, expiry_at='2020-01-31 00:00:00'",
    "warranty_text='Không bảo hành'", "completed_at='2020-01-01 00:00:00'"])('revalidates %s at approval', async change => {
    order();
    await chat();
    db.prepare('UPDATE orders SET ' + change + ' WHERE order_code=?').run(code);
    await click();
    expect(row().status).toBe('FAILED');
    expect(json()).toContain('nhân viên');
    expect(mocks.open).not.toHaveBeenCalled();
    expect(channel.delete).not.toHaveBeenCalled();
  });
  it.each(['warranty_text=NULL', "warranty_text=NULL, expiry_at='2099-01-31 00:00:00'", "warranty_text='Xem điều khoản của gói'",
    "status='WARRANTY_OPEN', completed_at='2020-01-01 00:00:00'"])('opens the claim and leaves an unclear term to staff: %s', async change => {
    order();
    db.prepare('UPDATE orders SET ' + change + ' WHERE order_code=?').run(code);
    await chat();
    if (change.startsWith('warranty_text')) expect(json()).toContain('nhân viên sẽ kiểm tra trong ticket bảo hành');
    await click();
    expect(row().status).toBe('DONE');
    expect(mocks.open).toHaveBeenCalledTimes(1);
  });
  it('claims once, reuses an open warranty, uploads bytes, and counts one request', async () => {
    order();
    const existing = warranty();
    await chat();
    attachment();
    await Promise.all([click(), click()]);
    expect(row()).toMatchObject({ status: 'DONE', target_ticket_id: existing.id, transcript_id: 42 });
    expect(mocks.open).toHaveBeenCalledOnce();
    expect(channel.delete).toHaveBeenCalledOnce();
    expect(getTicketById(ticket.id).status).toBe('CLOSED');
    expect(mocks.archive.mock.calls[0][0].minimumCreatedAt).toBeTruthy();
    expect(mocks.delay).toHaveBeenCalledWith(3500);
    expect(target.send.mock.calls.at(-1)[0].files[0].attachment).toEqual(Buffer.from('abc'));
    for (const [payload] of target.send.mock.calls) {
      expect(payload.allowedMentions).toEqual({ parse: [] });
      expect(JSON.stringify(payload)).not.toContain('@everyone');
    }
    expect(readSupportQuality(db, guildId, 7, Date.now() + 1000).totals).toMatchObject({ requests: 1, closedSilent: 0 });
  });
  it('keeps the channel on upload failure, then retries only missing parts', async () => {
    order();
    await chat();
    attachment();
    fetch.mockResolvedValueOnce(new Response('', { status: 403 }));
    await click();
    expect(row().status).toBe('FAILED');
    expect(channel.delete).not.toHaveBeenCalled();
    expect(json()).toContain(targetId);
    const count = copied.size;
    await click();
    expect(row().status).toBe('DONE');
    expect(mocks.open).toHaveBeenCalledOnce();
    expect(copied.size).toBe(count + 1);
  });
  it('reconciles a file already accepted by Discord before a lost acknowledgement', async () => {
    order();
    await chat();
    attachment();
    const send = target.send.getMockImplementation();
    let interrupted = false;
    target.send.mockImplementation(async payload => {
      const posted = await send(payload);
      if (payload.files && !interrupted) {
        interrupted = true;
        throw new Error('fixture lost response');
      }
      return posted;
    });
    await click();
    expect(row().pending).toContain('file:');
    const count = copied.size;
    await click();
    expect(row().status).toBe('DONE');
    expect(copied.size).toBe(count);
    expect(fetch).toHaveBeenCalledOnce();
  });
  it('does not delete if the warranty channel is missing', async () => {
    order();
    await chat();
    guild.channels.fetch.mockImplementation(async id => id === sourceId ? channel : null);
    await click();
    expect(row().status).toBe('FAILED');
    expect(channel.delete).not.toHaveBeenCalled();
    expect(mocks.archive).not.toHaveBeenCalled();
  });
  it('keeps an open source after a Discord deletion error and retries without duplicate sends', async () => {
    order();
    await chat();
    channel.delete.mockRejectedValueOnce(new Error('fixture'));
    await click();
    expect(getTicketById(ticket.id).status).toBe('OPEN');
    expect(row().status).toBe('FAILED');
    const count = copied.size;
    await click();
    expect(row().status).toBe('DONE');
    expect(copied.size).toBe(count);
  });
  it.each([{ partial: true }, { messageCount: 0 }, { createdAt: '2020-01-01' }])('keeps the channel for bad archive %o', async bad => {
    order();
    await chat();
    const good = mocks.archive.getMockImplementation();
    mocks.archive.mockImplementationOnce(async options => {
      const result = await good(options);
      Object.assign(result.transcript, bad);
      return result;
    });
    await click();
    expect(row().status).toBe('FAILED');
    expect(getTicketById(ticket.id).status).toBe('OPEN');
    expect(channel.delete).not.toHaveBeenCalled();
    const count = copied.size;
    await click();
    expect(row().status).toBe('DONE');
    expect(copied.size).toBe(count);
  });
  it('resumes a persisted confirmation with an expired lease and a known destination', async () => {
    order();
    await chat();
    const existing = warranty();
    db.prepare(`UPDATE support_warranty_transfers SET status='CONFIRMED', confirmed_at=created_at,
      target_ticket_id=?,target_channel_id=?,worker='old',lease_until=1 WHERE source_ticket_id=?`)
      .run(existing.id, targetId, ticket.id);
    await resumeWarrantyTransfers(client);
    expect(row().status).toBe('DONE');
    expect(mocks.open).not.toHaveBeenCalled();
    expect(channel.delete).toHaveBeenCalledOnce();
  });
  it('finishes a crash after deletion without reopening the missing source', async () => {
    order();
    await chat();
    const existing = warranty();
    db.prepare("UPDATE tickets SET status='CLOSED', closed_by_id=? WHERE id=?").run(bot.id, ticket.id);
    db.prepare(`UPDATE support_warranty_transfers SET status='CONFIRMED', confirmed_at=created_at,
      target_ticket_id=?,target_channel_id=?,transcript_id=42,source_snapshot='fixture' WHERE source_ticket_id=?`)
      .run(existing.id, targetId, ticket.id);
    guild.channels.fetch.mockRejectedValueOnce(Object.assign(new Error('unknown channel'), { code: 10003 }));
    await resumeWarrantyTransfers(client);
    expect(row().status).toBe('DONE');
    expect(getTicketById(ticket.id).status).toBe('CLOSED');
    expect(mocks.open).not.toHaveBeenCalled();
    expect(channel.delete).not.toHaveBeenCalled();
  });
  it('reopens on late messages and retries without duplicating earlier content', async () => {
    order();
    await chat();
    mocks.delay.mockImplementationOnce(async () => { const m = text('thêm thông tin'); messages.set(m.id, m); });
    await click();
    expect(getTicketById(ticket.id).status).toBe('OPEN');
    expect(channel.delete).not.toHaveBeenCalled();
    const count = copied.size;
    await click();
    expect(copied.size).toBe(count + 1);
    expect(row().status).toBe('DONE');
  });
  it('requires confirmation from legacy menus and leaves other ticket types intact', async () => {
    db.prepare("UPDATE tickets SET ticket_type='ORDER' WHERE id=?").run(ticket.id);
    ticket = getTicketById(ticket.id);
    order();
    await click('select', { customId: 'ai:support:warranty_select:' + ticket.id });
    expect(mocks.open).not.toHaveBeenCalled();
    expect(json()).toContain('Đúng đơn này');
    await click();
    expect(row().status).toBe('DONE');
    expect(getTicketById(ticket.id).status).toBe('OPEN');
    expect(mocks.archive).not.toHaveBeenCalled();
    expect(channel.delete).not.toHaveBeenCalled();
  });
  it('uses the old route when disabled and ignores new form triggers', async () => {
    config.supportToWarrantyEnabled = false;
    order();
    await triageSupportForm(channel, ticket, { topic: 'Bảo hành', issue: 'Mất premium', code });
    expect(channel.send).not.toHaveBeenCalled();
    await chat();
    expect(mocks.open).toHaveBeenCalledOnce();
    expect(row()).toBeUndefined();
    expect(channel.delete).not.toHaveBeenCalled();
  });
});
