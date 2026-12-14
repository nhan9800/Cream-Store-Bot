import { Collection, ChannelType, Client, TextChannel } from 'discord.js';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/config.js', () => ({ config: { guildId: 'announcement-emoji-guild', storeOneGuildId: '1282637033340403754' } }));
vi.mock('../src/database/db.js', async () => {
  const { default: Database } = await import('better-sqlite3');
  const db = new Database(':memory:');
  db.exec('CREATE TABLE announcement_role_cooldowns(guild_id TEXT PRIMARY KEY, draft_id TEXT, attempted_at INTEGER)');
  db.exec('CREATE TABLE system_settings (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT DEFAULT CURRENT_TIMESTAMP)');
  db.exec(`CREATE TABLE guild_settings (
    guild_id TEXT PRIMARY KEY, custom_emojis TEXT, updated_at TEXT,
    ticket_category_id TEXT, order_log_channel_id TEXT, feedback_channel_id TEXT
  )`);
  return { db, nowIso: () => new Date().toISOString() };
});

import { db } from '../src/database/db.js';
import { CORE_UI_EMOJI_ASSETS, CORE_UI_EMOJI_SLOTS } from '../src/config/coreEmojiPack2026.js';
import { resetAllEmojis } from '../src/services/emojiService.js';
import { buildAnnouncementMessageV2, getAnnouncementEmojiReadiness, publishAnnouncement } from '../src/services/announcementService.js';
import { buildAnnouncementModal, buildAnnouncementPreview, createAnnouncementDraft,
  handleAnnouncementDraftInteraction } from '../src/services/announcementDraftService.js';
import { installDiscordEmojiBoundary, normalizeMessagePresentation } from '../src/utils/discordEmojiBoundary.js';
import { installDiscordSafetyBoundary, refreshDiscordSafetyState } from '../src/services/discordSafetyService.js';

const guildId = 'announcement-emoji-guild';
const priorClient = global.discordClient;
let applicationEmojis;
beforeEach(() => {
  db.prepare('DELETE FROM announcement_role_cooldowns').run();
  db.prepare('DELETE FROM system_settings').run();
  db.prepare('DELETE FROM guild_settings').run();
  resetAllEmojis(guildId);
  applicationEmojis = new Collection(CORE_UI_EMOJI_ASSETS.map((asset, i) => {
    const emoji = { id: String(1550000000000000100n + BigInt(i)), name: asset.name, animated: false };
    return [emoji.id, emoji];
  }));
  global.discordClient = { guilds: { cache: new Collection() },
    application: { emojis: { cache: applicationEmojis } } };
});
afterEach(() => { global.discordClient = priorClient; });
afterAll(() => db.close());

