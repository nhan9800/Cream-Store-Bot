import {
  ActionRowBuilder, MessageFlags, ModalBuilder, PermissionFlagsBits, SlashCommandBuilder,
  TextDisplayBuilder, TextInputBuilder, TextInputStyle,
} from 'discord.js';
import { MEMBER_ROLES } from '../config/membershipProgram.js';
import { getGuildConfig } from '../services/guildConfigService.js';
import { memberProgress, memberOrders, memberPointHistory, openMemberTickets } from '../services/memberCare.js';
import { creditForPoints } from '../services/loyaltyService.js';
import { canRequestWarranty, WARRANTY_ORDER_CODE } from '../utils/warrantyIntakeView.js';
import { memberHasVerificationRole, resolveVerificationRole } from '../services/verificationRoleService.js';
import { buildCommandInfoV2 } from '../utils/embeds.js';
import { careControls } from '../utils/careControls.js';
import { nitroCard } from '../utils/memberNitroCard.js';
import { setNitroInbox, upcomingNitro } from '../services/memberNitro.js';
import { STORE_ONE_GUILD_ID } from '../utils/locale.js';
import { coverageText } from '../utils/orderCoverage.js';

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
const canView = (i, id) => snowflake(id) && visible(i.guild.channels.cache.get(id), i.member);
const canOpenTicket = i => canView(i, getGuildConfig(i.guildId)?.ticket_panel_channel_id);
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
        `${icon('num1', 'icon_search')} **Chọn gói** · Mở bài sản phẩm trong bảng giá và chọn đúng tên gói ở menu.`,
        `${icon('num2', 'order_product')} **Kiểm tra đơn** · Xem thời hạn, bảo hành và tổng tiền. Bước này chưa tạo đơn, chưa trừ tiền.`,
        `${icon('num3', 'payment_money')} **Thanh toán** · Trả bằng ví hoặc QR, shop giao hàng trong ticket riêng của bạn.`,
      ].join('\n') },
      links.length && { title: `${icon('folder', 'icon_clipboard')} Ticket của bạn`, content: links.join('\n') },
      { title: `${icon('shield', 'verify_shield')} Giao dịch an toàn`,
        content: 'Chỉ trao đổi trong ticket của bạn, không gửi mật khẩu hay mã ở kênh chung hoặc tin nhắn riêng. Đơn Nitro, Decor cần mã dự phòng Discord: gửi trong ticket của đơn, xong đơn thì tạo bộ mã mới. Nếu đã chuyển tiền, hãy nhờ kiểm tra trước khi chuyển lại.' },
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
    actions: all ? [] : [row(button(prefix + 'points', 'Lịch sử điểm', 'history', 'icon_history'),
      button(prefix + 'tiers', 'So sánh các hạng', 'trophy', 'icon_trophy'))],
    sections: all ? [...MEMBER_ROLES].reverse().map(r => ({
      title: `${badge(r)} ${r.label}${r.key === tier.key && active ? '  ·  Hạng của bạn' : ''}`,
      content: `**${level(r)}**\n${r.perks.join(' ')}`,
    })) : [
      { title: `${icon('wallet', 'payment_money')} Tích lũy hợp lệ  ·  ${money(p.totalSpent)}`,
        content: `Đơn hàng **${money(p.orderSpent)}**  ·  Dịch vụ **${money(p.serviceSpent)}**` },
      { title: `${icon('gold','icon_gold')} ${p.points.toLocaleString('vi-VN')} điểm khả dụng`,
        content: p.points ? `Có thể đổi **${money(creditForPoints(p.points))}** vào ví. Xem **Lịch sử điểm** để kiểm tra từng giao dịch.`
          : `Mỗi điểm tích được có thể đổi lấy **${money(creditForPoints(1))}** vào ví.` },
      { title: `${icon('celebrate', 'icon_sparkle')} ${active ? 'Quyền lợi của bạn' : 'Sau khi xác minh'}`,
        content: tier.perks.map((perk,n)=>`${icon('num'+(n+1),'status_check')} ${perk}`).join('\n') },
      { title: `${icon('gift','icon_gift')} Quà sinh nhật từ hạng Select`,
        content: `[Nhận mã 20.000đ](${site}/account#quyen-loi) cho đơn từ 200.000đ trong tháng sinh. Mỗi năm một lần.` },
      { content: '-# Hạng tính theo giao dịch của tài khoản Discord này. Vai trò trên máy chủ có thể cập nhật sau.' },
    ],
  };
}

