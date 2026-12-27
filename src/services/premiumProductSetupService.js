import { ChannelType, PermissionFlagsBits, ActionRowBuilder, AttachmentBuilder, MessageFlags } from 'discord.js';
import { db } from '../database/db.js';
import { buildLocketProductPanel, buildLocketDetails, LOCKET_PANEL_IMAGE } from './locketProductPanel.js';
import { getProductByName } from './productCatalogService.js';
import { startCheckout } from './catalogCheckout.js';
import { createEmojiResolver } from '../utils/emojiHelper.js';
import { STORE_ONE_CHANNEL_NAMES } from '../config/storeOneChannelAesthetic.js';
import { STORE_FORUMS } from '../config/storeForums202611.js';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const botRoot = path.resolve(__dirname, '..', '..');
const PREMIUM_CATEGORY_NAME = STORE_ONE_CHANNEL_NAMES.premiumCategory;
const LOCKET_CHANNEL_NAME = STORE_ONE_CHANNEL_NAMES.locketGold;
const locketForumPublications = new Map();
const LOCKET_CONTROLS = ['product:locket:buy', 'product:locket:features', 'product:locket:policy'];

function componentIds(message) {
  const queue = [...(message.toJSON?.().components || message.components || [])];
  const ids = [];
  while (queue.length) {
    const component = queue.shift();
    const id = component.custom_id ?? component.customId;
    if (id) ids.push(id);
    if (component.components) queue.push(...component.components);
  }
  return ids;
}

function isLocketWorkflowCard(message, botId) {
  const ids = componentIds(message);
  return message.author?.id === botId && ids.length === LOCKET_CONTROLS.length
    && LOCKET_CONTROLS.every(id => ids.includes(id));
}

function inlineLocketBanner(message, channelId) {
  const queue = [...(message?.toJSON?.().components || message?.components || [])];
  while (queue.length) {
    const component = queue.shift();
    if (component.components) queue.push(...component.components);
    if (component.accessory) queue.push(component.accessory);
    const media = component.media;
    const attachmentId = media?.attachment_id ?? media?.attachmentId;
    if (!/^\d{15,22}$/.test(String(attachmentId || ''))) continue;
    try {
      const url = new URL(media.url);
      if (['cdn.discordapp.com', 'media.discordapp.net'].includes(url.hostname)
        && url.pathname === `/attachments/${channelId}/${attachmentId}/${LOCKET_PANEL_IMAGE}`) {
        return { id: String(attachmentId), filename: LOCKET_PANEL_IMAGE };
      }
    } catch { /* Only validated owned-channel Discord media is retained. */ }
  }
  return null;
}

