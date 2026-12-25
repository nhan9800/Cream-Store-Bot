import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ContainerBuilder, MessageFlags, SeparatorBuilder, SeparatorSpacingSize, SlashCommandBuilder, TextDisplayBuilder } from 'discord.js';
import { config } from '../config.js';
import { ctvPage } from '../services/commissionService.js';
import { getCtvSettings, isCustomerCtv, memberHasCtvRole } from '../services/ctvService.js';
import { getTelegramShopUsername } from '../telegram/index.js';
import { createEmojiResolver } from '../utils/emojiHelper.js';
import { STORE_ONE_GUILD_ID } from '../utils/locale.js';
import { accentFor } from '../utils/uiKit.js';

export const data = new SlashCommandBuilder().setName('ctv').setDescription('Mã, link và hoa hồng CTV của bạn');

const vnd = value => `${Number(value).toLocaleString('vi-VN')}đ`;
const day = value => `<t:${Math.floor(Date.parse(value) / 1000)}:d>`;
const STATE = {
  LOST: () => 'đơn đã hủy hoặc hoàn tiền', WAITING: row => `${vnd(row.amount)} · chờ hoàn thành`,
  HOLDING: row => `${vnd(row.amount)} · rút được từ ${day(row.readyAt)}`, READY: row => `${vnd(row.amount)} · đã được tính`,
};
const PAYOUT = { PENDING: 'chờ shop duyệt', PAID: 'đã chuyển', REJECTED: 'bị từ chối' };
const siteUrl = path => { try { return new URL(path, config.storeWebsiteUrl).href; } catch { return null; } };
export function referralLinks(code) {
  const username = getTelegramShopUsername();
  return { web: siteUrl(`/products?ctv=${code}`), telegram: username ? `https://t.me/${username}?start=ctv_${code}` : null };
}

function card(guildId, title, blocks, buttons = []) {
  const E = createEmojiResolver(guildId);
  const container = new ContainerBuilder().setAccentColor(accentFor('primary')).addTextDisplayComponents(new TextDisplayBuilder().setContent(`## ${E('cenar_ctv')} ${title}`));
  for (const block of blocks.filter(Boolean)) {
    container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small)).addTextDisplayComponents(new TextDisplayBuilder().setContent(block));
  }
  if (buttons.length) container.addActionRowComponents(new ActionRowBuilder().addComponents(buttons));
  return { components: [container], flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral, allowedMentions: { parse: [] } };
}

export async function execute(interaction) {
  const { guildId, user } = interaction;
  if (guildId !== STORE_ONE_GUILD_ID) return interaction.reply(card(guildId, 'CTV Cenar Store', ['Chương trình CTV chỉ có ở server Cenar Store.']));
  const { ctv_role_id: roleId, recruit_channel_id: recruit } = getCtvSettings(guildId);
  const page = ctvPage(guildId, user.id, { hasRole: roleId ? memberHasCtvRole(interaction.member, roleId) : isCustomerCtv(guildId, user.id) });
  if (!page.isCtv) {
    return interaction.reply(card(guildId, 'Bạn chưa là CTV', ['Điền form đăng ký với họ tên, số điện thoại và số Zalo. Shop duyệt xong, bạn sẽ có role CTV, mã và link riêng.', recruit && `Bạn cũng có thể đăng ký tại <#${recruit}>.`],
      [new ButtonBuilder().setCustomId('ctv:apply:start').setLabel('Đăng ký làm CTV').setStyle(ButtonStyle.Success), ...(siteUrl('/ctv') ? [new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Đăng ký trên website').setURL(siteUrl('/ctv'))] : [])]));
  }
  const links = referralLinks(page.code), wallet = siteUrl('/account/ctv');
  return interaction.reply(card(guildId, 'Trang CTV của bạn', [
    [`**Mã của bạn:** \`${page.code}\``, links.web && `**Link website:** ${links.web}`, links.telegram && `**Link Telegram:** ${links.telegram}`,
      '**Khách mua trong ticket:** nhờ khách gõ `/referral use`, hoặc báo mã cho nhân viên lúc tạo đơn.'].filter(Boolean).join('\n'),
    [`**Rút được:** ${vnd(Math.max(0, page.available))}`, `**Đang chờ:** ${vnd(page.waiting)}`, `**Đã nhận:** ${vnd(page.paid)}`, page.requested > 0 && `**Chờ shop duyệt:** ${vnd(page.requested)}`,
      page.available < 0 && `**Trừ vào kỳ sau:** ${vnd(-page.available)}, vì có đơn được hoàn tiền sau khi shop đã trả hoa hồng.`].filter(Boolean).join('\n'),
    page.orders.length ? page.orders.slice(0, 5).map(row => `\`${row.orderCode}\` ${row.productName.slice(0, 60)}\n${STATE[row.state](row)}`).join('\n') : 'Chưa có đơn nào từ mã của bạn.',
    page.payouts.length ? `**Lịch sử rút tiền**\n${page.payouts.slice(0, 3).map(row => `${day(row.requestedAt)} · ${vnd(row.amount)} · ${PAYOUT[row.status]}${row.reason ? `: ${row.reason}` : ''}`).join('\n')}` : null,
    `-# Hoa hồng ${page.percent.toLocaleString('vi-VN')}% số tiền khách trả, một số gói có mức riêng. Rút được sau ${page.holdDays} ngày kể từ khi đơn hoàn thành, tối thiểu ${vnd(page.minPayout)}. Khách bấm link được giữ ${page.linkDays} ngày. Đơn CTV tự mua, đơn mua giá CTV, đơn AutoBuy và đơn booking không tính hoa hồng.`,
  ], wallet ? [new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Rút tiền, xem tất cả đơn').setURL(wallet)] : []));
}