function pointsCard(i, { icon, button, row }, prefix, page) {
  const p = memberPointHistory(i.guildId, i.user.id, page);
  const entries = p.rows.map(t => {
    const order = t.type === 'ORDER_COMPLETE' || t.type === 'ORDER_CANCEL';
    const label = t.type === 'ORDER_COMPLETE' ? 'Hoàn thành đơn' : t.type === 'ORDER_CANCEL' ? 'Hủy đơn'
      : t.type === 'REDEEM' ? 'Đổi điểm' : 'Điều chỉnh điểm';
    const code = order && WARRANTY_ORDER_CODE.test(t.code || '') ? ' `' + t.code + '`' : '';
    const mark = t.points > 0 ? icon('gold','icon_gold') : icon('history','icon_history');
    return `${mark} **${t.points > 0 ? '+' : ''}${t.points.toLocaleString('vi-VN')} điểm**  ·  ${label}${code}\n-# ${t.created ? `<t:${t.created}:f>` : 'Chưa có ngày'}`;
  });
  return {
    title: `${icon('history','icon_history')} Lịch sử điểm`,
    subtitle: p.points ? `**${p.points.toLocaleString('vi-VN')} điểm** khả dụng  ·  Có thể đổi **${money(creditForPoints(p.points))}** vào ví`
      : 'Bạn chưa có điểm khả dụng.',
    sections: [
      { title: p.count ? `Mới nhất trước  ·  Trang ${p.page + 1}/${p.pages}` : 'Chưa có giao dịch điểm',
        content: entries.join('\n\n') || 'Khi đơn hàng được cộng điểm, bạn sẽ thấy giao dịch tại đây.' },
      { title: `${icon('wallet','payment_money')} 1 điểm = ${money(creditForPoints(1))}`,
        content: 'Để đổi điểm vào ví, dùng `/loyalty redeem` và nhập số điểm muốn đổi.' },
    ],
    actions: p.pages > 1 ? [row(
      p.page > 0 && button(prefix+'points:'+(p.page-1), 'Trước', 'history', 'icon_left'),
      p.page+1 < p.pages && button(prefix+'points:'+(p.page+1), 'Tiếp', 'next', 'icon_next'),
    )] : [],
  };
}

const refundLine = ({ stage, amount, at }, code) => (stage === 'PAID' ? `Đã hoàn **${money(amount)}** ${date(at)}`
  : stage === 'READY_TO_PAY' ? `Shop đã nhận tài khoản, sẽ chuyển **${money(amount)}**`
    : `Dự kiến hoàn **${money(amount)}**. Dùng \`/hoan-tien ma_don:${code}\` để xem bảng tính và xác nhận`);

