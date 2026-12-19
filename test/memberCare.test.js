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
import { memberProgress, memberOrders, memberPointHistory } from '../src/services/memberCare.js';
import { setTicketMuteStatus } from '../src/services/blacklistService.js';
import { addPoints, deductPoints } from '../src/services/loyaltyService.js';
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
  for (const key of ('home search gift star sparkles diamond crown ticket_open book num1 num2 num3 num4 shield money verified reminder expiry warn folder ' +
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
  function flatten(node) {
    return [node, ...(node.components ?? []).flatMap(flatten), ...(node.accessory ? [node.accessory] : [])];
  }
  const nodes = json.flatMap(flatten);
  const buttons = nodes.filter(b=>b.type === 2);
  const ids = buttons.map(b=>b.custom_id).filter(Boolean);
  expect(new Set(ids).size).toBe(ids.length);
  for (const b of buttons) expect(custom.has(b.emoji?.id), b.label).toBe(true);
  const text = nodes.map(c=>c.content).filter(Boolean).join('\n');
  expect(text.length).toBeLessThanOrEqual(4000);
  expect(text).toMatch(/<a?:cenar_ui27_/);
  expect(text).not.toMatch(/secret|@everyone|CN_001239|CN_001240|\p{Extended_Pictographic}/u);
  return { text, ids, buttons, sections:nodes.filter(n=>n.accessory) };
}

it('offers member-only plan controls and explicit private alerts without creating tickets', async () => {
  db.exec('SAVEPOINT member_plans');
  try {
    expect(inspect(cenar.memberPanel(interaction(),'plans')).text).toContain('Chưa có gói');
    db.exec(`UPDATE orders SET product_name='nichu12m', duration_months=12, delivered_at='2026-01-01T00:00:00Z'
      WHERE order_code IN ('CN_001234','CN_001236','CN_001239','CN_001240')`);
    db.exec("INSERT INTO system_settings(key,value) VALUES ('n12:firstScan','1')");
    const click = async view => {
      const i=interaction(care+view);
      await cenar.handleMemberCare(i);
      return inspect(i.update.mock.calls[0][0]);
    };
    const p=await click('plans');
    expect(p.ids).toContain(care+'warranty:CN_001234');
    expect(p.ids).toContain(care+'notify:0');
    expect(p.text).not.toContain('CN_001236');
    expect(p.text).toContain('2/12');
    expect(p.text).toContain('01/03/2026');
    expect((await click('cycles:0')).text).toContain('Lịch sử gia hạn');
    const outsider=interaction(care+'notify:0');
    outsider.user={id:other};
    await cenar.handleMemberCare(outsider);
    expect(outsider.update).not.toHaveBeenCalled();
    expect((await click('notify:0')).ids).toContain(care+'mute:0');
    expect((await click('mute:0')).ids).toContain(care+'notify:0');
  } finally {db.exec('ROLLBACK TO member_plans; RELEASE member_plans')}
});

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

it('redeems into a previously empty wallet exactly once and rolls back if the ledger is unavailable',async()=>{
  const {redeemForCredit} = await import('../src/services/loyaltyService.js');
  db.exec('SAVEPOINT rewards');
  try {
    db.prepare('INSERT OR REPLACE INTO loyalty_points(guild_id,customer_id,points) VALUES (?,?,10)').run(guildId,user.id);
    const redeem = (n,key='test_request_11111') => redeemForCredit(guildId,user.id,n,key);
    expect(redeem(-1).success).toBe(false);
    expect(redeem(2)).toMatchObject({remaining:8,creditAmount:200});
    expect(redeem(2).reused).toBe(true);
    expect(redeem(3).success).toBe(false);
    db.exec("CREATE TEMP TRIGGER fail_ledger BEFORE INSERT ON wallet_transactions BEGIN SELECT RAISE(ABORT,'ledger'); END;");
    expect(()=>redeem(2,'test_request_22222')).toThrow('ledger');
    expect(memberProgress(guildId,user.id).points).toBe(8);
    expect(db.prepare("SELECT sum(amount) n FROM wallet_transactions WHERE customer_id=? AND type='LOYALTY_REDEEM'").get(user.id).n).toBe(200);
  } finally { db.exec('ROLLBACK TO rewards; RELEASE rewards'); }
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

it('opens the issue form for the exact order from list or lookup, without creating a ticket', async () => {
  const id = care+'warranty:CN_001234';
  const i = interaction(id);
  const list = inspect(cenar.memberPanel(i,'orders'));
  expect(list.sections.map(s=>s.accessory.custom_id)).toEqual([care+'warranty:CR_001238']);
  expect(list.sections[0].components[0].content).toContain('CR_001238');
  expect(inspect(cenar.memberPanel(i,'orders',{page:1})).ids).toContain(id);
  const found = inspect(cenar.memberPanel(i,'lookup',{code:'cn-001234'}));
  expect(found.ids).toContain(id);
  expect(found.ids).not.toContain('ticket:intake:open:warranty');
  const listeners = new Map();
  registerInteractionHandler({on:(name,fn)=>listeners.set(name,fn)},new Map([['cenar',cenar]]));
  const show = i.showModal;
  const count = () => db.prepare('SELECT count(*) AS n FROM tickets').get().n;
  const before = count();
  await listeners.get('interactionCreate')(i);
  const modal = show.mock.calls[0][0];
  const data = modal.toJSON?.() ?? modal;
  expect(data.custom_id).toBe('ticket:intake:form:warranty:CN_001234');
  expect(data.title).toContain('CN_001234');
  expect(data.components.flatMap(r=>r.components.map(f=>f.custom_id))).toEqual(['issue','since','tried']);
  expect(count()).toBe(before);
});

it('pairs each warranty button with its own order on a full page, including orders beyond the picker limit', () => {
  db.exec('SAVEPOINT care_long_list');
  try {
    const add = db.prepare(`INSERT INTO orders (order_code,guild_id,customer_id,ticket_id,ticket_channel_id,
      product_name,order_log_channel_id,created_by_id,status,payment_status,total_amount,amount_paid)
      SELECT ?,guild_id,customer_id,ticket_id,ticket_channel_id,product_name,order_log_channel_id,
        created_by_id,status,payment_status,total_amount,amount_paid FROM orders WHERE order_code='CN_001234'`);
    for (let n=0;n<26;n++) add.run('CN_'+(300000+n));
    const i = interaction();
    const card = inspect(cenar.memberPanel(i,'orders',{page:1}));
    expect(card.sections).toHaveLength(4);
    for (const s of card.sections) {
      const code = s.components[0].content.match(/CN_\d{6}/)[0];
      expect(s.accessory.custom_id).toBe(care+'warranty:'+code);
    }
    expect(inspect(cenar.memberPanel(i,'lookup',{code:'CN_001234'})).ids).toContain(care+'warranty:CN_001234');
  } finally {
    db.exec('ROLLBACK TO care_long_list; RELEASE care_long_list');
  }
});

it('rechecks order, member, visibility, private message and ticket restrictions on each warranty click', async () => {
  const action = care+'warranty:';
  async function reject(code, patch={}) {
    const i = Object.assign(interaction(action+code),patch);
    await cenar.handleMemberCare(i);
    expect(i.showModal).not.toHaveBeenCalled();
    expect(i.reply.mock.calls[0][0].flags).toBe(MessageFlags.Ephemeral);
    expect(i.reply.mock.calls[0][0].content).not.toContain(code);
  }
  for (const code of ['CN_001235','CN_001236','CN_001237','CN_001239','CN_001240','CN_001234:1']) await reject(code);
  for (const patch of [{user:bot},{guildId:other},{message:{author:bot}},{message:{author:user,flags:{has:()=>true}}},
    {isButton:()=>false},{guild:{ ...guild,channels:{cache:new Collection()} }}]) await reject('CN_001234',patch);
  setTicketMuteStatus(guildId,user.id,true,staff);
  try { await reject('CN_001234'); } finally { setTicketMuteStatus(guildId,user.id,false,staff); }
});

it('reopens the existing visible ticket from a fresh or stale card and never leaks a hidden link', async () => {
  const id = '123456789123456732';
  const i = interaction(care+'warranty:CN_001234');
  const read = () => inspect(cenar.memberPanel(i,'lookup',{code:'CN_001234'}));
  db.exec('SAVEPOINT care_existing_ticket');
  try {
    createTicket({guildId,channelId:id,customerId:user.id,openedById:user.id,ticketType:'WARRANTY',relatedOrderCode:'CN_001234'});
    channels.set(id,{ ...channels.get(channel), id });
    const url = 'https://discord.com/channels/'+guildId+'/'+id;
    expect(read().sections[0].accessory.url).toBe(url);
    await cenar.handleMemberCare(i);
    expect(i.showModal).not.toHaveBeenCalled();
    expect(inspect(i.update.mock.calls[0][0]).sections[0].accessory.url).toBe(url);
    channels.set(id,{ ...channels.get(hidden), id });
    const inaccessible = read();
    expect(JSON.stringify(inaccessible)).not.toContain(id);
    expect(inaccessible.ids).not.toContain(i.customId);
    expect(inaccessible.text).toContain('kiểm tra quyền xem');
  } finally {
    channels.delete(id);
    db.exec('ROLLBACK TO care_existing_ticket; RELEASE care_existing_ticket');
  }
});

it('shows private, paginated points and redeemable value without wallet writes or raw transaction notes', async () => {
  const i = interaction(care+'points');
  db.exec('SAVEPOINT care_points');
  try {
    db.pragma('query_only=ON');
    expect(inspect(cenar.memberPanel(i,'points')).text).toContain('Chưa có giao dịch điểm');
    db.pragma('query_only=OFF');
    for (let n=1;n<=4;n++) addPoints(guildId,user.id,10,'ORDER_COMPLETE','secret @everyone','CN_22222'+n);
    deductPoints(guildId,user.id,15,'secret');
    addPoints(guildId,staff,500,'ORDER_COMPLETE','secret','CN_001239');
    addPoints(other,user.id,500,'ORDER_COMPLETE','secret','CN_001240');
    db.exec("UPDATE loyalty_transactions SET created_at='2026-12-01 00:00:00'");
    db.pragma('query_only=ON');
    const vip = inspect(cenar.memberPanel(i,'vip'));
    expect(vip.ids).toContain(i.customId);
    expect(vip.text).toContain('25 điểm khả dụng');
    expect(vip.text).toContain('2.500đ');
    await cenar.handleMemberCare(i);
    const first = inspect(i.update.mock.calls[0][0]);
    expect(first.text).toContain('-15 điểm');
    expect(first.text).toContain('+10 điểm');
    expect(first.text).toContain('Trang 1/2');
    expect(first.text).not.toContain('CN_222221');
    expect(first.ids).toContain(care+'points:1');
    const next = interaction(care+'points:1');
    await cenar.handleMemberCare(next);
    const last = inspect(next.update.mock.calls[0][0]);
    expect(last.ids).toContain(care+'points:0');
    expect(last.text).toContain('CN_222221');
    expect(memberPointHistory(guildId,user.id,999)).toMatchObject({page:1,points:25,count:5});
    expect(()=>memberPointHistory(guildId,user.id,-1)).toThrow('INVALID_MEMBER_PAGE');
    expect(()=>memberPointHistory(other,user.id)).toThrow('INVALID_MEMBER_CONTEXT');
    for (const patch of [{user:bot},{message:{author:bot}},{customId:care+'points:-1'}]) {
      const bad = Object.assign(interaction(care+'points'),patch);
      await cenar.handleMemberCare(bad);
      expect(bad.update).not.toHaveBeenCalled();
      expect(bad.reply.mock.calls[0][0].flags).toBe(MessageFlags.Ephemeral);
    }
  } finally {
    db.pragma('query_only=OFF');
    db.exec('ROLLBACK TO care_points; RELEASE care_points');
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
