import { createHash } from 'node:crypto';
import { ChannelType, MessageFlags } from 'discord.js';
import { db } from '../database/db.js';
import { config } from '../config.js';
import { STORE_FORUMS } from '../config/storeForums202611.js';
import { buildPriceForumEntries } from './autoSetupPriceBoardService.js';
import { listForumPosts, resolveForumPost } from './forumPublicationService.js';
import { getGuildConfig } from './guildConfigService.js';
import { readWebCatalog } from './webCatalog.js';
import { normalizeMessagePresentation } from '../utils/discordEmojiBoundary.js';

const { guildId, priceForumId } = STORE_FORUMS;
const quiet = { parse: [], repliedUser: false };
let status = { status: 'waiting' };
// Keep per-board diagnostics off public health, even when the scan fails.
let issues = [];
let pendingBoards = [];
let lastManualScan = 0;
export const getPendingBoards = checkedAt => status.status === 'checked' && status.checkedAt === checkedAt
  ? pendingBoards.map(row => ({...row})) : [];
export async function withPriceLock(operation) {
  if (running) throw Object.assign(Error('Đang đối chiếu giá. Thử lại sau ít phút.'), {priceStatus:409});
  running = true;
  try { return await operation(); } finally { running = false; }
}
let running = false;
let timer;
export const getPriceSyncStatus = () => ({ ...status });
export function getAdminPriceIssues(checkedAt) {
  if (status.status !== 'checked' || status.checkedAt !== checkedAt) return [];
  return issues.map(({ name, reason }) => ({ name, reason }));
}

// Discord assigns numeric component IDs and fills in defaults. Custom emoji IDs are strings.
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== 'object') return value;
  if (value.toJSON) return canonical(value.toJSON());
  return Object.fromEntries(Object.keys(value).sort().flatMap(key => {
    const v = value[key];
    if (v == null || (key === 'id' && typeof v === 'number')
      || (v === false && ['disabled', 'default', 'animated', 'spoiler'].includes(key))
      || (v === 1 && ['min_values', 'max_values'].includes(key))) return [];
    return [[key, canonical(v)]];
  }));
}

export const priceFingerprint = data => createHash('sha256')
  .update(JSON.stringify(canonical(data))).digest('hex');

// Every edit passes the outgoing boundary, which adds separators and swaps in
// live emoji. Compare with what Discord will store, not with the draft.
export const sentFingerprint = components => priceFingerprint(sentComponents(components));
const sentComponents = components => normalizeMessagePresentation({ components }, guildId).components;

// Compare money separately from layout. Keep the full fingerprints as the
// optimistic concurrency guard, including the exact artwork approved by the owner.
function commercialView(rows) {
  const text = [];
  const menu = [];
  const clean = value => String(value ?? '').replace(/<a?:\w+:\d+>/g, ' ').replace(/\s+/gu, ' ').trim();
  const money = value => Array.from(clean(value).matchAll(/(\d+(?:[., ]\d{3})*)\s*(?:VND|VNĐ|đ|₫)(?![a-z])/giu),
    match => match[1].replace(/\D/g, ''));
  function visit(row) {
    if (typeof row.content === 'string') text.push(clean(row.content));
    if ((row.custom_id ?? row.customId) === 'product:select') {
      for (const opt of row.options ?? []) {
        menu.push({ id: String(opt.value), label: clean(opt.label), price: money(opt.description)[0] ?? null,
          description: clean(opt.description), disabled: Boolean(row.disabled) });
      }
    }
    // A paused board has no menu. Its disabled buttons name the products instead.
    if (/^product:paused:/.test(row.custom_id ?? row.customId)) {
      menu.push({ id: String(row.custom_id ?? row.customId), label: clean(row.label), price: null, description: '', disabled: true });
    }
    for (const child of row.components ?? []) visit(child);
  }
  canonical(rows).forEach(visit);
  return { text, menu, amounts: text.flatMap(money) };
}

export function priceChangeKind(before, after) {
  const a = commercialView(before);
  const b = commercialView(after);
  const sorted = rows => [...rows].sort((x, y) => x.id.localeCompare(y.id));
  const diff = select => priceFingerprint(sorted(a.menu).map(select)) !== priceFingerprint(sorted(b.menu).map(select));
  if (diff(row => row.id)) return 'products';
  if (diff(row => row.price) || priceFingerprint(a.amounts) !== priceFingerprint(b.amounts)) return 'prices';
  if (priceFingerprint(a) !== priceFingerprint(b)) return 'content';
  return 'presentation';
}

