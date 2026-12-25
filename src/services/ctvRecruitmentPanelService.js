import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  MessageFlags,
  SeparatorBuilder,
  SeparatorSpacingSize,
  TextDisplayBuilder,
} from 'discord.js';
import { config } from '../config.js';
import { commissionSettings } from './commissionService.js';
import {
  getCtvRecruitmentSnapshot,
  getCtvSettings,
  setCtvRecruitmentFullNotice,
  setCtvRecruitmentMessage,
} from './ctvService.js';
import { createEmojiResolver } from '../utils/emojiHelper.js';
import { isInternationalGuild } from '../utils/locale.js';
import { accentFor } from '../utils/uiKit.js';

const STORE_ONE_GUILD_ID = '1282637033340403754';
export const STORE_ONE_MEMBER_ROLE_ID = '1282638730812854345';

export function buildCtvRecruitmentPayload(guildId, references = {}, suppliedSnapshot = null) {
  const E = createEmojiResolver(guildId);
  const snapshot = suppliedSnapshot || getCtvRecruitmentSnapshot(guildId);
  const international = isInternationalGuild(guildId);
  const announcementRoleId = references.announcementRoleId
    || (guildId === STORE_ONE_GUILD_ID ? STORE_ONE_MEMBER_ROLE_ID : null);
  const announcementMention = announcementRoleId ? `<@&${announcementRoleId}>` : null;
  const sparkle = E('ctv_sparkle', '<a:cenar_starxoay:1481141954346483845>');
  const gift = E('ctv_gift', '<:cenar_sale_gift:1534852792295100436>');
  const notes = E('ctv_notes', '<:cenar_34562snoopypencil:1282641307742900225>');
  const arrow = E('ctv_arrow', '<a:cenar_arrow2:1367139234833498113>');
  const verified = E('cenar_verified');
  const boost = E('brand_boost');
  const warning = E('status_warn');
  const blocked = E('status_cross');
  const totalLabel = String(snapshot.capacity || 0).padStart(2, '0');
  const remainingLabel = String(snapshot.remaining ?? 0).padStart(2, '0');

  const limited = snapshot.active && !snapshot.isClosed;
  const terms = commissionSettings(guildId);
  const percent = (terms.rate_bp / 100).toLocaleString('vi-VN');

  const hero = new ContainerBuilder().setAccentColor(accentFor(snapshot.isFull ? 'danger' : 'success'));
  const rules = new ContainerBuilder().setAccentColor(accentFor('warning'));

  if (international) {
    hero.addTextDisplayComponents(new TextDisplayBuilder().setContent([
      `# ${sparkle} CENAR AFFILIATE RECRUITMENT`,
      snapshot.active
        ? `> ${snapshot.isFull ? blocked : verified} **${snapshot.isFull ? `FILLED · ${totalLabel}/${totalLabel}` : `${remainingLabel}/${totalLabel} OPENINGS LEFT`}**`
        : `> ${verified} Applications are currently open.`,
      '',
      `### ${gift} BENEFITS`,
      `${gift} Private affiliate pricing with a clear resale margin and no inventory commitment.`,
      `${arrow} Automatic affiliate pricing, dedicated order logs and prioritized order handling.`,
      `${notes} Private price board, team discussion area and product/update support.`,
      `${boost} Qualified affiliates can open multiple order tickets to keep customer orders separate.`,
    ].join('\n')));
    rules.addTextDisplayComponents(new TextDisplayBuilder().setContent([
      `## ${warning} EXPECTATIONS`,
      `${verified} Maintain a clear customer source and provide responsible after-sales support.`,
      `${arrow} Keep customer orders separated, accurate and traceable through the bot.`,
      `${blocked} No scams, impersonation, misleading claims or sharing private affiliate pricing/data.`,
      `-# Applications are reviewed manually. Approval consumes one opening and updates this panel immediately.`,
    ].join('\n')));
  } else {
    hero.addTextDisplayComponents(new TextDisplayBuilder().setContent([
      `# ${sparkle} CENAR STORE · ${limited ? `TUYỂN THÊM ${totalLabel} CTV` : 'TUYỂN CỘNG TÁC VIÊN'}`,
      announcementMention,
      limited
        ? `> ${snapshot.isFull ? blocked : verified} **${snapshot.isFull ? `ĐÃ TUYỂN ĐỦ · ${totalLabel}/${totalLabel} VỊ TRÍ` : `CÒN ${remainingLabel}/${totalLabel} VỊ TRÍ` }**`
        : snapshot.isClosed ? `> ${blocked} **TẠM ĐÓNG · CHƯA NHẬN HỒ SƠ MỚI**` : `> ${verified} **ĐANG MỞ · KHÔNG GIỚI HẠN SỐ LƯỢNG**`,
      '',
      `### ${gift} HOA HỒNG QUA LINK RIÊNG`,
      `${arrow} Mỗi CTV có **link riêng** cho website và bot Telegram.`,
      `${verified} Khách bấm link của bạn rồi mua, hệ thống **tự nhận ra** và cộng **${percent}% số tiền khách trả** cho bạn.`,
      `${verified} Khách được tính cho bạn trong **${terms.link_days} ngày**, mua nhiều đơn vẫn có hoa hồng.`,
      `${boost} Đơn hoàn thành ${terms.hold_days} ngày là rút được, từ ${terms.min_payout.toLocaleString('vi-VN')}đ mỗi lần. Shop chuyển khoản cho bạn.`,
      `${notes} Gõ \`/ctv\` để lấy link, xem đơn và hoa hồng của mình.`,
      '-# Một số gói có mức riêng. Đơn mua giá CTV, đơn tự mua, AutoBuy và booking không có hoa hồng.',
    ].join('\n')));
    hero.addSeparatorComponents(new SeparatorBuilder().setDivider(false).setSpacing(SeparatorSpacingSize.Small));
    hero.addTextDisplayComponents(new TextDisplayBuilder().setContent([
      `### ${gift} QUYỀN LỢI CTV`,
      `${gift} Muốn tự bán: mua theo **bảng giá CTV riêng**, tự đặt giá và giữ phần chênh lệch.`,
      `${arrow} Được mở nhiều ticket cùng lúc để tách đơn từng khách.`,
      `${verified} Không cần ôm hàng. Shop lo giao hàng và bảo hành.`,
      `${E('cenar_announce')} Có kênh trao đổi riêng cho đội CTV.`,
    ].join('\n')));

    rules.addTextDisplayComponents(new TextDisplayBuilder().setContent([
      `## ${warning} YÊU CẦU ỨNG TUYỂN`,
      `${verified} Có nguồn khách hoặc kênh bán hàng rõ ràng; nghiêm túc chăm sóc và phản hồi khách.`,
      `${arrow} Ghi đúng thông tin từng đơn, phối hợp với Staff và chịu trách nhiệm theo sát khách của mình.`,
      `${blocked} Cấm scam, giả mạo Cenar Store, quảng cáo sai sự thật hoặc chia sẻ giá/dữ liệu nội bộ CTV.`,
      ...(limited ? [
        `${warning} Hồ sơ được Admin duyệt thủ công; mỗi hồ sơ được duyệt sẽ tự trừ **01 vị trí** và cập nhật panel ngay.`,
        `-# Khi đủ ${totalLabel}/${totalLabel}, bot sẽ khóa nút ứng tuyển và thông báo đợt tuyển đã hoàn tất.`,
      ] : [`${warning} Hồ sơ cần họ tên, số điện thoại, Zalo và được Admin duyệt thủ công.`]),
    ].join('\n')));
  }

  const button = new ButtonBuilder()
    .setCustomId('ctv:apply:start')
    .setLabel(snapshot.isFull
      ? (international ? 'Recruitment filled' : snapshot.isClosed ? 'Đang tạm đóng tuyển' : 'Đã tuyển đủ CTV')
      : (international ? 'Apply as Affiliate' : snapshot.active ? `Ứng tuyển CTV · Còn ${snapshot.remaining} slot` : 'Ứng tuyển CTV'))
    .setStyle(snapshot.isFull ? ButtonStyle.Secondary : ButtonStyle.Success)
    .setDisabled(snapshot.isFull);
  const buttonEmoji = E.component(snapshot.isFull ? 'status_cross' : 'cenar_verified');
  if (buttonEmoji) button.setEmoji(buttonEmoji);

  const actions = new ActionRowBuilder().addComponents(button);
  // The website has the same form, for people who do not want to fill it in on Discord.
  if (!international && !snapshot.isFull && /^https:/.test(config.storeWebsiteUrl)) {
    actions.addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Ứng tuyển trên website').setURL(new URL('/ctv', config.storeWebsiteUrl).href));
  }

  return {
    components: [hero, rules, actions],
    flags: MessageFlags.IsComponentsV2,
    allowedMentions: announcementRoleId
      ? { parse: [], roles: [announcementRoleId] }
      : { parse: [] },
  };
}

