import {
  ActionRowBuilder, MessageFlags, ModalBuilder, PermissionFlagsBits, SlashCommandBuilder,
  TextDisplayBuilder, TextInputBuilder, TextInputStyle,
} from 'discord.js';
import { MEMBER_ROLES } from '../config/membershipProgram.js';
import { getGuildConfig } from '../services/guildConfigService.js';
import { memberProgress, memberOrders, openMemberTickets } from '../services/memberCare.js';
import { memberHasVerificationRole, resolveVerificationRole } from '../services/verificationRoleService.js';
import { buildCommandInfoV2 } from '../utils/embeds.js';
import { careControls } from '../utils/careControls.js';
import { STORE_ONE_GUILD_ID } from '../utils/locale.js';

export const storeOnly = true;
export const data = new SlashCommandBuilder().setName('cenar')
  .setDescription('Bắt đầu mua hàng, xem thẻ VIP, tra đơn và tìm ticket của bạn.');

const privateFlags = MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral;
const mentions = { parse: [] };
const money = n => Number(n).toLocaleString('vi-VN') + 'đ';
const snowflake = id => /^\d{17,20}$/.test(id || '');
const date = value => value ? `<t:${value}:d>` : 'Chưa có ngày';
const site = 'https://cenarstore.xyz';
const states = new Map(Object.entries({
  PENDING_PAYMENT: 'Chờ thanh toán', PROCESSING: 'Đang xử lý', COMPLETED: 'Hoàn thành',
  WARRANTY_OPEN: 'Đang bảo hành', CANCELLED: 'Đã hủy', FAILED: 'Thất bại',
  REFUNDED: 'Đã hoàn tiền', REFUND_PENDING: 'Chờ hoàn tiền', DELIVERED: 'Đã giao',
}));
const kind = { ORDER: 'Mua hàng', WARRANTY: 'Bảo hành', SUPPORT: 'Hỗ trợ' };
const tierIcons = { explorer: 'search', active: 'gift', vip: 'star', elite: 'sparkles', diamond: 'diamond', ruby: 'crown' };
const fieldCode = 'member_order';
const visible = (channel, member) => !!member && channel?.permissionsFor?.(member)?.has(PermissionFlagsBits.ViewChannel);
const cleanName = name => String(name ?? '').replace(/<a?:\w+:\d+>/g, '')
  .replace(/[^\p{L}\p{M}\p{N} /.,+()\-]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 62) || 'Dịch vụ Cenar';

function homeCard(i, { icon, button, row }) {
  const { guild, guildId, user, member } = i;
  const verify = guild.channels.cache.find(c => (c.name?.includes('xác-minh') || c.name === 'verify') && visible(c, member));
  const verified = memberHasVerificationRole(member, resolveVerificationRole(guild));
  const links = openMemberTickets(guildId, user.id)
    .filter(t => snowflake(t.channel) && visible(guild.channels.cache.get(t.channel), member))
    .map(t => `${icon('ticket_open', 'ticket_open')} **${kind[t.kind]}**  ·  <#${t.channel}>`);
  const start = verified ? 'Bạn đã xác minh. Chọn gói phù hợp rồi gửi yêu cầu mua hàng.'
    : verify ? `Mở <#${verify.id}> để xác minh trước khi mua hàng.` : 'Bạn có thể xem bảng giá trước khi chọn gói.';
  return {
    title: `${icon('sparkles', 'icon_sparkle')} Chào bạn đến với Cenar`,
    subtitle: start,
    sections: [
      { title: `${icon('book', 'icon_doc')} Mua lần đầu`, content: [
        `${icon('num1', 'icon_search')} **Chọn gói** · Xem giá, thời hạn và điều kiện bảo hành.`,
        `${icon('num2', 'order_product')} **Mở ticket** · Ghi tên gói, số tháng và cách bạn muốn thanh toán.`,
        `${icon('num3', 'payment_money')} **Kiểm tra đơn** · Đối chiếu mã và số tiền trên QR trước khi chuyển.`,
      ].join('\n') },
      links.length && { title: `${icon('folder', 'icon_clipboard')} Ticket của bạn`, content: links.join('\n') },
      { title: `${icon('shield', 'verify_shield')} Giao dịch an toàn`,
        content: 'Chỉ trao đổi trong ticket của bạn. Giữ kín mật khẩu, OTP và mã dự phòng. Nếu đã chuyển tiền, hãy nhờ kiểm tra trước khi chuyển lại.' },
    ].filter(Boolean),
    actions: [row(button(site + '/products', 'Bảng giá', 'money', 'payment_money'),
      !verified && verify && button(`https://discord.com/channels/${guildId}/${verify.id}`, 'Xác minh', 'verified', 'verify_shield'))],
  };
}