describe('Cenar /thongbao through the production REST wrappers', () => {
  it.each([0,1,2,'quarantine'])('delivers the exact confirmed role list or fails closed (%s)', async count => {
    const id='1282637033340403754', channelId='1515008584549797979', app='1382729296724099132';
    const ids=['1282638730812854345','1282637103045279820'].slice(0,count==='quarantine'?2:count);
    const client=new Client({ intents:[] });
    const guild={ id,client,roles:{cache:new Map(ids.map(x=>[x,{id:x,mentionable:false}]))},
      members:{me:null,fetchMe:async()=>null},channels:{fetch:async()=>channel} };
    const channel=new TextChannel(guild,{id:channelId,type:ChannelType.GuildText,name:'sale'},client);
    client.channels.cache.set(channelId,channel);
    const message={id:'1581933410065186836'};
    channel.messages.cache.set(message.id,message);
    const request=vi.fn(async()=>message);
    client.rest.request=request;
    client.user={id:app};
    installDiscordEmojiBoundary(client);
    installDiscordSafetyBoundary(client,{applicationId:app});
    try {
      if(count==='quarantine'){
        request.mockResolvedValueOnce({id:app,bot_quarantined:true});
        await refreshDiscordSafetyState(client);
        request.mockClear();
      }
      const event={id:'1581933410065186837',guildId:id,guild,channelId,user:{id:'owner'},
        memberPermissions:{has:()=>true},appPermissions:{has:()=>true},
        isModalSubmit:()=>false,reply:vi.fn(),update:vi.fn(),deferUpdate:vi.fn(),editReply:vi.fn(async()=>{}),deferred:true};
      const draft=createAnnouncementDraft(event);
      draft.content='Hẹn gặp các bạn!';
      await handleAnnouncementDraftInteraction({...event,customId:`announcement:roleselect:${draft.id}:0`,
        isButton:()=>false,isRoleSelectMenu:()=>true,values:ids});
      expect(draft.roles).toEqual(ids);
      await handleAnnouncementDraftInteraction({...event,customId:`announcement:confirm:${draft.id}:1`,isButton:()=>true});
      if(count==='quarantine'){
        expect(request).not.toHaveBeenCalled();
        expect(event.editReply.mock.calls[0][0].content).toContain('Chưa thể tag');
        expect(db.prepare('SELECT * FROM announcement_role_cooldowns').get()).toBeUndefined();
        return;
      }
      expect(request).toHaveBeenCalledOnce();
      const {body}=request.mock.calls[0][0];
      expect(body.allowed_mentions).toEqual({roles:ids,users:[],parse:[],replied_user:false});
      expect(body.nonce).toBe(draft.id);
      expect(body.enforce_nonce).toBe(true);
      expect([...JSON.stringify(body.components).matchAll(/<@&(\d+)>/g)].map(m=>m[1])).toEqual(ids);
      expect(draft.result.message.id).toBe(message.id);
    } finally { client.user=null; await client.destroy(); }
  });
});