async function publishStoreOneLocketForum(guild) {
  if (locketForumPublications.has(guild.id)) return locketForumPublications.get(guild.id);
  const publication = (async () => {
    if (!db.prepare('SELECT guild_id FROM guild_settings WHERE guild_id = ?').get(guild.id)) {
      throw new Error('Cenar Store chưa có thiết lập ticket; không tạo kênh Premium thay thế.');
    }
    const botId = guild.client.user.id;
    const forum = await guild.channels.fetch(STORE_FORUMS.priceForumId);
    const thread = await guild.channels.fetch(STORE_FORUMS.pricePosts.locket);
    if (forum?.type !== ChannelType.GuildForum || forum.guildId !== guild.id
      || thread?.type !== ChannelType.PublicThread || thread.guildId !== guild.id
      || thread.parentId !== forum.id || thread.ownerId !== botId) {
      throw new Error('Chưa xác minh được bài Locket trong forum bảng giá; không tạo lại kênh Premium.');
    }
    const starter = await thread.messages.fetch(thread.id);
    if (starter.author?.id !== botId || !componentIds(starter).includes('product:select')) {
      throw new Error('Bài bảng giá Locket không đúng cấu trúc; giữ nguyên nội dung để Admin kiểm tra.');
    }
    const product = getProductByName('WEB', 'Locket Gold — 1 năm');
    if (!product || product.is_active !== 1) throw new Error('Gói Locket Gold không còn mở bán.');

    const cards = new Map();
    let before, complete = false;
    for (let page = 0; page < 10; page++) {
      const messages = await thread.messages.fetch({ limit: 100, ...(before ? { before } : {}) });
      for (const message of messages.values()) {
        if (message.id !== thread.id && isLocketWorkflowCard(message, botId)) cards.set(message.id, message);
      }
      if (messages.size < 100) { complete = true; break; }
      const last = [...messages.values()].at(-1)?.id;
      if (!last || last === before) break;
      before = last;
    }
    if (!complete || cards.size > 1) throw new Error('Lịch sử Locket cần Admin kiểm tra; không đăng trùng hoặc xóa tin.');
    if (thread.archived) await thread.setArchived(false);

    const existing = [...cards.values()][0];
    const attachments = [...(existing?.attachments?.values() || [])];
    // Discord V2 consumes inline files into component media; message.attachments may be empty.
    const inlineBanner = inlineLocketBanner(existing, thread.id);
    const hasBanner = Boolean(inlineBanner) || attachments.some(attachment => attachment.name === LOCKET_PANEL_IMAGE || attachment.filename === LOCKET_PANEL_IMAGE);
    const bannerPath = path.join(botRoot, 'assets/products/locket-gold', LOCKET_PANEL_IMAGE);
    const addBanner = !hasBanner && fs.existsSync(bannerPath);
    if (!hasBanner && !addBanner) throw new Error('Chưa có banner Locket để xuất bản; giữ nguyên thiết lập cũ.');
    const retainedAttachments = attachments.map(attachment => ({ id: attachment.id, filename: attachment.name ?? attachment.filename }));
    if (inlineBanner && !retainedAttachments.some(attachment => attachment.id === inlineBanner.id)) retainedAttachments.push(inlineBanner);
    const payload = { ...buildLocketProductPanel(guild.id, product, hasBanner || addBanner),
      allowedMentions: { parse: [] }, files: addBanner ? [new AttachmentBuilder(bannerPath)] : [] };
    let panel;
    if (existing) {
      panel = await existing.edit({ ...payload, attachments: retainedAttachments });
    } else {
      panel = await thread.send({ ...payload, flags: MessageFlags.IsComponentsV2 | MessageFlags.SuppressNotifications });
    }
    if (panel.id === thread.id || !isLocketWorkflowCard(panel, botId)) throw new Error('Chưa xác minh được panel thao tác Locket.');
    const publishedAttachments = [...(panel.attachments?.values() || [])];
    if (!inlineLocketBanner(panel, thread.id) && !publishedAttachments.some(attachment => (attachment.name ?? attachment.filename) === LOCKET_PANEL_IMAGE)) {
      throw new Error('Chưa xác minh được hình ảnh Locket; giữ nguyên thiết lập kênh để kiểm tra.');
    }
    if (!attachments.every(attachment => publishedAttachments.some(published => published.id === attachment.id))) {
      throw new Error('Tệp đính kèm panel Locket chưa được giữ đầy đủ.');
    }

    for (const column of ['premium_category_id', 'locket_channel_id', 'locket_product_message_id']) ensureGuildSettingColumn(column);
    const adoption = db.prepare(`UPDATE guild_settings SET premium_category_id = NULL,
      locket_channel_id = ?, locket_product_message_id = ? WHERE guild_id = ?`).run(thread.id, panel.id, guild.id);
    if (adoption.changes !== 1) throw new Error('Chưa lưu được vị trí Locket; giữ nguyên lịch sử để Admin kiểm tra.');
    return { status: existing ? 'updated' : 'published', channelId: thread.id, messageId: panel.id };
  })();
  locketForumPublications.set(guild.id, publication);
  try { return await publication; }
  finally { locketForumPublications.delete(guild.id); }
}

async function handleStoreOnePremiumCommand(interaction) {
  const E = createEmojiResolver(interaction.guildId);
  if (!interaction.deferred && !interaction.replied) await interaction.deferReply({ ephemeral: true });
  const result = await publishStoreOneLocketForum(interaction.guild);
  await interaction.editReply(`${E('status_check')} Locket Gold đã được gộp vào <#${STORE_FORUMS.pricePosts.locket}>. Giữ nguyên bảng giá, hình ảnh và các nút mua/đặc quyền/điều khoản.`);
  return result;
}

