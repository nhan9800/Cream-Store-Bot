import { rmSync } from 'node:fs';
import { MessageFlags, PermissionsBitField, PermissionFlagsBits } from 'discord.js';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

const filename = vi.hoisted(() => {
  const file = './data/warranty-button-' + process.pid + '-' + Date.now() + '.sqlite';
  Object.assign(process.env, { DATABASE_PATH: file, ENV_FILE: '.env.test-missing', ENCRYPTION_KEY: 'test-only' });
  return file;
});
import { db, initDatabase } from '../src/database/db.js';
import { registerInteractionHandler } from '../src/events/interactionCreate.js';
import { recordPaidOrderRefund } from '../src/services/paidOrderRefundService.js';

vi.mock('../src/services/ticketClosureService.js', async importOriginal => ({
  ...await importOriginal(), archiveTicketConversation: vi.fn().mockResolvedValue({ archived: true }),
}));

const listeners = new Map();
const guildId = '1282637033340403754';
const permissions = new PermissionsBitField(PermissionFlagsBits.ManageGuild);
const fetchChannel = vi.fn();
const fetchUser = vi.fn();

beforeAll(() => {
  initDatabase();
  db.prepare(`INSERT INTO tickets (id,ticket_code,guild_id,channel_id,customer_id,opened_by_id,ticket_type,related_order_code,status)
    VALUES (42,'TKT_123456',?,'channel','buyer','buyer','WARRANTY','CN_123456','OPEN')`).run(guildId);
  db.prepare(`INSERT INTO orders (order_code,guild_id,ticket_id,ticket_channel_id,customer_id,product_name,
    status,payment_status,amount_paid,total_amount,order_log_channel_id,created_by_id,warranty_completed_at)
    VALUES ('CN_123456',?,42,'channel','buyer','Gemini','WARRANTY_OPEN','PAID',100000,100000,'log','staff','2025-01-01')`).run(guildId);
  recordPaidOrderRefund(db, { orderCode: 'CN_123456', guildId, actorId: 'manager', action: 'REFUND_PENDING' });
  registerInteractionHandler({ on: (name, fn) => listeners.set(name, fn) }, new Map());
});
afterAll(() => {
  db.close();
  for (const ext of ['', '-wal', '-shm']) rmSync(filename + ext, { force: true });
});

async function clickButton(action, userId = 'staff-' + action) {
  const followUp = vi.fn().mockResolvedValue({});
  const editReply = vi.fn().mockResolvedValue({});
  const click = {
    customId: 'ytb:' + action + ':42', guildId, createdTimestamp: Date.now(),
    user: { id: userId }, memberPermissions: permissions,
    guild: { id: guildId, members: { fetch: async () => ({ permissions }) }, channels: { fetch: fetchChannel } },
    client: { users: { fetch: fetchUser } }, message: { components: [], embeds: [] },
    isAutocomplete: () => false, isModalSubmit: () => false, isChatInputCommand: () => false,
    isAnySelectMenu: () => false, isStringSelectMenu: () => false, isButton: () => true,
    deferUpdate: async () => { click.deferred = true; }, followUp, editReply, reply: vi.fn().mockResolvedValue({}),
  };
  await listeners.get('interactionCreate')(click);
  return { followUp, editReply };
}

it.each(['approve', 'reject'])('keeps %s private on a refund hold and sends no customer or log notices', async action => {
  const { followUp, editReply } = await clickButton(action);
  expect(followUp).toHaveBeenCalledTimes(1);
  expect(followUp.mock.calls[0][0]).toMatchObject({
    content: expect.stringContaining('chờ hoàn tiền'), flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] },
  });
  expect(fetchChannel).not.toHaveBeenCalled();
  expect(fetchUser).not.toHaveBeenCalled();
  expect(editReply).not.toHaveBeenCalled();
  expect(db.prepare('SELECT status FROM tickets WHERE id=42').get().status).toBe('OPEN');
  expect(db.prepare("SELECT status FROM orders WHERE order_code='CN_123456'").get().status).toBe('REFUND_PENDING');
});

it('allows approval once after a separate withdrawal, even on two simultaneous clicks', async () => {
  recordPaidOrderRefund(db, { orderCode: 'CN_123456', guildId, actorId: 'manager', action: 'WITHDRAW_REFUND' });
  fetchUser.mockResolvedValue(null);
  fetchChannel.mockResolvedValue(null);
  const results = await Promise.all([clickButton('approve', 'staff-a'), clickButton('approve', 'staff-b')]);
  expect(results.some(r => r.editReply.mock.calls.length)).toBe(true);
  expect(fetchUser).toHaveBeenCalledTimes(1);
  expect(db.prepare('SELECT status FROM tickets WHERE id=42').get().status).toBe('CLOSED');
  expect(db.prepare("SELECT status, warranty_count, amount_paid FROM orders WHERE order_code='CN_123456'").get())
    .toEqual({ status: 'COMPLETED', warranty_count: 1, amount_paid: 100000 });
});
