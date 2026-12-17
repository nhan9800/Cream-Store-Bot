import fs from 'node:fs';
import { Collection, MessageFlags, PermissionsBitField, PermissionFlagsBits } from 'discord.js';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

const filename = vi.hoisted(() => {
  const path = `./data/test-member-care-${process.pid}-${Date.now()}.sqlite`;
  Object.assign(process.env, { ENV_FILE: '.env.member-test-not-present', DATABASE_PATH: path, ENCRYPTION_KEY: 'member-test' });
  return path;
});
import { db, initDatabase } from '../src/database/db.js';
import { ensureRefundLedger } from '../src/services/refundLedgerService.js';
import { upsertGuildConfig } from '../src/services/guildConfigService.js';
import { createTicket, closeTicket, reopenTicket } from '../src/services/ticketService.js';
import { readSupportQuality, recordSupportMessage } from '../src/services/supportQuality.js';
import { memberProgress, memberOrders } from '../src/services/memberCare.js';
import * as cenar from '../src/commands/cenar.js';
import { handleQueueButton } from '../src/commands/dashboard.js';
import { registerInteractionHandler } from '../src/events/interactionCreate.js';
import { countDiscordComponents, normalizeDiscordV2Layout } from '../src/utils/discordLayout.js';
import { storefrontComponentEmoji } from '../src/utils/storefrontEmoji.js';

const guildId = '1282637033340403754';
const user = { id:'123456789123456701' };
const bot = { id:'123456789123456702' };
const staff = '123456789123456703';
const channel = '123456789123456704';
const panel = '123456789123456705';
const other = '123456789123456706';
const hidden = '123456789123456707';
const custom = new Collection();
const channels = new Collection([channel, panel, hidden].map(id => [id, {
  id, name: id === panel ? 'xác-minh' : 'ticket',
  permissionsFor: () => new PermissionsBitField(id === hidden ? 0n : PermissionFlagsBits.ViewChannel),
}]));
const guild = { id:guildId, channels:{ cache:channels }, roles:{ cache:new Collection() }, emojis:{ cache: custom } };
const original = global.discordClient;
const care = 'care:' + user.id + ':';
const report = `staff-queue:${guildId}:${user.id}:quality:`;
function interaction(customId) {
  return { guildId, guild, user, customId, member:{ roles:{ cache:new Collection() } }, client:{ user: bot },
    memberPermissions: new PermissionsBitField(PermissionFlagsBits.ManageGuild),
    message: { flags: { has: f => f === MessageFlags.Ephemeral }, author:bot },
    isButton:()=>true, isAutocomplete:()=>false, isModalSubmit:()=>false,
    showModal:vi.fn(), update:vi.fn(), reply:vi.fn() };
}

beforeAll(() => {
  initDatabase();
  ensureRefundLedger(db);
  upsertGuildConfig({ guild_id:guildId, ticket_panel_channel_id:panel, ticket_category_id:other,
    order_log_channel_id:other, feedback_channel_id:other });
  for (const key of ('home search gift star sparkles diamond crown ticket_open book num1 num2 num3 num4 shield money verified ' +
    'trophy wallet gold celebrate created history scan next empty receipt info tracking checkout support clock received staff feedback refresh').split(' ')) {
    const e = storefrontComponentEmoji(key);
    custom.set(e.id,e);
  }
  global.discordClient = { guilds:{ cache:new Collection([[guildId,guild]]) } };
  const ticket = createTicket({ guildId, channelId:channel, customerId:user.id, openedById:user.id });
  createTicket({ guildId, channelId:hidden, customerId:user.id, openedById:staff, ticketType:'SUPPORT' });
  const insert = db.prepare(`INSERT INTO orders (order_code,guild_id,customer_id,ticket_id,ticket_channel_id,
    product_name,order_log_channel_id,created_by_id,credential_password,status,payment_status,total_amount,amount_paid)
    VALUES (?,?,?,?,?,'Premium <@everyone>','log','staff','secret',?,'PAID',?,?)`);
  const add = (code, amount, state='COMPLETED', who=user.id, store=guildId, paid=amount) =>
    insert.run(code,store,who,ticket.id,channel,state,amount,paid);
  add('CN_001234',1000000);
  add('CN_001235',9000000,'CANCELLED');
  add('CN_001236',9000000,'REFUNDED');
  add('CN_001237',9000000,'PROCESSING',user.id,guildId,2000);
  add('CR_001238',100000);
  add('CN_001239',9000000,'COMPLETED',staff);
  add('CN_001240',9000000,'COMPLETED',user.id,other);
});
afterAll(() => {
  global.discordClient = original;
  db.close();
  for (const ext of ['', '-wal', '-shm']) fs.rmSync(filename+ext, { force:true });
});

