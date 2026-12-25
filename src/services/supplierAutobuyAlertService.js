import { createHash } from 'node:crypto';
import { ContainerBuilder, MessageFlags, PermissionFlagsBits as P, SeparatorBuilder, TextDisplayBuilder, ChannelType } from 'discord.js';
import { STORE_ONE_GUILD_ID as STORE } from '../utils/locale.js';
import { telegramQueueStatusSql } from '../utils/telegramCustomer.js';
import { createEmojiResolver } from '../utils/emojiHelper.js';
import { withUniqueCustomEmoji } from '../utils/uniqueCustomEmoji.js';
import { resolveReminderChannel } from './reminderRoutingService.js';
import { getGuildConfig } from './guildConfigService.js';

const KEY = 'autobuy:manager-digest:v1:' + STORE;
const LIMIT_MS = 15 * 60000;
const label = key => key === 'cdkvietnam' ? 'CDK Việt Nam' : 'Dopermind';
const reason = {
  WAITING_SUPPLIER_FUNDS: 'Chờ nạp nguồn', WAITING_STOCK: 'Chờ hàng',
  DELIVERY_PENDING: 'Chờ nhận riêng', UNKNOWN: 'Cần đối soát', RECONCILING: 'Đang đối soát',
  REVIEW: 'Cần kiểm tra', BLOCKED: 'Cần kiểm tra', TELEGRAM_MANUAL: 'Telegram, chờ bạn giao',
};

export function readSupplierBacklog(db, now) {
  const where = `FROM orders o JOIN supplier_autobuy_intents i ON i.order_code=o.order_code
    AND i.guild_id=o.guild_id AND i.customer_id=o.customer_id
    WHERE o.guild_id=? AND o.fulfillment_mode='SUPPLIER' AND o.payment_status='PAID'
    AND o.status='PROCESSING' AND i.status!='DELIVERED' AND julianday(o.paid_at)<=julianday(?)`;
  const params = [STORE, new Date(now - LIMIT_MS).toISOString()];
  const count = db.prepare('SELECT COUNT(*) AS n ' + where).get(...params).n;
  const oldest = count ? db.prepare(`SELECT o.order_code AS code,${telegramQueueStatusSql('o.customer_id', 'i.status')} AS status,i.provider ${where}
    ORDER BY julianday(o.paid_at),o.order_code LIMIT 8`).all(...params) : [];
  return { count, oldest };
}

export function restrictedToManagers(channel, guild, managerRole, botId) {
  const overwrites = channel?.permissionOverwrites?.cache;
  if (guild?.id !== STORE || channel?.guildId !== STORE || channel.type !== ChannelType.GuildText
    || !overwrites?.get(STORE)?.deny?.has(P.ViewChannel, false)
    || !channel.permissionsFor(botId)?.has([P.ViewChannel, P.SendMessages, P.ReadMessageHistory])) return false;
  for (const entry of overwrites.values()) {
    if (!entry.allow.has(P.ViewChannel, false)) continue;
    if (entry.id === STORE) return false;
    if ([botId, guild.ownerId, managerRole].includes(entry.id)) continue;
    const permissions = guild.roles.cache.get(entry.id)?.permissions;
    if (!permissions?.has(P.ManageGuild)) return false;
  }
  return true;
}

export function supplierRiskSummary(snapshot) {
  if (snapshot?.status !== 'READY') return '';
  const signals = [
    [snapshot.outOfStockCount, 'gói hết hàng'],
    [snapshot.changedCostCount, 'gói đổi giá nhập trong 60 phút'],
    [snapshot.blockedReasons?.NO_PROFITABLE_PRICE, 'gói bị chặn do không đạt biên lợi nhuận hoặc vượt trần giá'],
  ];
  return signals.filter(([n]) => Number.isSafeInteger(n) && n > 0)
    .map(([count, text]) => count + ' ' + text).join(' · ');
}

