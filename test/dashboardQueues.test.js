import fs from 'node:fs';
import { MessageFlags, PermissionsBitField, PermissionFlagsBits } from 'discord.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const filename = vi.hoisted(() => {
  const path = `./data/test-dashboard-${process.pid}-${Date.now()}.sqlite`;
  Object.assign(process.env, { ENV_FILE: '.env.dashboard-test-not-present', DATABASE_PATH: path, ENCRYPTION_KEY: 'dashboard-test' });
  return path;
});
import { db, initDatabase } from '../src/database/db.js';
import { ensureRefundLedger } from '../src/services/refundLedgerService.js';
import { readDashboardQueues } from '../src/services/dashboardQueues.js';
import { execute, handleQueueButton } from '../src/commands/dashboard.js';
import { registerInteractionHandler } from '../src/events/interactionCreate.js';
import { normalizeDiscordV2Layout, countDiscordComponents } from '../src/utils/discordLayout.js';

const guildId = '1282637033340403754';
const bot = { id: '123456789123456781' };
const user = { id: '123456789123456782' };
const now = Date.parse('2026-12-17T05:00:00Z');
const read = (view, page = 0) => readDashboardQueues(db, { guildId, view, page, now });
const channel = '123456789123456783';

beforeAll(() => {
  initDatabase();
  ensureRefundLedger(db);
  const ticket = db.prepare(`INSERT INTO tickets (id,ticket_code,guild_id,channel_id,customer_id,
    opened_by_id,ticket_type,created_at,last_activity_at,status,related_order_code,ticket_subject)
    VALUES (?,?,?,?, 'buyer','buyer',?,?,?,?,?,'secret subject')`);
  ticket.run(1,'T_1',guildId,channel,'ORDER','2026-12-11',null,'OPEN',null);
  ticket.run(2,'T_2',guildId,'123456789123456784','WARRANTY','2026-12-16 05:00:00','2026-12-17T04:55:00Z','OPEN','CN_1');
  ticket.run(3,'T_3',guildId,'web-9','SUPPORT','2026-12-16T12:00:01+07:00',null,'OPEN',null);
  ticket.run(4,'T_4',guildId,'123456789123456785','SUPPORT','2026-12-10',null,'CLOSED',null);
  ticket.run(5,'T_5','other','123456789123456786','SUPPORT','2026-12-10',null,'OPEN',null);
  const order = db.prepare(`INSERT INTO orders (order_code,guild_id,ticket_id,ticket_channel_id,customer_id,
    product_name,order_log_channel_id,created_by_id,paid_at,status,payment_status,fulfillment_mode,
    claimed_by_id,credential_password,created_at) VALUES (?,?,1,?,?,'Premium','log','staff',?,?,?,?,?,'secret password','2026-12-16 07:00:00')`);
  for (let i=1; i<=7; i++) order.run('CN_'+i,guildId,channel,i===2?'different':'buyer',
    i===7 ? null : '2026-12-16 05:00:00','PROCESSING','PAID',i===1?'SUPPLIER':'MANUAL',i===2?'staff':null);
  for (const [state,payment,store] of [['PROCESSING','UNPAID',guildId],['CANCELLED','PAID',guildId],
    ['COMPLETED','PAID',guildId],['PROCESSING','PAID','other'],['REFUND_PENDING','PAID',guildId]]) {
    order.run('X_'+state+store,store,channel,'buyer','2026-12-01',state,payment,'MANUAL',null);
  }
  const flag = db.prepare('INSERT INTO customer_flags (guild_id,customer_id,is_blacklisted) VALUES (?,?,?)');
  for (let i = 0; i < 101; i++) flag.run(guildId, String(i), 1);
  flag.run('other', '101', 1);
  flag.run(guildId, '102', 0);
  db.pragma('query_only=ON');
});
afterAll(() => {
  db.close();
  for (const ext of ['', '-wal', '-shm']) fs.rmSync(filename + ext, { force: true });
});

function interaction(customId) {
  return { guildId, user, customId, client: { user: bot }, memberPermissions: new PermissionsBitField(PermissionFlagsBits.ManageGuild),
    message: { flags: { has: flag => flag === MessageFlags.Ephemeral }, author: bot }, reply: vi.fn(), update: vi.fn() };
}
function inspect(payload) {
  const json = normalizeDiscordV2Layout(payload).components.map(c => c.toJSON?.() ?? c);
  expect(countDiscordComponents(json)).toBeLessThanOrEqual(40);
  const buttons = json.flatMap(row => row.components ?? []).filter(c => c.custom_id);
  expect(new Set(buttons.map(b=>b.custom_id)).size).toBe(buttons.length);
  expect(payload.allowedMentions).toEqual({ parse: [] });
  const text = json[0].components.map(item => item.content || '').join('\n');
  expect(text.length).toBeLessThanOrEqual(4000);
  expect(text).not.toMatch(/secret|buyer|different|T_4|T_5/);
  return { text, id: label => buttons.find(b => b.label === label && !b.disabled)?.custom_id };
}