describe('custom artwork in announcement presentation', () => {
  const publish = (send, overrides = {}) => publishAnnouncement({
    guild: { id: guildId, channels: { fetch: async () => ({ send, isTextBased: () => true }) },
      members: { me: null, fetchMe: async () => null } },
    channelId: '1550000000000000002', content: 'Hẹn gặp các bạn cuối tuần!', ...overrides,
  });
  const wire = payload => normalizeMessagePresentation({
    ...payload, components: payload.components.map(x => x.toJSON()),
  }, guildId).components;
  it('rotates six disjoint live sets, retaining buttons, content, image and no pings', async () => {
    const send = vi.fn().mockResolvedValue({ id: 'example' });
    const colors = [], ids = [], layouts = [];
    for (let i=0; i<7; i++) {
      await publish(send, { nonce: String(10000+i), image: { id: '123456789012345680',
        name: 'weekend.png', contentType: 'image/png', url: 'https://cdn.discordapp.com/attachments/1/2/weekend.png' } });
      const payload = send.mock.calls[i][0];
      expect(payload.allowedMentions).toEqual({ parse: [], roles: [], users: [], repliedUser: false });
      expect(payload.nonce).toBe(String(10000+i));
      const components = wire(payload);
      const box = components.find(c=>c.type===17);
      const actions = components.find(c=>c.type===1);
      colors.push(box.accent_color);
      const body = box.components.findIndex(c=>c.content==='Hẹn gặp các bạn cuối tuần!');
      const art = box.components.findIndex(c=>c.type===12);
      expect(Math.min(body, art)).toBeGreaterThan(0);
      layouts.push(body < art);
      expect(actions.components.map(b=>b.custom_id)).toEqual(['announce_dummy_1','announce_dummy_2']);
      const icons = [...JSON.stringify(box).matchAll(/<a?:\w+:(\d+)>/g)].map(m=>m[1])
        .concat(actions.components.map(b=>b.emoji.id));
      expect(icons).toHaveLength(4);
      expect(icons.every(id=>applicationEmojis.has(id))).toBe(true);
      ids.push(icons);
    }
    expect(new Set(colors)).toHaveLength(6);
    expect(new Set(ids.slice(0,6).flat())).toHaveLength(24);
    expect(ids[6]).toEqual(ids[0]);
    expect(layouts).toEqual([true,false,true,false,true,false,true]);
  });
  it('uses persisted rotation, skips artwork in the text, and advances only after delivery', async () => {
    db.prepare('INSERT INTO system_settings (key,value) VALUES (?,?)').run('announcement_artwork_v1:'+guildId, '0');
    const emoji = applicationEmojis.find(e=>e.name===CORE_UI_EMOJI_SLOTS.admin_order_week1);
    const content = `<:${emoji.name}:${emoji.id}> Lịch tuần này`;
    const send = vi.fn().mockRejectedValueOnce(new Error('down')).mockResolvedValue({id:'ok'});
    await expect(publish(send,{content})).rejects.toThrow('down');
    expect(db.prepare('SELECT value FROM system_settings').get().value).toBe('0');
    await publish(send,{content});
    expect(wire(send.mock.calls[0][0])).toEqual(wire(send.mock.calls[1][0]));
    expect(db.prepare('SELECT value FROM system_settings').get().value).toBe('2');
    expect(JSON.stringify(wire(send.mock.calls[1][0])).split(emoji.id)).toHaveLength(2);
  });
  it('skips a set with missing artwork and ignores dismissed drafts', async () => {
    const missing = applicationEmojis.find(e=>e.name===CORE_UI_EMOJI_SLOTS.icon_sparkle);
    applicationEmojis.delete(missing.id);
    buildAnnouncementPreview({ id:'other', revision:1, guildId, content:'Xem trước' });
    expect(db.prepare('SELECT value FROM system_settings').get()).toBeUndefined();
    const send = vi.fn().mockResolvedValue({ id:'ok' });
    await publish(send);
    expect(JSON.stringify(wire(send.mock.calls[0][0]))).not.toContain(missing.id);
    expect(db.prepare('SELECT value FROM system_settings').get().value).toBe('1');
  });
  it('does not send twice during simultaneous confirmations and releases the lock', async () => {
    let finish;
    const send = vi.fn(()=>new Promise(resolve=>{finish=resolve;}));
    const pending = publish(send);
    await vi.waitFor(()=>expect(send).toHaveBeenCalledOnce());
    await expect(publish(send)).rejects.toMatchObject({code:'ANNOUNCEMENT_BUSY',requestNotSent:true});
    finish({id:'delivered'});
    await pending;
    await publish(vi.fn().mockResolvedValue({id:'next'}));
    expect(send).toHaveBeenCalledOnce();
  });

  it('uses live sourced icons in the public header, signature and both action buttons', () => {
    expect(getAnnouncementEmojiReadiness(guildId)).toMatchObject({ ready: true, missing: [] });
    const result = buildAnnouncementMessageV2({ guildId, content: 'Lịch hỗ trợ mới', requireCustomEmoji: true });
    const components = result.components.map(component => component.toJSON());
    const text = components[0].components.filter(component => component.type === 10).map(component => component.content).join('\n');
    expect(text).toContain(`:${CORE_UI_EMOJI_SLOTS.icon_announce}:`);
    expect(text).toContain(`:${CORE_UI_EMOJI_SLOTS.cenar_admin}:`);
    const buttons = components[1].components;
    expect(buttons.map(button => button.emoji.name)).toEqual([
      CORE_UI_EMOJI_SLOTS.partner_rules, CORE_UI_EMOJI_SLOTS.warranty_shield,
    ]);
    expect(new Set(buttons.map(button => button.emoji.id)).size).toBe(2);
    expect(buttons.every(button => !button.label.includes('<:'))).toBe(true);
    expect(text).not.toMatch(/\p{Extended_Pictographic}/u);
  });

  it('decorates the three remaining preview buttons with distinct live art and keeps previews silent', () => {
    const result = buildAnnouncementPreview({ id: 'draft', revision: 0, guildId, content: 'Thông báo mới' });
    const buttons = result.components.flatMap(row => row.toJSON().components).filter(component => component.type === 2);
    expect(buttons).toHaveLength(3);
    expect(buttons.every(button => applicationEmojis.has(button.emoji.id))).toBe(true);
    expect(new Set(buttons.map(button => button.emoji.id)).size).toBe(3);
    expect(result.components).toHaveLength(1);
    expect(JSON.stringify(result)).not.toMatch(/@everyone|@here/);
    expect(result.allowedMentions).toEqual({ parse: [], users: [], roles: [], repliedUser: false });
  });

  it('refuses strict public publication before send when an icon was deleted from live inventory', async () => {
    const missing = applicationEmojis.find(emoji => emoji.name === CORE_UI_EMOJI_SLOTS.icon_announce);
    applicationEmojis.delete(missing.id);
    expect(getAnnouncementEmojiReadiness(guildId)).toMatchObject({ ready: false, missing: ['announce'] });
    const send = vi.fn();
    const onSend = vi.fn();
    const guild = { id: guildId, channels: { fetch: async () => ({ send, isTextBased: () => true }) },
      members: { me: null, fetchMe: async () => null } };
    await expect(publishAnnouncement({ guild, channelId: '1550000000000000002',
      content: 'Lịch hỗ trợ mới', onSend })).rejects.toMatchObject({
      code: 'ANNOUNCEMENT_EMOJI_NOT_READY', requestNotSent: true,
    });
    expect(onSend).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('explains a missing icon in the draft and leaves edit/retry available', async () => {
    const announce = applicationEmojis.find(emoji => emoji.name === CORE_UI_EMOJI_SLOTS.icon_announce);
    applicationEmojis.delete(announce.id);
    const send = vi.fn();
    const guild = { id: guildId, channels: { fetch: async () => ({ send, isTextBased: () => true }) },
      members: { me: null, fetchMe: async () => null } };
    const interaction = customId => {
      const value = { id: '1570816080459604068', guildId, channelId: '1550000000000000002', guild,
        user: { id: 'admin' }, memberPermissions: { has: () => true }, customId,
        isButton: () => true, isModalSubmit: () => false, isRoleSelectMenu: () => false,
        isFromMessage: () => true, fields: { getTextInputValue: () => 'Lịch hỗ trợ mới' },
        reply: vi.fn(async () => {}), followUp: vi.fn(async () => {}),
        editReply: vi.fn(async () => {}), update: vi.fn(async () => {}), showModal: vi.fn(async () => {}),
        deferUpdate: vi.fn(async () => { value.deferred = true; }) };
      return value;
    };
    const draft = createAnnouncementDraft(interaction());
    const modal = interaction(buildAnnouncementModal(draft).data.custom_id);
    modal.isModalSubmit = () => true;
    modal.isButton = () => false;
    await handleAnnouncementDraftInteraction(modal);
    const confirm = interaction(`announcement:confirm:${draft.id}:${draft.revision}`);
    await handleAnnouncementDraftInteraction(confirm);
    expect(confirm.editReply.mock.calls.at(-1)[0].content).toContain('Bộ emoji thông báo đang đồng bộ');
    expect(draft.uncertainAt).toBeUndefined();
    expect(draft.publishing).toBe(false);
    expect(send).not.toHaveBeenCalled();
    const edit = interaction(`announcement:edit:${draft.id}:${draft.revision}`);
    await handleAnnouncementDraftInteraction(edit);
    expect(edit.showModal).toHaveBeenCalledOnce();
  });

  it('repairs obsolete presentation tokens while preserving authored passwords and URLs literally', () => {
    const literal = '`password:<:gone:1999999999999999999>` https://example.com/:secret:';
    const result = normalizeMessagePresentation({ components: [{ type: 17, components: [{ type: 10,
      content: `:cenar_announce: Tin mới <:gone:1999999999999999999>\n${literal}`,
    }] }] }, guildId);
    const text = result.components[0].components[0].content;
    expect(text).toContain(`:${CORE_UI_EMOJI_SLOTS.icon_announce}:`);
    expect(text.split('\n')[0]).not.toContain('1999999999999999999');
    expect(text).toContain(literal);
  });
});