export async function publishCtvRecruitmentPanel(guild, settings = getCtvSettings(guild.id)) {
  const channel = settings.recruit_channel_id
    ? await guild.channels.fetch(settings.recruit_channel_id).catch(() => null)
    : null;
  if (!channel?.isTextBased()) return null;

  const snapshot = getCtvRecruitmentSnapshot(guild.id);
  const payload = buildCtvRecruitmentPayload(guild.id, {}, snapshot);
  const recent = await channel.messages.fetch({ limit: 50 }).catch(() => null);
  const candidates = recent
    ? [...recent.values()].filter((message) => (
        message.author.id === channel.client.user.id
        && JSON.stringify(message.components.map((component) => component.toJSON())).includes('ctv:apply:start')
      ))
    : [];
  let primary = settings.recruitment_message_id
    ? candidates.find((message) => message.id === settings.recruitment_message_id)
    : null;
  primary ||= candidates[0] || null;

  const message = primary?.flags?.has(MessageFlags.IsComponentsV2)
    ? await primary.edit(payload)
    : await channel.send(payload);
  setCtvRecruitmentMessage(guild.id, message.id);
  await Promise.all(candidates.filter((candidate) => candidate.id !== message.id).map((duplicate) => (
    duplicate.delete('Remove duplicate CTV recruitment panel').catch(() => null)
  )));
  return message;
}

