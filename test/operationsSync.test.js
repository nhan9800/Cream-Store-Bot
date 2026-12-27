import { expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import { STORE_FORUMS } from '../src/config/storeForums202611.js';
import { getPermissionSummary, readStoreHealth } from '../src/services/operationsSnapshot.js';
import { listAdminTickets } from '../src/services/adminHistory.js';
import { readWebCatalog } from '../src/services/webCatalog.js';
import { applyApprovedPrice, canApprovePrice, inspectPricePosts, priceFingerprint, priceChangeKind, previewPriceSync, getAdminPriceIssues, getPriceSyncStatus } from '../src/services/priceSync.js';
import { ChannelType } from 'discord.js';
import { normalizeMessagePresentation } from '../src/utils/discordEmojiBoundary.js';
vi.mock('../src/database/db.js', () => ({ db: { prepare: () => ({ all: () => [{}] }) }, nowIso: () => new Date().toISOString() }));
vi.mock('../src/services/autoSetupPriceBoardService.js', () => ({
  buildPriceForumEntries: () => [{ key: 'test', name: '01 · Missing', payloads: [{}] }],
}));
vi.mock('../src/services/guildConfigService.js', () => ({ getGuildConfig: () => ({}) }));

it('keeps archive metadata inside active owner guild, excludes expired archives and unrelated product names', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`CREATE TABLE tickets(id,guild_id,customer_id,ticket_code,ticket_subject,channel_id,status,last_activity_at,created_at,related_order_code);
      CREATE TABLE web_users(id,discord_id,display_name,discord_username,discord_avatar);
      CREATE TABLE orders(id,guild_id,customer_id,order_code,ticket_id,ticket_channel_id,product_name,created_at);
      CREATE TABLE ticket_transcript_archives(ticket_id,guild_id,status,revoked_at,expires_at,archive_code,channel_name,ticket_code);
      INSERT INTO tickets VALUES(1,'g','x','TKT_000001',null,'123456789012345678','CLOSED',null,'2026-01-01',null);
      INSERT INTO orders VALUES(1,'g','x','CN_000001',1,null,'Spotify',null),(2,'g','y','CN_000002',1,null,'Netflix',null);
      INSERT INTO ticket_transcript_archives VALUES(1,'g','ACTIVE',null,null,'ARCH1','past-channel',null),
        (1,'z','ACTIVE',null,null,'ARCH2','private',null),(1,'g','ACTIVE',null,'2001-02-03','ARCH3','expired',null),
        (1,'g','ACTIVE','2026-01-01',null,'ARCH4','revoked',null);`);
    for (const q of ['past-channel', 'arch1','spoTIfy','cn000001','<#123456789012345678>',
      'https://discord.com/channels/999999999999999999/123456789012345678/111111111111111111']) {
      expect(listAdminTickets(db, 'g', { q }).data[0]?.order_codes).toEqual(['CN_000001']);
    }
    for (const q of ['arch2','arch3','arch4','Netflix']) expect(listAdminTickets(db, 'g', { q }).total).toBe(0);
    expect(listAdminTickets(db, 'z', { q: 'arch1' }).total).toBe(0);
  } finally { db.close(); }
});
it('uses the same active WEB prices and deterministic ordering, never a guild fallback', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`CREATE TABLE product_catalog(id,name,guild_id,is_active,is_featured,sort_order,price);
      INSERT INTO product_catalog VALUES (1,'x','WEB',0,0,0,1),(2,'x','g',1,0,0,2),
      (4,'y','WEB',1,0,0,350000),(3,'x','WEB',1,0,0,500000);`);
    expect(readWebCatalog(db, 'pc.price')).toEqual([{ price: 500000 }, { price: 350000 }]);
    db.exec("DELETE FROM product_catalog WHERE guild_id='WEB'");
    expect(readWebCatalog(db)).toEqual([]);
  } finally { db.close(); }
});
it('checks permissions from cache and distinguishes absence of evidence', () => {
  expect(getPermissionSummary(null, 'g')).toBeNull();
  const guild = { members: { me: { permissions: { has: () => true } } },
    channels: { cache: new Map([[STORE_FORUMS.priceForumId, { permissionsFor: () => ({ has: () => false }) }]]) } };
  const check = getPermissionSummary({ guilds: { cache: new Map([['g',guild]]) } },'g');
  expect(check.missing).toEqual([]);
  expect(check.forumMissing).toContain('SendMessagesInThreads');
});
it('asks its own two stores for the details with the shared key and never sends it elsewhere', async () => {
  const request = vi.fn(async () => { throw Error('down'); });
  await readStoreHealth(request, { BOT_API_KEY: ' key ' });
  expect(request.mock.calls.map(([url, { headers, redirect }]) => [new URL(url).hostname, headers, redirect])).toEqual(
    Array(2).fill(['127.0.0.1', { 'x-bot-api-key': 'key' }, 'error']));
});
it('isolates failed stores and never forwards credentials or raw supplier fields', async () => {
  const request = vi.fn(async (url, opts) => {
    expect(opts.headers).toBeUndefined();
    expect(opts.redirect).toBe('error');
    if (url.includes(':8080/')) throw Error('sensitive');
    return { status: 200, json: async () => ({ service: 'cenar-store-bot', discordReady: true,
      discordSafety: {directMessagesPaused: true, complianceHold: true, pauseReason: 'COMPLIANCE_HOLD'}, private: 'secret',
      supplierAutobuyCatalogs: { dopermind: {
        enabled: true, status: 'READY', outOfStockCount: 5, availableCount: 11, blockedCount: 9,
        unreviewedCount: 2, lockedCount: 1,
        blockedReasons: { NO_PROFITABLE_PRICE: 3, POLICY_EXCLUDED: 4, NOT_REVIEWED: 2, raw: 'secret' },
        raw: 'secret',
      } } }) };
  });
  const result = await readStoreHealth(request, {});
  expect(result[0]).toMatchObject({ store: 1, ready: true, quarantine: null, complianceHold: true,
    pauseReason: 'COMPLIANCE_HOLD', paused: true, suppliers: [{
    stockouts: 5, available: 11, blocked: 3, blockedTotal: 9, unreviewed: 2, locked: 1, policyExcluded: 4,
    blockedReasons: { NO_PROFITABLE_PRICE: 3, POLICY_EXCLUDED: 4, NOT_REVIEWED: 2 },
  }] });
  expect(result[1]).toEqual({ store: 2, ready: null });
  expect(JSON.stringify(result)).not.toMatch(/sensitive|secret/);
});
function sample() {
  const components = price => [{ type: 1, components: [{ type: 3, customId: 'product:select', options: [{ label: 'Gói', value: '1', description: price + ' VND' }] }] }];
  const message = { id: 'thread', author: {id:'bot'}, flags: {has: () => true}, components: components(1),
    // The live client rewrites every outgoing edit; the readback must expect that.
    edit: vi.fn(async payload => { message.components = normalizeMessagePresentation(payload, STORE_FORUMS.guildId).components; }) };
  const thread = { id: 'thread', name: '01 · Test', ownerId: 'bot', parentId: STORE_FORUMS.priceForumId,
    guildId: STORE_FORUMS.guildId, messages: { fetch: async () => message }, fetch: async () => thread };
  const drafts = [{key:'p', name:thread.name, payloads:[{ components: components(2) }]}];
  return { message, thread, drafts, scan: () => inspectPricePosts([thread], drafts, 'bot') };
}
it('requires the owner on Store 1 and ignores only transport metadata in component hashes', () => {
  const i = { user: { id: 'owner' }, guild: { ownerId: 'owner' }, guildId: STORE_FORUMS.guildId };
  expect(canApprovePrice(i)).toBe(true);
  expect(canApprovePrice({...i, guildId:'other'})).toBe(false);
  expect(canApprovePrice({...i, user:{id:'other'}})).toBe(false);
  expect(priceFingerprint({id:42, disabled:false})).toBe(priceFingerprint({}));
  expect(priceFingerprint({emoji:{id:'42'}})).not.toBe(priceFingerprint({emoji:{id:'43'}}));
});
it('scans without edits, edits only the reviewed starter without ping, reads back and becomes a no-op', async () => {
  const { scan, drafts, message } = sample();
  const { pending } = await scan();
  expect(message.edit).not.toHaveBeenCalled();
  await applyApprovedPrice(pending[0], 'bot', () => drafts);
  expect(message.edit).toHaveBeenCalledWith(expect.objectContaining({ allowedMentions: {parse:[], repliedUser:false} }));
  expect((await scan()).pending).toHaveLength(0);
});
it.each(['new price','message edited','different bot','moved'])('rejects stale approvals after %s', async reason => {
  const { scan, drafts, thread, message } = sample();
  const { pending } = await scan();
  if (reason === 'new price') drafts[0].payloads[0].components = [];
  if (reason === 'message edited') message.components.push({type:10,content:'new'});
  if (reason === 'different bot') message.author.id = 'other';
  if (reason === 'moved') thread.parentId = 'other';
  await expect(applyApprovedPrice(pending[0], 'bot', () => drafts)).rejects.toThrow();
  expect(message.edit).not.toHaveBeenCalled();
});

