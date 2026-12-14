import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  MessageFlags,
  PermissionFlagsBits,
  SeparatorBuilder,
  SeparatorSpacingSize,
  TextDisplayBuilder,
} from 'discord.js';
import { createEmojiResolver, withButtonEmoji } from '../utils/emojiHelper.js';
import { publishPriceBoard } from './autoSetupPriceBoardService.js';
import { AUTOMATIC_PRICE_BOARD_PAUSED } from '../config/marketingAutomationPolicy.js';
import { CORE_UI_EMOJI_SLOTS } from '../config/coreEmojiPack2026.js';
import { sendWithAnnouncementArtwork } from './announcementArtwork.js';
import { announcementRolesForSend } from '../utils/manualAnnouncementWrite.js';

const ANNOUNCEMENT_IMAGE_TTL_MS = 10 * 60 * 1000;
const IMAGE_EXT_RE = /\.(?:png|jpe?g|webp|gif)$/i;
const ALLOWED_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const announcementDraftImages = new Map();

const ANNOUNCEMENT_EMOJI_SLOTS = Object.freeze({
  announce: ['cenar_announce', 'icon_announce'],
  signature: [CORE_UI_EMOJI_SLOTS.cenar_admin, 'cenar_admin', 'cenar_staff'],
  rules: ['partner_rules', 'icon_store'],
  warranty: ['warranty_shield', 'panel_warranty'],
});

/** A strict publication can wait for live artwork instead of silently losing it. */
export function getAnnouncementEmojiReadiness(guildId) {
  const E = createEmojiResolver(guildId);
  const emojis = Object.fromEntries(Object.entries(ANNOUNCEMENT_EMOJI_SLOTS)
    .map(([purpose, slots]) => [purpose, slots.map(slot => E(slot)).find(Boolean) || '']));
  const missing = Object.keys(emojis).filter(purpose => !emojis[purpose]);
  return { ready: missing.length === 0, missing, emojis };
}

function announcementDraftKey(interaction) {
  return [interaction?.guildId, interaction?.channelId, interaction?.user?.id].map(String).join(':');
}

function safeImageName(name, id = Date.now()) {
  const raw = String(name || 'announcement-image.png').trim();
  const extension = raw.match(IMAGE_EXT_RE)?.[0]?.toLowerCase() || '.png';
  const stem = raw.slice(0, raw.length - extension.length)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'announcement-image';
  return `${stem}-${String(id).slice(-8)}${extension}`;
}

export function normalizeAnnouncementImage(attachment) {
  if (!attachment) return null;

  const url = String(attachment.url || '').trim();
  const contentType = String(attachment.contentType || '').split(';')[0].trim().toLowerCase();
  const name = String(attachment.name || '').trim();
  const sourceName = String(attachment.sourceName || name).trim();
  const supported = contentType ? ALLOWED_IMAGE_TYPES.has(contentType) : IMAGE_EXT_RE.test(sourceName);

  if (!url.startsWith('https://') || !supported) {
    throw new Error('Ảnh thông báo phải là file PNG, JPG, WEBP hoặc GIF hợp lệ.');
  }

  return {
    id: String(attachment.id || Date.now()),
    url,
    name: safeImageName(sourceName, attachment.id),
    sourceName,
    contentType: contentType || null,
    size: Number(attachment.size || 0),
  };
}

export function setAnnouncementDraftImage(interaction, attachment) {
  const image = normalizeAnnouncementImage(attachment);
  const key = announcementDraftKey(interaction);
  announcementDraftImages.set(key, image);
  const timer = setTimeout(() => {
    if (announcementDraftImages.get(key) === image) announcementDraftImages.delete(key);
  }, ANNOUNCEMENT_IMAGE_TTL_MS);
  timer.unref?.();
  return image;
}

export function clearAnnouncementDraftImage(interaction) {
  announcementDraftImages.delete(announcementDraftKey(interaction));
}

export function consumeAnnouncementDraftImage(interaction) {
  const key = announcementDraftKey(interaction);
  const image = announcementDraftImages.get(key) || null;
  announcementDraftImages.delete(key);
  return image;
}