/** The "recruitment is full" post is wrong once the form is open again. */
export async function removeCtvRecruitmentFullNotice(guild, { recruit_channel_id: channelId, recruitment_full_notice_message_id: messageId } = {}) {
  if (!channelId || !messageId) return;
  const channel = await guild.channels.fetch(channelId).catch(() => null);
  await channel?.messages?.delete(messageId).catch(() => null);
}

export async function publishCtvRecruitmentFullNotice(guild, settings = getCtvSettings(guild.id)) {
  const snapshot = getCtvRecruitmentSnapshot(guild.id);
  if (!snapshot.isFull || snapshot.isClosed) return null;
  const channel = settings.recruit_channel_id
    ? await guild.channels.fetch(settings.recruit_channel_id).catch(() => null)
    : null;
  if (!channel?.isTextBased()) return null;

  if (settings.recruitment_full_notice_message_id) {
    const existing = await channel.messages.fetch(settings.recruitment_full_notice_message_id).catch(() => null);
    if (existing) return existing;
  }

  const E = createEmojiResolver(guild.id);
  const container = new ContainerBuilder().setAccentColor(accentFor('danger'));
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent([
    `# ${E('status_cross')} ĐỢT TUYỂN CTV ĐÃ ĐỦ ${snapshot.capacity}/${snapshot.capacity}`,
    `${E('cenar_verified')} Cenar Store đã tuyển đủ **${snapshot.capacity} Cộng Tác Viên** cho đợt hiện tại.`,
    `${E('cenar_announce')} Form ứng tuyển đã được khóa tự động. Cảm ơn mọi người đã quan tâm và gửi hồ sơ.`,
    `-# Khi shop mở thêm vị trí, panel tại kênh này sẽ được cập nhật lại ngay.`,
  ].join('\n')));
  const message = await channel.send({
    components: [container],
    flags: MessageFlags.IsComponentsV2,
    allowedMentions: { parse: [] },
  });
  setCtvRecruitmentFullNotice(guild.id, message.id);
  return message;
}