// Helper to ensure column exists
function ensureGuildSettingColumn(columnName) {
  try {
    const columns = db.prepare(`PRAGMA table_info(guild_settings)`).all();
    if (!columns.some(c => c.name === columnName)) {
      db.exec(`ALTER TABLE guild_settings ADD COLUMN ${columnName} TEXT`);
    }
  } catch (err) {
    console.error(err);
  }
}

export async function setupPremiumProducts(interaction) {
  if (interaction.guild.id === STORE_FORUMS.guildId) return handleStoreOnePremiumCommand(interaction);
  await interaction.deferReply({ ephemeral: true });
  const guild = interaction.guild;
  
  ensureGuildSettingColumn('premium_category_id');
  ensureGuildSettingColumn('locket_channel_id');
  ensureGuildSettingColumn('locket_product_message_id');

  let settings = db.prepare('SELECT * FROM guild_settings WHERE guild_id = ?').get(guild.id);
  if (!settings) {
    db.prepare('INSERT INTO guild_settings (guild_id) VALUES (?)').run(guild.id);
    settings = db.prepare('SELECT * FROM guild_settings WHERE guild_id = ?').get(guild.id);
  }

  // 1. Category
  let categoryId = settings.premium_category_id;
  let category = categoryId ? guild.channels.cache.get(categoryId) : null;
  
    if (!category) {
      category = await guild.channels.create({
        name: PREMIUM_CATEGORY_NAME,
      type: ChannelType.GuildCategory,
      permissionOverwrites: [
        {
          id: guild.roles.everyone.id,
          allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory],
          deny: [PermissionFlagsBits.SendMessages, PermissionFlagsBits.CreatePublicThreads, PermissionFlagsBits.CreatePrivateThreads]
        },
        {
          id: guild.members.me.id,
          allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks, PermissionFlagsBits.AttachFiles, PermissionFlagsBits.ManageMessages, PermissionFlagsBits.ReadMessageHistory]
        }
      ]
    });
    db.prepare('UPDATE guild_settings SET premium_category_id = ? WHERE guild_id = ?').run(category.id, guild.id);
  }

  // 2. Channels
  let locketChannel = settings.locket_channel_id ? guild.channels.cache.get(settings.locket_channel_id) : null;
  if (!locketChannel) {
    locketChannel = await guild.channels.create({
      name: LOCKET_CHANNEL_NAME,
      type: ChannelType.GuildText,
      parent: category.id,
    });
    db.prepare('UPDATE guild_settings SET locket_channel_id = ? WHERE guild_id = ?').run(locketChannel.id, guild.id);
  }

  // 3. Auto xóa tin cũ của bot và republish giao diện mới nhất
  // Xóa tin cũ của bot trong kênh Locket
  for (const ch of [locketChannel]) {
    if (!ch) continue;
    const msgs = await ch.messages.fetch({ limit: 20 }).catch(() => null);
    if (msgs) {
      for (const m of msgs.filter(m => m.author.id === guild.members.me.id).values()) {
        await m.delete().catch(() => null);
        await new Promise(r => setTimeout(r, 300));
      }
    }
  }

  // Reset message IDs để buộc gửi mới
  db.prepare('UPDATE guild_settings SET locket_product_message_id = NULL WHERE guild_id = ?').run(guild.id);

  // Republish giao diện mới nhất
  await publishPremiumProductsForGuild(guild);
  console.log(`[AUTO-PUBLISH-PREMIUM] ✅ Đã republish xong giao diện Premium cho guild: ${guild.name}`);
}

export async function publishPremiumProducts(interaction) {
  const E = createEmojiResolver(interaction.guildId);
  if (interaction.guild.id === STORE_FORUMS.guildId) return handleStoreOnePremiumCommand(interaction);
  await interaction.deferReply({ ephemeral: true });
  const guild = interaction.guild;

  // Xóa tin cũ của bot trước khi publish lại
  const settings = db.prepare('SELECT * FROM guild_settings WHERE guild_id = ?').get(guild.id);
  if (!settings?.locket_channel_id) {
    return interaction.editReply(`${E('status_cross')} Vui lòng chạy \`/product setup\` trước!`);
  }

  const locketChannel = guild.channels.cache.get(settings.locket_channel_id);

  if (!locketChannel) {
    return interaction.editReply(`${E('status_cross')} Không tìm thấy channel, vui lòng chạy \`/product repair\`.`);
  }

  // Xóa tin cũ
  for (const ch of [locketChannel]) {
    const msgs = await ch.messages.fetch({ limit: 20 }).catch(() => null);
    if (msgs) {
      for (const m of msgs.filter(m => m.author.id === guild.members.me.id).values()) {
        await m.delete().catch(() => null);
        await new Promise(r => setTimeout(r, 300));
      }
    }
  }
  db.prepare('UPDATE guild_settings SET locket_product_message_id = NULL WHERE guild_id = ?').run(guild.id);

  await publishPremiumProductsForGuild(guild);
  await interaction.editReply(`${E('status_check')} Đã xóa tin cũ và publish lại giao diện mới nhất!`);
}