export function buildManagerDigest({ count, oldest, pricing }) {
  const E = createEmojiResolver(STORE);
  const card = new ContainerBuilder().setAccentColor(count || pricing.length ? 0xe8b977 : 0x41b899)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`## ${E('panel_order')} AutoBuy · Theo dõi vận hành`))
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent([
      `${E('icon_clock')} **${count} đơn đã trả tiền chờ từ 15 phút**`,
      ...oldest.filter(r => /^CN_\d{6,12}$/.test(r.code)).map(r =>
        `${E('order_id')} **${r.code}** · ${label(r.provider)} · ${reason[r.status] || 'Đang xử lý'}`),
      ...pricing.map(p => `${E('status_warn')} **${label(p.provider)}** · ${p.message}`),
      count ? '-# Kiểm tra đơn và giao dịch gốc trước khi xử lý. Không mua lại đơn đang đối soát.' : '',
    ].filter(Boolean).join('\n')));
  return withUniqueCustomEmoji({ components: [card], flags: MessageFlags.IsComponentsV2,
    allowedMentions: { parse: [], users: [], roles: [], repliedUser: false } }, { guildId: STORE, seed: KEY });
}

// One private operations card. Never fall back to a DM, a public log or a
// second send after an ambiguous REST outcome. Only counts go to health.
export function createSupplierMonitor({ db, health, now = Date.now, settings = getGuildConfig,
  resolve = resolveReminderChannel, warn = console.warn }) {
  let busy = false, next = 0, previous = '', state = { status: 'IDLE', overdue: 0 };
  const inspect = async client => {
    if (busy || now() < next) return;
    busy = true;
    try {
      const { count, oldest } = readSupplierBacklog(db, now());
      const pricing = [];
      for (const provider of ['cdkvietnam', 'dopermind']) {
        const p = health(provider);
        if (!p?.enabled) continue;
        const risk = supplierRiskSummary(p);
        if (risk) pricing.push({ provider, message: risk });
        if (p.pricingStatus === 'EXPIRING' && Number.isFinite(Date.parse(p.nextReferenceExpiry)))
          pricing.push({ provider, message: `Cần rà giá trước <t:${Math.floor(Date.parse(p.nextReferenceExpiry)/1000)}:f>` });
        else if (p.pricingStatus === 'NO_OFFERS') pricing.push({ provider, message: 'Hết gói đủ điều kiện bán' });
        else if (p.status === 'UNAVAILABLE') pricing.push({ provider, message: 'Cần kiểm tra kết nối nguồn' });
      }
      const digest = { count, oldest, pricing };
      const signature = createHash('sha256').update(JSON.stringify(digest)).digest('hex');
      const saved = JSON.parse(db.prepare('SELECT value FROM system_settings WHERE key=?').get(KEY)?.value || '{}');
      const active = count > 0 || pricing.length > 0;
      state = { status: 'READY', overdue: count, pricingWarnings: pricing.length };
      if ((signature === saved.signature && saved.messageId) || (!active && !saved.messageId && !saved.pending)) return;
      if (active && previous !== signature) warn('[AUTOBUY-ATTENTION]', { overdue: count, pricingWarnings: pricing.length });
      previous = signature;
      if (saved.pending) { state.status = 'CHECK_PREVIOUS_SEND'; return; }
      const guild = client.guilds.cache.get(STORE);
      const config = settings(STORE);
      const channel = guild && await resolve(client, guild, config);
      if (!restrictedToManagers(channel, guild, config?.manager_role_id, client.user.id)) {
        state.status = 'NO_PRIVATE_ADMIN_CHANNEL'; next = now() + 300000; return;
      }
      const persist = record => db.prepare(`INSERT INTO system_settings(key,value) VALUES(?,?)
        ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=CURRENT_TIMESTAMP`).run(KEY, JSON.stringify(record));
      const card = buildManagerDigest(digest);
      if (saved.messageId) {
        if (channel.id !== saved.channelId) throw new Error('ROUTE_CHANGED');
        const message = await channel.messages.fetch(saved.messageId);
        if (message.author.id !== client.user.id || message.webhookId) throw new Error('INVALID_DIGEST');
        await message.edit(card);
      } else {
        persist({ pending: true });
        const sent = await channel.send({ ...card, flags: card.flags | MessageFlags.SuppressNotifications });
        saved.messageId = sent.id;
      }
      persist({ channelId: channel.id, messageId: saved.messageId, signature });
    } catch {
      state.status = 'CHECK_REQUIRED';
      warn('[AUTOBUY-MONITOR] CHECK_REQUIRED');
      next = now() + 300000;
    } finally { busy = false; }
  };
  return { inspect, getHealth: () => ({ ...state }) };
}