function orderCard(i, { icon, button, row }, prefix, options, canOpen) {
  const r = memberOrders(i.guildId, i.user.id, options);
  const sections = r.rows.map((o, n) => {
    const code = WARRANTY_ORDER_CODE.test(o.code || '') ? o.code : null;
    const lines = [`**${cleanName(o.product)}** · ${money(o.amount)}`,
      `${icon('created', 'icon_calendar')} Đặt ${date(o.created)}`];
    if (o.expiry && ['COMPLETED','WARRANTY_OPEN','DELIVERED'].includes(o.status)) lines.push(`Hết hạn ${date(o.expiry)}`);
    const coverage = ['PENDING_PAYMENT','PROCESSING','COMPLETED','WARRANTY_OPEN','DELIVERED'].includes(o.status) && coverageText(o);
    if (coverage) lines.push(`Bảo hành: ${coverage}`);
    if (o.refund && code) lines.push(refundLine(o.refund, code));
    let actionButton;
    if (o.warrantyChannel) {
      if (canView(i, o.warrantyChannel)) {
        actionButton = button(`https://discord.com/channels/${i.guildId}/${o.warrantyChannel}`, 'Mở ticket', 'ticket_open', 'ticket_open');
      } else lines.push('Đã có ticket bảo hành. Chọn **Hỗ trợ** để kiểm tra quyền xem.');
    } else {
      if (canView(i, o.channel)) lines.push(`<#${o.channel}>`);
      if (canOpen && code && canRequestWarranty(o.status)) {
        actionButton = button(prefix+'warranty:'+code, 'Bảo hành', 'shield', 'panel_warranty');
      }
    }
    if (code) lines.push(`[Chi tiết trên web](${site}/orders/${code})`);
    return { title: `${icon('num'+(n+1),'order_product')} ${code || 'Đơn hàng'}  ·  ${states.get(o.status) || 'Cần kiểm tra'}`,
      content: lines[0] + '\n' + lines.slice(1).join('  ·  '), actionButton };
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
  const canOpen = canOpenTicket(i);
  const inPlans = view === 'plans' || view === 'cycles';
  const reportTarget = code => {
    const order = memberOrders(i.guildId, i.user.id, {code}).rows[0];
    if (canView(i,order?.warrantyChannel)) return `https://discord.com/channels/${i.guildId}/${order.warrantyChannel}`;
    if (!canOpen) return site+'/orders/'+code+'#support';
    return !order?.warrantyChannel && canRequestWarranty(order?.status) && WARRANTY_ORDER_CODE.test(code)
      ? prefix+'warranty:'+code : 'ticket:intake:open:support';
  };
  const card = view === 'home' ? homeCard(i, ui)
    : inPlans ? nitroCard(i,ui,prefix,options.page,view==='cycles',reportTarget)
    : view === 'vip' || view === 'tiers' ? vipCard(i, ui, prefix, view === 'tiers')
    : view === 'points' ? pointsCard(i, ui, prefix, options.page)
    : orderCard(i, ui, prefix, options, canOpen);
  if (view === 'home') {
    const due = upcomingNitro(i.guildId,i.user.id);
    if (due.length) card.sections.unshift({title:ui.icon('reminder')+' Lịch Nitro · '+due.length+' gói cần theo dõi',
      content:(due[0].reminder ? 'Kỳ gần nhất trong vòng **'+({'24h':'24 giờ','3d':'3 ngày','7d':'7 ngày'})[due[0].reminder]+'**. ' :
        'Có kỳ đang chờ shop xác nhận. ')+'Mở **Gói của tôi** để xem lịch.'});
  }
  const { actions, ...info } = card;
  const payload = buildCommandInfoV2({ ...info, guildId: i.guildId, timestamp: false });
  const nav = row(button(prefix+'home', 'Bắt đầu', 'home', 'icon_shop', view === 'home'),
    button(prefix+'vip', 'Thẻ VIP', 'diamond', 'icon_gem', view === 'vip'),
    button(prefix+'orders', 'Đơn của tôi', 'tracking', 'icon_clipboard', view === 'orders' && !options.page),
    button(prefix+'plans', 'Gói của tôi', 'gift', 'icon_gift', inPlans && !options.page && view === 'plans'));
  if (!canOpen) payload.components[0].addTextDisplayComponents(
    new TextDisplayBuilder().setContent(`-# ${ui.icon('info','status_info')} Nếu chưa thấy nút tạo ticket, hãy kiểm tra xác minh và quyền xem kênh hỗ trợ.`));
  if (canOpen && !inPlans) actions.push(row(
    button('ticket:intake:open:order', 'Mua hàng', 'checkout', 'order_product'),
    button('ticket:intake:open:support', 'Hỗ trợ', 'support', 'panel_support'),
    !['orders', 'lookup'].includes(view) && button('ticket:intake:open:warranty', 'Bảo hành', 'shield', 'panel_warranty'),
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
  const match = /^care:(\d{17,20}):(home|vip|tiers|points|orders|find|lookup|warranty|plans|cycles|notify|mute)(?::([^:]+))?$/.exec(i.customId);
  if (!match || match[1] !== i.user.id || !i.message?.flags?.has?.(MessageFlags.Ephemeral)
    || i.message.author?.id !== i.client.user.id) return deny(i);
  const [, , view, arg] = match;
  if (view === 'warranty') {
    if (!i.isButton() || !WARRANTY_ORDER_CODE.test(arg || '') || !canOpenTicket(i)) return deny(i);
    // A ticket may have opened since this card was shown. Refresh the matching order instead of asking twice.
    const order = memberOrders(i.guildId, i.user.id, { code: arg }).rows[0];
    if (order?.warrantyChannel) return i.update(memberPanel(i, 'lookup', { code: arg }));
    return import('../events/ticketIntakeHandlers.js').then(({ promptWarrantyIssue }) => promptWarrantyIssue(i, arg));
  }
  if (arg && (!['orders','points','plans','cycles','notify','mute'].includes(view) || !/^\d{1,7}$/.test(arg))) return deny(i);
  if (view==='notify' || view==='mute') {
    if (!arg || !i.isButton() || !setNitroInbox(i.guildId,i.user.id,view==='notify')) return deny(i);
    return i.update(memberPanel(i,'plans',{page:Number(arg)}));
  }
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
  return i.update(memberPanel(i, view, { page: Number(arg || 0) }));
}