export function isPriceRelatedAnnouncement(content) {
  const normalized = String(content || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase()
    .replace(/\btham\s+gia\b/g, ' ');

  return /\b(?:gia|pricing|price|khuyen\s*mai)\b/.test(normalized)
    || /\b\d{1,3}(?:[.,]\d{3})*\s*(?:k|nghin|vnd|d)\b/.test(normalized);
}

async function refreshPricingAnnouncementBoard(guild, content, announcementMessageId) {
  if (!isPriceRelatedAnnouncement(content)) return null;
  if (AUTOMATIC_PRICE_BOARD_PAUSED) {
    return { guildId: guild.id, status: 'paused', reason: 'owner_request' };
  }

  try {
    return await publishPriceBoard(guild, {
      force: true,
      keepMessageIds: announcementMessageId ? [announcementMessageId] : [],
    });
  } catch (error) {
    console.error('[ANNOUNCEMENT] Đã đăng thông báo nhưng không thể làm mới bảng giá:', {
      guildId: guild.id,
      message: error?.message,
      stack: error?.stack,
    });
    return { guildId: guild.id, status: 'error', error: error.message };
  }
}

export function buildAnnouncementMessageV2({
  guildId,
  content,
  image = null,
  requireCustomEmoji = false,
  artwork = null,
}) {
  const E = createEmojiResolver(guildId);
  const emojiStatus = getAnnouncementEmojiReadiness(guildId);
  if (requireCustomEmoji && !emojiStatus.ready) {
    throw Object.assign(new Error('Bộ emoji thông báo đang đồng bộ. Vui lòng thử lại sau ít phút.'), {
      code: 'ANNOUNCEMENT_EMOJI_NOT_READY', requestNotSent: true, missing: emojiStatus.missing,
    });
  }
  const announceEmoji = artwork?.announce || emojiStatus.emojis.announce;
  const adminEmoji = artwork?.sign || emojiStatus.emojis.signature;
  const header = `${announceEmoji ? `${announceEmoji} ` : ''}${artwork?.title || 'THÔNG BÁO TỪ BAN QUẢN TRỊ'}`;
  const footer = artwork ? `${adminEmoji} **${artwork.signature}**`
    : `${adminEmoji ? `${adminEmoji} ` : ''}Trân trọng,\n**Ban Quản Trị Hệ Thống**`;
  const normalizedImage = normalizeAnnouncementImage(image);

  const container = new ContainerBuilder()
    .setAccentColor(artwork?.color ?? 0x2b2d31)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`${artwork?.compact ? '##' : '#'} ${header}`),
    )
    .addSeparatorComponents(
      new SeparatorBuilder().setDivider(!artwork?.compact).setSpacing(SeparatorSpacingSize.Small),
    );

  const body = new TextDisplayBuilder().setContent(String(content || '').trim());
  if (!artwork?.imageFirst) container.addTextDisplayComponents(body);
  if (normalizedImage) {
    if (!artwork?.imageFirst) container.addSeparatorComponents(
      new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small),
    );
    container.addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems(
        new MediaGalleryItemBuilder()
          .setURL(`attachment://${normalizedImage.name}`)
          .setDescription('Hình ảnh đính kèm thông báo từ Ban Quản Trị.'),
      ),
    );
  }

  if (artwork?.imageFirst) container.addTextDisplayComponents(body);
  container.addSeparatorComponents(
      new SeparatorBuilder().setDivider(artwork?.footerRule ?? false).setSpacing(SeparatorSpacingSize.Small),
    )
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(footer));

  const rulesButton = withButtonEmoji(
    new ButtonBuilder()
      .setCustomId('announce_dummy_1')
      .setLabel('Quy Định Chung')
      .setStyle(ButtonStyle.Primary),
    artwork?.rules,
    E.component('partner_rules'),
    E.component('icon_store'),
  );

  const warrantyButton = withButtonEmoji(
    new ButtonBuilder()
      .setCustomId('announce_dummy_2')
      .setLabel('Chính Sách Bảo Hành')
      .setStyle(ButtonStyle.Secondary),
    artwork?.warranty,
    E.component('warranty_shield'),
    E.component('panel_warranty'),
  );

  return {
    components: [
      container,
      new ActionRowBuilder().addComponents(rulesButton, warrantyButton),
    ],
    flags: MessageFlags.IsComponentsV2,
    allowedMentions: {
      parse: [],
      roles: [],
      users: [],
      repliedUser: false,
    },
    ...(normalizedImage ? {
      files: [{ attachment: normalizedImage.url, name: normalizedImage.name }],
    } : {}),
  };
}

export async function publishAnnouncement({ guild, channelId, nonce, onSend, requireCustomEmoji = true, ...messageOptions }) {
  const normalizedImage = normalizeAnnouncementImage(messageOptions.image);
  const channel = await guild.channels.fetch(channelId).catch((error) => {
    throw new Error(`Không thể tải kênh ${channelId}: ${error.message}`, { cause: error });
  });

  if (!channel || typeof channel.send !== 'function' || !channel.isTextBased?.()) {
    throw new Error('Kênh đã chọn không hỗ trợ gửi tin nhắn.');
  }

  const botMember = guild.members.me || await guild.members.fetchMe().catch(() => null);
  const permissions = botMember ? channel.permissionsFor(botMember) : null;
  const requiredPermission = channel.isThread?.()
    ? PermissionFlagsBits.SendMessagesInThreads
    : PermissionFlagsBits.SendMessages;

  if (permissions && !permissions.has(PermissionFlagsBits.ViewChannel)) {
    throw new Error('Bot không có quyền Xem Kênh tại kênh đăng thông báo.');
  }
  if (permissions && !permissions.has(requiredPermission)) {
    throw new Error('Bot không có quyền Gửi Tin Nhắn tại kênh đăng thông báo.');
  }
  if (normalizedImage && permissions && !permissions.has(PermissionFlagsBits.AttachFiles)) {
    throw new Error('Bot không có quyền Đính Kèm Tệp tại kênh đăng thông báo.');
  }

  const send = artwork => {
    const roles = announcementRolesForSend(guild.client?.rest, guild.id, channelId, nonce);
    const tags = roles.map(id => `<@&${id}>`).join(' ');
    const payload = buildAnnouncementMessageV2({
      ...messageOptions, guildId: guild.id, image: normalizedImage, requireCustomEmoji, artwork,
      content: tags ? `${tags}\n\n${messageOptions.content}` : messageOptions.content,
    });
    payload.allowedMentions.roles = roles;
    if (nonce) {
      payload.nonce = String(nonce);
      payload.enforceNonce = true;
    }
    onSend?.();
    return channel.send(payload);
  };
  const message = requireCustomEmoji
    ? await sendWithAnnouncementArtwork(guild.id, messageOptions.content, send)
    : await send(null);
  if (!message?.id) throw new Error('Discord không trả về tin nhắn sau khi gửi.');

  const priceBoard = await refreshPricingAnnouncementBoard(
    guild,
    messageOptions.content,
    message.id,
  );

  return {
    channel,
    message,
    pricingRelated: priceBoard !== null,
    priceBoard,
  };
}