export function entries(products = readWebCatalog(db)) {
  // No fallback to old guild-only products if the public catalog is empty.
  if (!products.length) throw Error('Empty web catalog');
  return buildPriceForumEntries(guildId, getGuildConfig(guildId), products);
}

export function owned(thread, message, botId, name) {
  return thread.guildId === guildId && thread.parentId === priceForumId && thread.name === name
    && thread.ownerId === botId && !thread.locked && message?.id === thread.id
    && message.author?.id === botId && !message.content && !message.attachments?.size
    && !message.embeds?.length && message.flags?.has(MessageFlags.IsComponentsV2)
    && message.components.some(row => row.components?.some(item => ['product:select', 'boost:price:edit'].includes(item.customId)
      || (item.disabled === true && /^product:paused:\d+$/.test(item.customId))));
}

const starter = thread => thread.messages.fetch({ message: thread.id, force: true });
export async function inspectPricePosts(posts, drafts, botId) {
  const pending = [];
  const issues = [];
  let presentation = 0;
  for (const { key, name, payloads } of drafts) {
    // Only report the configured board name. No Discord message text or IDs.
    const skip = reason => issues.push({ name, reason });
    const { thread, reason } = resolveForumPost(posts, { key, name }, botId, priceForumId);
    if (!thread) { skip(reason); continue; }
    if (payloads.length !== 1) { skip('Bảng giá cần chia thành nhiều trang'); continue; }
    const threadName = thread.name;
    const message = await starter(thread).catch(() => null);
    if (!message) { skip('Không đọc được bài mở đầu'); continue; }
    if (!owned(thread, message, botId, threadName)) { skip('Cần kiểm tra tác giả, bố cục hoặc menu chọn sản phẩm'); continue; }
    const before = priceFingerprint(message.components);
    const after = sentFingerprint(payloads[0].components);
    if (before === after) continue;
    const kind = priceChangeKind(message.components, sentComponents(payloads[0].components));
    if (kind === 'presentation') { presentation++; continue; }
    pending.push({ key, name, threadName, thread, before, after, kind, payload: payloads[0] });
  }
  const rank = { prices: 0, products: 1, content: 2 };
  pending.sort((a, b) => rank[a.kind] - rank[b.kind]);
  return { pending, skipped: issues.length, skippedGroups: issues.map(row => row.name), issues, presentation };
}

async function scan(guild, drafts) {
  if (guild?.id !== guildId) throw Error('Unexpected store');
  const forum = await guild.channels.fetch(priceForumId);
  if (forum?.type !== ChannelType.GuildForum || forum.id !== priceForumId) throw Error('Expected price forum');
  const result = await inspectPricePosts(await listForumPosts(forum), drafts, guild.client.user.id);
  issues = result.issues;
  pendingBoards = result.pending.map(({key,name,kind,payload})=>({
    key,name,kind,productId:Number(commercialView(payload.components).menu[0]?.id) || null,
  }));
  status = {
    status: 'checked', checkedAt: Date.now(), pending: result.pending.length, skipped: result.skipped,
    prices: result.pending.filter(row => row.kind === 'prices').length,
    products: result.pending.filter(row => row.kind === 'products').length,
    content: result.pending.filter(row => row.kind === 'content').length,
    presentation: result.presentation,
  };
  return result;
}

export async function rescanPrices(guild) {
  if (running || Date.now()-lastManualScan<60000) return false;
  lastManualScan = Date.now();
  // Full forum enumeration can take longer than the admin proxy timeout.
  void withPriceLock(async () => {
    try { await scan(guild,entries()); } catch { status={status:'unavailable'}; }
  });
  return true;
}
export function invalidatePriceScan() { status = {status:'waiting'}; }
// Read-only. Check prices locally every 5 minutes and query Discord only after changes or every 6h.
export function startPriceMonitor(client) {
  if (timer || config.guildId !== guildId) return;
  let last;
  const tick = async () => {
    timer = setTimeout(tick, 300000);
    timer.unref?.();
    if (running || !client.isReady()) return;
    running = true;
    try {
      const drafts = entries();
      const signature = priceFingerprint(drafts);
      if (signature === last && Date.now() - status.checkedAt < 21600000) return;
      await scan(client.guilds.cache.get(guildId), drafts);
      last = signature;
    } catch { status = { status: 'unavailable' }; }
    finally { running = false; }
  };
  timer = setTimeout(tick, 90000);
  timer.unref?.();
}