describe('private dashboard', () => {
  it('isolates guilds, counts all pages, treats 24h inclusively and matches channels to the buyer', () => {
    const report = read('paid');
    expect(report.totals).toEqual({ paid: { count: 7, aged: 6 }, warranty: { count: 1, aged: 1 }, support: { count: 1, aged: 0 } });
    expect(report.rows).toHaveLength(6);
    expect(report.rows[0]).toMatchObject({ code:'CN_1', channel, autoBuy:1 });
    expect(report.rows[1]).toMatchObject({ code:'CN_2', claimed:1, channel:null });
    expect(JSON.stringify(report)).not.toMatch(/secret|buyer|different/);
    expect(read('warranty').rows[0].related).toBe('CN_1');
    expect(read('support').rows[0].code).toBe('T_3');
  });
  it('clamps the page after the queue shrinks and rejects unsupported queries', () => {
    const last = read('paid', 999);
    expect(last.page).toBe(1);
    expect(last.rows.map(x => x.code)).toEqual(['CN_7']);
    expect(last.rows[0].paymentTime).toBe(0);
    expect(() => read('constructor')).toThrow();
    expect(() => read('support', -1)).toThrow();
  });
  it('opens privately and navigates the same card through all queues', async () => {
    const slash = interaction();
    await execute(slash);
    const first = slash.reply.mock.calls[0][0];
    expect(first.flags).toBe(MessageFlags.Ephemeral | MessageFlags.IsComponentsV2);
    let panel = inspect(first);
    expect(panel.text).toContain('Việc cần theo dõi');
    expect(panel.text).toContain('101');
    for (const [label, expected] of [['Đã thanh toán','AutoBuy'],['Tiếp','Mốc ước tính'],['Làm mới','CN_7'],
      ['Trước',channel],['Bảo hành','CN_1'],['Hỗ trợ','Trên web'],['Tổng quan','Doanh thu']]) {
      const click = interaction(panel.id(label));
      await handleQueueButton(click);
      expect(click.reply).not.toHaveBeenCalled();
      panel = inspect(click.update.mock.calls[0][0]);
      expect(panel.text).toContain(expected);
    }
  });
  it('routes refresh through the Discord handler and clears the old queue when the ticket closes', async () => {
    const listeners = new Map();
    registerInteractionHandler({ on: (key, fn) => listeners.set(key, fn) }, new Map([['dashboard', { handleQueueButton }]]));
    const show = interaction(`staff-queue:${guildId}:${user.id}:support:0`);
    await handleQueueButton(show);
    const refresh = inspect(show.update.mock.calls[0][0]).id('Làm mới');
    db.pragma('query_only=OFF');
    db.exec("UPDATE tickets SET status='CLOSED' WHERE id=3");
    db.pragma('query_only=ON');
    try {
      const click = Object.assign(interaction(refresh), { isButton: () => true, isAutocomplete: () => false });
      const update = click.update;
      await listeners.get('interactionCreate')(click);
      expect(update).toHaveBeenCalledTimes(1);
      const panel = inspect(update.mock.calls[0][0]);
      expect(panel.text).toContain('Không còn mục');
      expect(panel.text).not.toContain('T_3');
    } finally {
      db.pragma('query_only=OFF');
      db.exec("UPDATE tickets SET status='OPEN' WHERE id=3");
      db.pragma('query_only=ON');
    }
  });
  it('blocks a missing permission on open, revoked permission, swapped user/guild, non-private or foreign card and forged action', async () => {
    const denied = interaction();
    denied.memberPermissions = null;
    await execute(denied);
    expect(denied.reply.mock.calls[0][0].components).toBeUndefined();
    for (const change of [{ user:bot }, { guildId:'other' }, { memberPermissions:new PermissionsBitField() },
      { message:{ author:bot } }, { message:{ author:user, flags:{ has:()=>true } } }, { customId:'staff-queue:bad' }]) {
      const click = Object.assign(interaction(`staff-queue:${guildId}:${user.id}:paid:0`),change);
      await handleQueueButton(click);
      expect(click.update).not.toHaveBeenCalled();
      expect(click.reply).toHaveBeenCalledWith(expect.objectContaining({ flags:MessageFlags.Ephemeral }));
    }
  });
});