function spotifyBoard() {
  const fixture = sample();
  const { drafts, thread, message } = fixture;
  Object.assign(drafts[0], { key: 'spotify', name: '12 · Spotify Premium Individual' });
  thread.name = '12 · Spotify Premium';
  thread.id = message.id = STORE_FORUMS.pricePosts.spotify;
  return fixture;
}
it('reads the original Spotify post and rechecks its actual title on approval', async () => {
  const { scan, drafts, message } = spotifyBoard();
  const { pending, skipped } = await scan();
  expect(skipped).toBe(0);
  expect(pending[0]).toMatchObject({ kind: 'prices', name: drafts[0].name, threadName: '12 · Spotify Premium' });
  expect(message.edit).not.toHaveBeenCalled();
  await applyApprovedPrice(pending[0], 'bot', () => drafts);
  expect((await scan())).toMatchObject({ pending: [], skipped: 0 });
});
it('rejects a title change even between the two valid titles during approval', async () => {
  const { scan, drafts, thread, message } = spotifyBoard();
  const { pending } = await scan();
  thread.name = drafts[0].name;
  await expect(applyApprovedPrice(pending[0], 'bot', () => drafts)).rejects.toThrow('Preview expired');
  expect(message.edit).not.toHaveBeenCalled();
});
it.each(['id', 'parent', 'guild', 'name', 'duplicate', 'owner', 'author', 'locked'])('blocks an unsafe Spotify match by %s', async reason => {
  const { thread, message, drafts } = spotifyBoard();
  if (reason === 'id') thread.id = message.id = 'replacement';
  if (reason === 'parent') thread.parentId = 'other';
  if (reason === 'guild') thread.guildId = 'other';
  if (reason === 'name') thread.name += ' Family';
  if (reason === 'owner') thread.ownerId = 'other';
  if (reason === 'author') message.author.id = 'other';
  if (reason === 'locked') thread.locked = true;
  const posts = [thread];
  if (reason === 'duplicate') posts.push({ ...thread, id: 'copy', name: drafts[0].name });
  expect(await inspectPricePosts(posts, drafts, 'bot')).toMatchObject({ pending: [], skipped: 1 });
  expect(message.edit).not.toHaveBeenCalled();
});