function vipCard(i, { icon, button, row }, prefix, all) {
  const p = memberProgress(i.guildId, i.user.id);
  const tier = MEMBER_ROLES.find(r => r.key === p.current.key);
  const badge = r => icon(tierIcons[r.key], r.slot);
  const level = r => r.minSpent ? money(r.minSpent) : r.requireActivity ? 'Đơn đã trả đủ hoặc dịch vụ hợp lệ' : 'Sau xác minh';
  const target = !p.next ? 'Bạn đã đạt hạng cao nhất của Cenar Circle.'
    : p.next.requireOrder ? 'Đạt **Cenar Patron** sau đơn thanh toán đủ đầu tiên hoặc một hoạt động dịch vụ hợp lệ.'
    : `Còn **${money(p.remaining)}** để lên **${p.next.label}** · ${Math.min(99,p.progressPercent)}% chặng này`;
  const active = tier.requireActivity || tier.minSpent > 0 || memberHasVerificationRole(i.member, resolveVerificationRole(i.guild));
  const heading = active ? tier.label : 'Chờ xác minh';
  return {
    title: `${badge(tier)} ${all ? 'Các hạng Cenar Circle' : heading}`,
    subtitle: all ? 'Các mốc được tính bằng chi tiêu hợp lệ. Điểm tích lũy được theo dõi riêng.'
      : active ? target : 'Xác minh để mở hạng Cenar Explorer. ' + target,
    actions: all ? [] : [row(button(prefix + 'tiers', 'So sánh các hạng', 'trophy', 'icon_trophy'))],
    sections: all ? [...MEMBER_ROLES].reverse().map(r => ({
      title: `${badge(r)} ${r.label}${r.key === tier.key && active ? '  ·  Hạng của bạn' : ''}`,
      content: `**${level(r)}**\n${r.perks.join(' ')}`,
    })) : [
      { title: `${icon('wallet', 'payment_money')} Tích lũy hợp lệ  ·  ${money(p.totalSpent)}`,
        content: `Đơn hàng **${money(p.orderSpent)}**  ·  Dịch vụ **${money(p.serviceSpent)}**\n${icon('gold', 'icon_gold')} Điểm khả dụng **${p.points.toLocaleString('vi-VN')}**  ·  Dùng \`/loyalty history\` để xem lịch sử.` },
      { title: `${icon('celebrate', 'icon_sparkle')} ${active ? 'Quyền lợi của bạn' : 'Sau khi xác minh'}`,
        content: tier.perks.map((perk,n)=>`${icon('num'+(n+1),'status_check')} ${perk}`).join('\n') },
      { content: '-# Hạng tính theo giao dịch của tài khoản Discord này. Vai trò trên máy chủ có thể cập nhật sau.' },
    ],
  };
}

function orderCard(i, { icon, button, row }, prefix, options) {
  const r = memberOrders(i.guildId, i.user.id, options);
  const sections = r.rows.map((o, n) => {
    const code = /^[A-Z0-9_-]{3,32}$/.test(o.code || '') ? o.code : null;
    const lines = [`**${cleanName(o.product)}** · ${money(o.amount)}`,
      `${icon('created', 'icon_calendar')} Đặt ${date(o.created)}`];
    if (o.expiry && ['COMPLETED','WARRANTY_OPEN','DELIVERED'].includes(o.status)) lines.push(`Hết hạn ${date(o.expiry)}`);
    if (snowflake(o.channel) && visible(i.guild.channels.cache.get(o.channel), i.member)) lines.push(`<#${o.channel}>`);
    if (code) lines.push(`[Chi tiết trên web](${site}/orders/${code})`);
    return { title: `${icon('num'+(n+1),'order_product')} ${code || 'Đơn hàng'}  ·  ${states.get(o.status) || 'Cần kiểm tra'}`,
      content: lines[0] + '\n' + lines.slice(1).join('  ·  ') };
  });
  const actions = [row(
    !r.lookup && r.page > 0 && button(prefix+'orders:'+(r.page-1), 'Trước', 'history', 'icon_left'),
    button(prefix+'find', 'Tìm theo mã', 'scan', 'icon_search'),
    !r.lookup && r.page+1 < r.pages && button(prefix+'orders:'+(r.page+1), 'Tiếp', 'next', 'icon_next'),
  )];
  if (!sections.length) sections.push({ title: `${icon('empty','icon_search')} ${r.lookup ? 'Không tìm thấy đơn của bạn' : 'Bạn chưa có đơn tại đây'}`,
    content: 'Kiểm tra lại mã đơn và tài khoản Discord đã dùng khi mua. Chọn **Hỗ trợ** nếu cần shop đối chiếu.' });
  return {
    title: `${icon('receipt','icon_doc')} ${r.lookup ? 'Kết quả tra cứu' : 'Đơn của tôi  ·  '+r.count}`,
    subtitle: r.lookup ? 'Chỉ hiện đơn gắn với tài khoản của bạn.' : `Mới nhất trước  ·  Trang ${r.page+1}/${r.pages}`,
    sections, actions,
  };
}