function inspect(payload) {
  expect(payload.allowedMentions).toEqual({parse:[]});
  const json = normalizeDiscordV2Layout(payload).components.map(c => c.toJSON?.() ?? c);
  expect(countDiscordComponents(json)).toBeLessThanOrEqual(40);
  const buttons = json.flatMap(row => row.components || []).filter(b=>b.type === 2);
  const ids = buttons.map(b=>b.custom_id).filter(Boolean);
  expect(new Set(ids).size).toBe(ids.length);
  for (const b of buttons) expect(custom.has(b.emoji?.id), b.label).toBe(true);
  const text = json[0].components.map(c=>c.content || '').join('\n');
  expect(text.length).toBeLessThanOrEqual(4000);
  expect(text).toMatch(/<a?:cenar_ui27_/);
  expect(text).not.toMatch(/secret|@everyone|CN_001239|CN_001240|\p{Extended_Pictographic}/u);
  return { text, ids };
}

it('opens a private guide, reuses ticket intake, hides inaccessible channels and never opens a ticket on its own', async () => {
  const i = interaction('care:start');
  i.message.flags.has = () => false;
  const changes = () => db.prepare('SELECT total_changes() AS n').get().n;
  const before = changes();
  await cenar.handleMemberCare(i);
  const payload = i.reply.mock.calls[0][0];
  expect(payload.flags & MessageFlags.Ephemeral).toBeTruthy();
  const home = inspect(payload);
  expect(home.ids).toContain('ticket:intake:open:order');
  expect(home.text).toContain(channel);
  expect(home.text).not.toContain(hidden);
  expect(changes()).toBe(before);
  const restricted = interaction();
  restricted.guild = { ...guild, channels:{ cache:new Collection() } };
  expect(inspect(cenar.memberPanel(restricted)).ids.some(id=>id.startsWith('ticket:'))).toBe(false);
});

it('uses existing tiers and points with no mutation, ignoring foreign, refunded, cancelled and partially paid orders', () => {
  db.pragma('query_only=ON');
  try {
    expect(memberProgress(guildId,user.id)).toMatchObject({ totalSpent:1100000, points:0, current:{key:'vip'}, remaining:1900000 });
    expect(memberProgress(guildId,staff).next).toBeNull();
    expect(memberProgress(guildId,other).current.key).toBe('explorer');
    expect(inspect(cenar.memberPanel(interaction(),'vip')).text).toContain('1.900.000đ');
    expect(inspect(cenar.memberPanel(interaction(),'tiers')).text).toContain('Cenar Sovereign');
  } finally { db.pragma('query_only=OFF'); }
});

it('paginates, normalizes exact codes and never reveals another account or store', () => {
  const read = code => memberOrders(guildId,user.id,{code}).rows;
  expect(memberOrders(guildId,user.id)).toMatchObject({count:5,pages:2});
  expect(memberOrders(guildId,user.id,{page:1}).rows).toHaveLength(1);
  expect(inspect(cenar.memberPanel(interaction(),'orders')).ids).toContain(care+'orders:1');
  expect(read(' cr-001238 ')[0].code).toBe('CR_001238');
  for (const value of ['CN_001239','cn001240','', 'CN_%',"' or 1=1"]) expect(read(value)).toEqual([]);
  expect(()=>memberOrders(other,user.id)).toThrow('INVALID_MEMBER_CONTEXT');
});