// ─── Core publish function (dùng cho cả manual và auto) ───
export async function publishPremiumProductsForGuild(guild, settingOverrides = {}) {
  if (guild.id === STORE_FORUMS.guildId) return publishStoreOneLocketForum(guild);

  const storedSettings = db.prepare('SELECT * FROM guild_settings WHERE guild_id = ?').get(guild.id) || {};
  const settings = { ...storedSettings, ...settingOverrides };
  if (!settings?.locket_channel_id) {
    console.log(`[PUBLISH-PREMIUM] Guild ${guild.name} chưa setup channels, bỏ qua.`);
    return;
  }

  const locketChannel = guild.channels.cache.get(settings.locket_channel_id) || await guild.channels.fetch(settings.locket_channel_id).catch(() => null);

  if (!locketChannel) {
    console.log(`[PUBLISH-PREMIUM] Không tìm thấy channels cho guild ${guild.name}, bỏ qua.`);
    return;
  }

  // ══════════════════════════════════════════
  // LOCKET GOLD — Component V2
  // ══════════════════════════════════════════
  const locketProduct = getProductByName('WEB', 'Locket Gold — 1 năm');
  if (locketProduct) {
    const locketBannerPath = path.join(botRoot, 'assets/products/locket-gold', LOCKET_PANEL_IMAGE);
    const locketHasBanner = fs.existsSync(locketBannerPath);
    const locketPayload = {
      ...buildLocketProductPanel(guild.id, locketProduct, locketHasBanner),
      files: locketHasBanner ? [new AttachmentBuilder(locketBannerPath)] : [],
    };

    if (settings.locket_product_message_id) {
      try {
        const msg = await locketChannel.messages.fetch(settings.locket_product_message_id);
        await msg.edit({ ...locketPayload, attachments: [] });
      } catch (e) {
        const msg = await locketChannel.send(locketPayload);
        db.prepare('UPDATE guild_settings SET locket_product_message_id = ? WHERE guild_id = ?').run(msg.id, guild.id);
      }
    } else {
      const msg = await locketChannel.send(locketPayload);
      db.prepare('UPDATE guild_settings SET locket_product_message_id = ? WHERE guild_id = ?').run(msg.id, guild.id);
    }
  }

  await guild.channels.cache; // ensure cache
  console.log(`[PUBLISH-PREMIUM] Done for guild: ${guild.name}`);
}

import { ModalBuilder, TextInputBuilder, TextInputStyle } from 'discord.js';

export async function handlePremiumProductInteraction(interaction) {
  const { customId } = interaction;

  if (customId.startsWith('product:claude:')) {
    return interaction.reply({
      content: 'Cenar API Gateway và các gói API credit đã ngừng bán. Vui lòng mở ticket nếu cần hỗ trợ đơn đã mua.',
      flags: 64,
      allowedMentions: { parse: [] },
    });
  }

  if (customId === 'product:locket:buy') {
    const modal = new ModalBuilder()
      .setCustomId('product:locket:modal_buy')
      .setTitle('Mua Locket Gold 1 Năm');

    const usernameInput = new TextInputBuilder()
      .setCustomId('username')
      .setLabel('Nhập Username Locket của bạn')
      .setStyle(TextInputStyle.Short)
      .setPlaceholder('Ví dụ: nguyenvan_a')
      .setRequired(true);

    modal.addComponents(
      new ActionRowBuilder().addComponents(usernameInput)
    );

    await interaction.showModal(modal);
    return;
  }

  if (customId === 'product:locket:features' || customId === 'product:locket:policy') {
    const product = getProductByName('WEB', 'Locket Gold — 1 năm');
    if (!product) return interaction.reply({ content: `${createEmojiResolver(interaction.guildId)('status_warn')} Sản phẩm không khả dụng.`, flags: 64, allowedMentions: { parse: [] } });
    return interaction.reply(buildLocketDetails(interaction.guildId, customId.split(':').at(-1), product));
  }

  // Handle modals
  if (customId === 'product:locket:modal_buy') {
    const username = interaction.fields.getTextInputValue('username').trim();

    const product = getProductByName('WEB', 'Locket Gold — 1 năm');
    if (!product) return interaction.reply({ content: `${createEmojiResolver(interaction.guildId)('status_warn')} Sản phẩm không khả dụng.`, flags: 64, allowedMentions: { parse: [] } });

    await startCheckout(interaction, { productId: product.id, note: `Username Locket: ${username}` });
    return;
  }

  await interaction.reply({ content: 'Tính năng đang được phát triển.', ephemeral: true });
}