it('distinguishes changes to IDs, money, terms and artwork using the Discord wire format', () => {
  const view = (description = '65.000 VND', text = '65.000đ', icon = '1234', id = '1') => [
    { type: 17, components: [{ type: 10, content: '<:fee:' + icon + '> **' + text + '**' }] },
    { type: 1, components: [{ type: 3, custom_id: 'product:select', options: [
      { label: 'Một tháng', description, value: id, emoji: { id: icon } },
    ] }] },
  ];
  expect(priceChangeKind(view(), view('65.000 VND','65.000đ','4567'))).toBe('presentation');
  expect(priceChangeKind(view(), view('69.000 VND'))).toBe('prices');
  expect(priceChangeKind(view(), view('65.000 VND','650.000đ'))).toBe('prices');
  expect(priceChangeKind(view(), view('65.000 VND','65.000đ · Hỗ trợ 1 tháng'))).toBe('content');
  expect(priceChangeKind(view(), view('65.000 VND','65.000đ','1234','2'))).toBe('products');
});
it('offers the start post and paused boards for approval, without reopening a paused product', async () => {
  const paused = (label, id = '7') => [{ type: 17, components: [{ type: 10, content: 'Tạm ngưng nhận đơn mới' }] },
    { type: 1, components: [{ type: 2, custom_id: 'product:paused:' + id, label, disabled: true, emoji: { id: '1' } }] }];
  expect(priceChangeKind(paused('6 tháng'), paused('6 tháng'))).toBe('presentation');
  expect(priceChangeKind(paused('6 tháng'), paused('12 tháng'))).toBe('content');
  expect(priceChangeKind(paused('6 tháng'), paused('6 tháng', '8'))).toBe('products');
  expect(priceChangeKind(sample().message.components, paused('6 tháng'))).toBe('products');

  const { drafts, thread, message, scan } = sample();
  const start = sale => [{ type: 17, components: [{ type: 10, content: 'BẢNG GIÁ' + sale }] },
    { type: 1, components: [{ type: 2, customId: 'boost:price:edit', label: 'Sửa giá' }] }];
  message.components = start(' · Chương trình cũ');
  Object.assign(drafts[0], { key: 'portal', name: '00 · Bắt đầu mua hàng', payloads: [{ components: start('') }] });
  thread.name = drafts[0].name;
  const { pending, skipped } = await scan();
  expect({ skipped, kind: pending[0].kind }).toEqual({ skipped: 0, kind: 'content' });
  await applyApprovedPrice(pending[0], 'bot', () => drafts);
  expect(message.components.map(row => row.type)).toEqual([17, 14, 1]);
  expect((await scan()).pending).toEqual([]);
  message.components = [{ type: 1, components: [{ type: 2, customId: 'ticket:create:ORDER' }] }];
  expect(await scan()).toMatchObject({ pending: [], skipped: 1 });
});
it('excludes only visual changes from approvals and separately lists unsafe-to-edit groups', async () => {
  const { drafts, thread, message } = sample();
  message.components = [...drafts[0].payloads[0].components, {type: 14, divider: true}];
  const other = { ...drafts[0], name: '02 · Missing' };
  expect(await inspectPricePosts([thread], [...drafts, other], 'bot'))
    .toMatchObject({ pending: [], presentation: 1, skipped: 1, skippedGroups: [other.name],
      issues: [{name: other.name, reason: 'Không tìm thấy bài cùng tên'}] });
  expect(message.edit).not.toHaveBeenCalled();
});
it.each([
  ['foreign', 'tài khoản khác'], ['locked', 'đang khóa'], ['duplicate', 'nhiều bài'],
  ['multi', 'nhiều trang'], ['invalid', 'bố cục'], ['unreadable', 'Không đọc được'],
  ['mixed owners', 'nhiều bài'],
])('explains %s without leaking message details or editing it', async (reason, detail) => {
  const { drafts, thread, message } = sample();
  if (reason === 'foreign') thread.ownerId = 'other';
  if (reason === 'locked') thread.locked = true;
  if (reason === 'multi') drafts[0].payloads.push({});
  if (reason === 'invalid') message.content = 'private';
  if (reason === 'unreadable') thread.messages.fetch = async () => { throw Error('private'); };
  const posts = reason === 'duplicate' ? [thread, thread] : [thread];
  if (reason === 'mixed owners') posts.push({ ...thread, ownerId: 'other' });
  const result = await inspectPricePosts(posts, drafts, 'bot');
  expect(result.pending).toEqual([]);
  expect(result.issues).toEqual([{ name: thread.name, reason: expect.stringContaining(detail) }]);
  expect(JSON.stringify(result)).not.toContain('private');
  expect(message.edit).not.toHaveBeenCalled();
});
it('returns board names only to the owner preview and the matching admin snapshot', async () => {
  const empty = async () => ({ threads: new Map(), hasMore: false });
  const forum = { id: STORE_FORUMS.priceForumId, type: ChannelType.GuildForum,
    threads: { fetchActive: empty, fetchArchived: empty } };
  const client = { user: { id: 'bot' } };
  const guild = { id: STORE_FORUMS.guildId, channels: { fetch: async () => forum }, client, ownerId: 'owner' };
  const editReply = vi.fn();
  await previewPriceSync({ guild, client, editReply, guildId: guild.id, user: { id: 'owner' } });
  const health = getPriceSyncStatus();
  expect(health).toMatchObject({ status: 'checked', skipped: 1 });
  expect(JSON.stringify(health)).not.toContain('Missing');
  expect(getAdminPriceIssues(health.checkedAt)).toEqual([{ name: '01 · Missing', reason: 'Không tìm thấy bài cùng tên' }]);
  expect(getAdminPriceIssues(health.checkedAt - 1)).toEqual([]);
  expect(editReply).toHaveBeenCalledWith(expect.objectContaining({ content: expect.stringContaining('01 · Missing — Không tìm thấy') }));
});