it('routes the private order modal and refuses another member, guild, public message or wrong author', async () => {
  const listeners = new Map();
  registerInteractionHandler({on:(name,fn)=>listeners.set(name,fn)},new Map([['cenar',cenar]]));
  const find = interaction(care+'find');
  const showModal = find.showModal;
  await listeners.get('interactionCreate')(find);
  const modal = showModal.mock.calls[0][0];
  const id = (modal.toJSON?.() ?? modal).custom_id;
  expect(id).toBe(care+'lookup');
  const submit = Object.assign(interaction(id), {isButton:()=>false,isModalSubmit:()=>true,isFromMessage:()=>true,
    fields:{getTextInputValue:()=>'cn001234'}});
  const update = submit.update;
  await listeners.get('interactionCreate')(submit);
  expect(inspect(update.mock.calls[0][0]).text).toContain('CN_001234');
  for (const patch of [{user:bot},{guildId:other},{message:{author:bot}},{message:{author:user,flags:{has:()=>true}}}]) {
    const i = Object.assign(interaction(care+'vip'),patch);
    await cenar.handleMemberCare(i);
    expect(i.update).not.toHaveBeenCalled();
    expect(i.reply.mock.calls[0][0].flags).toBe(MessageFlags.Ephemeral);
  }
});

it('measures only human responses to requests, keeps the oldest wait and separates follow-ups and reopen', () => {
  const ticket = createTicket({guildId,channelId:other,customerId:user.id,openedById:user.id,ticketType:'WARRANTY'});
  const start = Date.parse(ticket.created_at);
  const read = () => readSupportQuality(db,guildId,7,start+90000);
  const send = (id,at,more={}) => recordSupportMessage(db,ticket,{guildId,channel:{id:other},author:{id},
    createdTimestamp:start+at,content:'do not retain',...more},id===staff);
  send(user.id,500);
  send(staff,700,{author:{id:staff,bot:true}});
  send(staff,800,{webhookId:other});
  send(staff,900,{content:''});
  send(bot.id,1100);
  expect(read().waiting).toEqual([{channel:other,total:1,since:start}]);
  send(staff,60000);
  send(user.id,1000);
  expect(read().waiting).toEqual([]);
  send(user.id,61000,{content:'',attachments:{size:1}});
  expect(read().waiting[0].since).toBe(start+61000);
  expect(read().staff).toEqual([{staff,replies:1,mean:60000}]);
  closeTicket(ticket.id,staff);
  expect(read().waiting).toEqual([]);
  reopenTicket(ticket.id);
  expect(read().waiting).toEqual([]);
  expect(read().totals).toMatchObject({requests:1,replies:1,mean:60000});
  expect(()=>readSupportQuality(db,other,7)).toThrow();
});

it('separates closed requests with no staff reply, excludes web intake and counts only actual order reviews', () => {
  const open = (channelId,supportSource) => createTicket({
    guildId, channelId, customerId:user.id, openedById:user.id, ticketType:'SUPPORT', supportSource,
  });
  const ticket = open('123456789123456715');
  open('123456789123456716','WEBSITE_AI');
  closeTicket(ticket.id,staff);
  db.prepare(`INSERT INTO feedbacks (guild_id,order_id,customer_id,stars,content,feedback_channel_id)
    SELECT ?,id,?,2,'private feedback',? FROM orders WHERE order_code='CN_001234'`).run(guildId,user.id,panel);
  const read = readSupportQuality(db,guildId,30,Date.now()+1000);
  expect(read.totals.closedSilent).toBe(1);
  expect(read.waiting).toHaveLength(0);
  expect(read.reviews).toEqual({count:1,stars:2,low:1});
  expect(JSON.stringify(read)).not.toContain('private feedback');
  const reopened = reopenTicket(ticket.id);
  const at = Date.now()+50000;
  const msg = {guildId,channel:{id:ticket.channel_id},content:'hello'};
  recordSupportMessage(db,reopened,{...msg,author:user,createdTimestamp:at},false);
  recordSupportMessage(db,reopened,{...msg,author:{id:other},createdTimestamp:at+3000},true);
  expect(readSupportQuality(db,guildId,7,at+4000).staff).toContainEqual({staff:other,mean:3000,replies:1});
});

it('limits quality reports and both time ranges to the dashboard owner with ManageGuild', async () => {
  const seven = interaction(report+'0');
  await handleQueueButton(seven);
  expect(inspect(seven.update.mock.calls[0][0]).ids).toContain(report+'30');
  const thirty = interaction(report+'30');
  await handleQueueButton(thirty);
  expect(inspect(thirty.update.mock.calls[0][0]).text).toContain('30 ngày');
  for(const change of [{memberPermissions:new PermissionsBitField()}, {user:bot}, {customId:report+'365'}]) {
    const denied = Object.assign(interaction(report+'7'),change);
    await handleQueueButton(denied);
    expect(denied.update).not.toHaveBeenCalled();
  }
});