export async function autoSetupAndPublishPremiumProducts(guild) {
  try {
    if (guild.id === STORE_FORUMS.guildId) return await publishStoreOneLocketForum(guild);
    ensureGuildSettingColumn('premium_category_id');
    ensureGuildSettingColumn('locket_channel_id');
    ensureGuildSettingColumn('locket_product_message_id');

    let settings = db.prepare('SELECT * FROM guild_settings WHERE guild_id = ?').get(guild.id);
    if (!settings) {
      db.prepare('INSERT INTO guild_settings (guild_id) VALUES (?)').run(guild.id);
      settings = db.prepare('SELECT * FROM guild_settings WHERE guild_id = ?').get(guild.id);
    }

    // 1. Category
    let categoryId = settings.premium_category_id;
    let category = categoryId ? guild.channels.cache.get(categoryId) : null;
    
    if (!category) {
      category = await guild.channels.create({
        name: PREMIUM_CATEGORY_NAME,
        type: ChannelType.GuildCategory,
        permissionOverwrites: [
          {
            id: guild.roles.everyone.id,
            allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory],
            deny: [PermissionFlagsBits.SendMessages, PermissionFlagsBits.CreatePublicThreads, PermissionFlagsBits.CreatePrivateThreads]
          },
          {
            id: guild.members.me.id,
            allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks, PermissionFlagsBits.AttachFiles, PermissionFlagsBits.ManageMessages, PermissionFlagsBits.ReadMessageHistory]
          }
        ]
      });
      db.prepare('UPDATE guild_settings SET premium_category_id = ? WHERE guild_id = ?').run(category.id, guild.id);
    } else if (category.name !== PREMIUM_CATEGORY_NAME) {
      await category.setName(PREMIUM_CATEGORY_NAME).catch(() => {});
    }

    // 2. Channels
    let locketChannel = settings.locket_channel_id ? guild.channels.cache.get(settings.locket_channel_id) : null;
    if (!locketChannel) {
      locketChannel = await guild.channels.create({
        name: LOCKET_CHANNEL_NAME,
        type: ChannelType.GuildText,
        parent: category.id,
      });
      db.prepare('UPDATE guild_settings SET locket_channel_id = ? WHERE guild_id = ?').run(locketChannel.id, guild.id);
    } else if (locketChannel.name !== LOCKET_CHANNEL_NAME) {
      await locketChannel.setName(LOCKET_CHANNEL_NAME).catch(() => {});
    }

    // Kiểm tra nếu kênh đã có tin nhắn rồi thì bỏ qua không tạo lại panel
    const locketMsgs = locketChannel ? await locketChannel.messages.fetch({ limit: 5 }).catch(() => null) : null;
    if (locketMsgs && locketMsgs.size > 0) {
      console.log(`[AUTO-SETUP-PREMIUM] Guild ${guild.name} đã có panel Premium, bỏ qua.`);
      return;
    }

    // Auto Publish logic
    const mockInteraction = {
      guild,
      deferReply: async () => {},
      editReply: async (msg) => console.log('[AUTO-SETUP]', msg)
    };
    
    await publishPremiumProducts(mockInteraction);
    console.log('[AUTO-SETUP] Successfully created and published Premium Products channels automatically.');
  } catch (error) {
    console.error('[AUTO-SETUP] Error during automatic setup:', error);
  }
}