export function memberPanel(i, view = 'home', options = {}) {
  const ui = careControls(i.guildId);
  const { button, row } = ui;
  const prefix = `care:${i.user.id}:`;
  const card = view === 'home' ? homeCard(i, ui) : view === 'vip' || view === 'tiers'
    ? vipCard(i, ui, prefix, view === 'tiers') : orderCard(i, ui, prefix, options);
  const { actions, ...info } = card;
  const payload = buildCommandInfoV2({ ...info, guildId: i.guildId, timestamp: false });
  const panelId = getGuildConfig(i.guildId)?.ticket_panel_channel_id;
  const canOpen = panelId && visible(i.guild.channels.cache.get(panelId), i.member);
  const nav = row(button(prefix+'home', 'Bắt đầu', 'home', 'icon_shop', view === 'home'),
    button(prefix+'vip', 'Thẻ VIP', 'diamond', 'icon_gem', view === 'vip'),
    button(prefix+'orders', 'Đơn của tôi', 'tracking', 'icon_clipboard', view === 'orders' && !options.page));
  if (!canOpen) payload.components[0].addTextDisplayComponents(
    new TextDisplayBuilder().setContent(`-# ${ui.icon('info','status_info')} Nếu chưa thấy nút tạo ticket, hãy kiểm tra xác minh và quyền xem kênh hỗ trợ.`));
  if (canOpen) actions.push(row(
    button('ticket:intake:open:order', 'Mua hàng', 'checkout', 'order_product'),
    button('ticket:intake:open:support', 'Hỗ trợ', 'support', 'panel_support'),
    button('ticket:intake:open:warranty', 'Bảo hành', 'shield', 'panel_warranty'),
  ));
  return { ...payload, components: [...payload.components, nav, ...actions], allowedMentions: mentions };
}

function deny(i) {
  return i.reply({ content:'Hãy mở lại /cenar trong Cenar Store bằng tài khoản của bạn.',
    flags: MessageFlags.Ephemeral, allowedMentions: mentions });
}
export function openMemberPanel(i, view = 'home') {
  if (i.guildId !== STORE_ONE_GUILD_ID || !snowflake(i.user?.id)) return deny(i);
  return i.reply({ ...memberPanel(i, view), flags: privateFlags });
}
export const execute = i => openMemberPanel(i);

export function handleMemberCare(i) {
  if (i.guildId !== STORE_ONE_GUILD_ID || !snowflake(i.user?.id)) return deny(i);
  if (i.customId === 'care:start' && i.isButton() && i.message?.author?.id === i.client.user.id) return execute(i);
  const match = /^care:(\d{17,20}):(home|vip|tiers|orders|find|lookup)(?::(\d{1,7}))?$/.exec(i.customId);
  if (!match || match[1] !== i.user.id || !i.message?.flags?.has?.(MessageFlags.Ephemeral)
    || i.message.author?.id !== i.client.user.id || (match[3] && match[2] !== 'orders')) return deny(i);
  const view = match[2];
  if (view === 'lookup' && i.isModalSubmit() && i.isFromMessage()) {
    return i.update(memberPanel(i, 'lookup', { code: i.fields.getTextInputValue(fieldCode) || '' }));
  }
  if (!i.isButton() || view === 'lookup') return deny(i);
  if (view === 'find') {
    const field = new TextInputBuilder().setCustomId(fieldCode).setLabel('Mã đơn của bạn')
      .setPlaceholder('Ví dụ CN_123456 hoặc CR_123456').setMinLength(3).setMaxLength(32)
      .setStyle(TextInputStyle.Short).setRequired(true);
    return i.showModal(new ModalBuilder().setTitle('Tra cứu đơn hàng').setCustomId(`care:${i.user.id}:lookup`)
      .addComponents(new ActionRowBuilder().addComponents(field)));
  }
  return i.update(memberPanel(i, view, { page: Number(match[3] || 0) }));
}