export function canApprovePrice(interaction) {
  return interaction.guildId === guildId && Boolean(interaction.user?.id)
    && (interaction.user.id === interaction.guild?.ownerId
      || config.ownerRoleIds.some(id => interaction.member?.roles?.cache?.has(id)));
}

export async function applyApprovedPrice(change, botId, getEntries = entries) {
  const thread = await change.thread.fetch(true);
  const message = await starter(thread);
  const current = getEntries().find(entry => entry.key === change.key);
  if (current?.name !== change.name || current.payloads.length !== 1
    || !resolveForumPost([thread], current, botId, priceForumId).thread
    || !owned(thread, message, botId, change.threadName)
    || sentFingerprint(current.payloads[0].components) !== change.after
    || priceFingerprint(message.components) !== change.before) throw Error('Preview expired');
  const archived = thread.archived;
  if (archived) await thread.setArchived(false);
  try {
    await message.edit({ components: current.payloads[0].components, allowedMentions: quiet });
    if (priceFingerprint((await starter(thread)).components) !== change.after) throw Error('Readback mismatch');
  } finally {
    if (archived) await thread.setArchived(true);
  }
}

export async function previewPriceSync(interaction) {
  const report = content => interaction.editReply({ content, components: [], allowedMentions: quiet });
  if (!canApprovePrice(interaction)) return report('Chỉ chủ shop được duyệt bảng giá thường của Cenar Store.');
  if (running) return report('Đang đối chiếu bảng giá. Vui lòng thử lại sau.');
  running = true;
  let done = 0;
  try {
    const { pending, issues, presentation } = await scan(interaction.guild, entries());
    const reasons = { prices: 'Mức tiền thay đổi', products: 'Danh sách sản phẩm thay đổi', content: 'Nội dung hoặc thứ tự thay đổi' };
    for (const change of pending) {
      const prefix = 'cenar-price-approve:' + interaction.id + ':' + change.key;
      // Show the actual Components V2 layout. Disable purchase actions in the private copy.
      const components = change.payload.components.map(builder => {
        const row = builder.toJSON();
        if (row.type === 1) row.components = row.components.map(item => ({ ...item, disabled: true }));
        return row;
      });
      const size = rows => rows.reduce((n, row) => n + 1 + size(row.components ?? []), 0);
      const actions = [{ type: 2, style: 3, label: 'Duyệt sửa bài này', custom_id: prefix + ':yes' }];
      // The largest board already uses 38 of Discord's 40 components.
      if (size(components) <= 37) actions.push({ type: 2, style: 2, label: 'Dừng', custom_id: prefix + ':stop' });
      components.push({ type: 1, components: actions });
      await report(change.name + ' · ' + reasons[change.kind] + ' · Còn ' + (pending.length - done) + ' bài cần duyệt. Chỉ sửa bài vừa xem, không tag. Tự dừng sau 60 giây.');
      const preview = await interaction.followUp({ components, allowedMentions: quiet,
        flags: MessageFlags.Ephemeral | MessageFlags.IsComponentsV2, fetchReply: true });
      const click = await preview.awaitMessageComponent({ time: 60000, filter: i =>
        i.user.id === interaction.user.id && [prefix + ':yes', prefix + ':stop'].includes(i.customId) }).catch(() => null);
      if (click) await click.deferUpdate();
      await interaction.webhook.deleteMessage(preview.id).catch(() => null);
      if (!click || !canApprovePrice(click) || click.customId !== prefix + ':yes') break;
      await applyApprovedPrice(change, interaction.client.user.id);
      pendingBoards = pendingBoards.filter(row=>row.key!==change.key);
      done++;
      status.pending = pending.length - done;
      status[change.kind]--;
      if (Date.now() - interaction.createdTimestamp > 720000) break;
    }
    return report('Đã sửa và kiểm tra ' + done + ' bài. Còn ' + (pending.length - done)
      + ' bài chờ duyệt. Giữ nguyên ' + presentation + ' bài chỉ khác trình bày.'
      + (issues.length ? '\nCần kiểm tra riêng\n' + issues.map(row => row.name + ' — ' + row.reason).join('\n').slice(0, 1750) : ''));
  } catch {
    status = { status: 'unavailable' };
    return report('Đã xác nhận ' + done + ' bài. Dừng vì không xác minh được dữ liệu. Chạy lại /product sync để đối chiếu.');
  } finally { running = false; }
}
