import { isGeminiSalePaused, GEMINI_PAUSE_NOTICE } from '../config/geminiProAntigravity202611.js';
// ═══════════════════════════════════════════════════════════════════
// productHandlers.js — Nhóm xử lý Sản phẩm: chọn/mua/sửa/thêm/sale (tách từ interactionCreate.js).
// Nằm CÙNG thư mục src/events/ để mọi đường dẫn '../services', '../utils', '../database' giữ nguyên.
// State/helper dùng chung import từ ./shared.js — KHÔNG khai báo lại.
// ═══════════════════════════════════════════════════════════════════

import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js';
import { isCapcutProduct } from '../config/capcutCatalog.js';
import { youtubeTier } from '../config/youtubePremiumPlans.js';
import { db } from '../database/db.js';
import { createEmojiResolver, withButtonEmoji } from '../utils/emojiHelper.js';
import { CLAUDE_PRO_PRODUCT_KEY, acceptClaudeProTerms, claudeProTermsText, isClaudeProProduct } from '../config/claudeProTerms202611.js';
import { getGuildConfig } from '../services/guildConfigService.js';
import { getCustomerFlag, getTicketMuteStatus } from '../services/blacklistService.js';
import { isStaffMember } from '../utils/permissions.js';
import { getProductById, updateProduct, addProduct, getProductByName, isCatalogProductPaused } from '../services/productCatalogService.js';
import { refreshAllShopPanels } from '../services/shopPanelService.js';
import { parseMoneyInput } from '../utils/formatters.js';
import { isCustomerCtv } from '../services/ctvService.js';
import { startCheckout } from '../services/catalogCheckout.js';
import {
  safeReply,
} from './shared.js';

export async function handleProductSelect(interaction) {
  const E = createEmojiResolver(interaction.guildId);
  const productId = interaction.values[0];
  let product = getProductById(Number(productId));

  // Fallback: nếu không tìm được theo ID (bảng-giá cũ, DB đã cập nhật)
  // thử tìm theo tên sản phẩm từ label của option đã chọn
  if (!product) {
    console.log('[DEBUG SELECT] Product not found by ID:', productId);
    const selectedLabel = interaction.component?.options?.find(
      o => o.value === productId
    )?.label;
    console.log('[DEBUG SELECT] Selected label from component options:', selectedLabel);

    if (selectedLabel) {
      product = getProductByName(interaction.guildId, selectedLabel);
      
      if (!product) {
        // Fuzzy matching fallback for products without ambiguous tiers.
        const labelPrefix = selectedLabel.split('(')[0].trim().toLowerCase();
        const allProducts = db.prepare('SELECT * FROM product_catalog WHERE is_active = 1').all();
        
        // A duration alone cannot identify the requested ExitLag or YouTube tier.
        product = /^(?:exit\s*lag|you\s*tube)\b/i.test(labelPrefix) ? null : allProducts.find(p => {
          const dbPrefix = p.name.split('(')[0].trim().toLowerCase();
          return dbPrefix === labelPrefix;
        }) ?? null;
      }
      
      console.log('[DEBUG SELECT] Found product by name fallback:', product ? product.name : 'null');
    }

    if (!product) {
      // Auto-refresh panels in the background so next interaction will work with fresh IDs
      refreshAllShopPanels(interaction.client, interaction.guildId).catch(console.error);

      await safeReply(interaction, {
        content: `${E('status_warn')} Danh sách sản phẩm đã được cập nhật. Vui lòng chọn lại sản phẩm từ menu bên dưới.`,
        flags: 64 // Use flags instead of ephemeral: true to fix the deprecation warning
      });
      return;
    }
  }

  if (isGeminiSalePaused(product)) return safeReply(interaction, { content: GEMINI_PAUSE_NOTICE, flags: 64 });
  const flag = getCustomerFlag(interaction.guildId, interaction.user.id);
  if (Number(product.is_active) !== 1 || isCatalogProductPaused(product)) {
    await safeReply(interaction, { content: `${E('status_warn')} ${product.name} đang tạm ngưng nhận đơn mới. Các đơn cũ vẫn được hỗ trợ trong ticket.`, flags: 64 });
    return;
  }
  if (Number(flag.is_blacklisted) === 1) {
    await safeReply(interaction, { content: `${E('status_cross')} Bạn đang bị chặn.`, ephemeral: true });
    return;
  }
  const muteStatus = getTicketMuteStatus(interaction.guildId, interaction.user.id);
  if (muteStatus.is_ticket_muted) {
    await safeReply(interaction, { content: `${E('status_cross')} Bạn đã bị admin ngăn tạo ticket.`, ephemeral: true });
    return;
  }

  if (isClaudeProProduct(product)) {
    const continueButton = withButtonEmoji(
      new ButtonBuilder()
        .setCustomId(`product:claude:terms:` + product.id)
        .setLabel('Đã đọc điều khoản · Tiếp tục')
        .setStyle(ButtonStyle.Success),
      E.component('status_check'),
    );
    await safeReply(interaction, {
      content: claudeProTermsText({ emoji: E }),
      components: [new ActionRowBuilder().addComponents(continueButton)],
      ephemeral: true,
      allowedMentions: { parse: [] },
    });
    return;
  }

  const capcut = isCapcutProduct(product);
  const tier = youtubeTier(product.product_key);
  const quotedPrice = capcut ? Number(isCustomerCtv(interaction.guildId, interaction.user.id, interaction.member) && product.ctv_price !== null
    ? product.ctv_price : product.price) : null;
  const modal = new ModalBuilder()
    .setCustomId(`product:purchase:modal:${product.id}${capcut ? `:${quotedPrice}` : ''}`)
    .setTitle(tier
      ? `YouTube · ${tier.label} · ${product.duration_months} tháng`
      : purchaseTitle(product.name));

  modal.addComponents(
    new ActionRowBuilder().addComponents(
      new TextInputBuilder()
        .setCustomId('quantity')
        .setLabel(capcut ? `Số lượng · Đơn giá ${quotedPrice.toLocaleString('vi-VN')}đ` : 'Số lượng')
        .setValue('1')
        .setStyle(TextInputStyle.Short)
        .setRequired(true)
    ),
  );

  await interaction.showModal(modal).catch(console.error);
}

/** Discord allows 45 characters: cut at a word, never inside one. */
export function purchaseTitle(name) {
  const title = `Mua: ${name}`;
  return title.length <= 45 ? title : `${title.slice(0, 45).replace(/[\s·(—-]*\s\S*$/u, '').replace(/\s*\([^)]*$/u, '')}…`;
}

export async function handleClaudeTermsButton(interaction, productId) {
  const product = getProductById(Number(productId));
  if (!product || !isClaudeProProduct(product) || product.is_active !== 1) {
    await safeReply(interaction, { content: 'Gói Claude này không còn mở bán; vui lòng chọn lại bảng giá.', ephemeral: true });
    return;
  }
  acceptClaudeProTerms({ guildId: interaction.guildId, customerId: interaction.user.id, productKey: CLAUDE_PRO_PRODUCT_KEY });
  const modal = new ModalBuilder()
    .setCustomId(`product:purchase:modal:` + product.id + `:claude-terms`)
    .setTitle(purchaseTitle(product.name));
  modal.addComponents(
    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('quantity').setLabel('Số lượng').setValue('1').setStyle(TextInputStyle.Short).setRequired(true)),
  );
  await interaction.showModal(modal).catch(() => null);
}

export async function handleProductPurchaseFlow(interaction, productId, expectedPrice) {
  await startCheckout(interaction, { productId, rawQuantity: interaction.fields.getTextInputValue('quantity'),
    // The Claude form carries a marker here, not a price. Only CapCut forms quote a price up front.
    expectedPrice: /^\d+$/.test(String(expectedPrice ?? '')) ? expectedPrice : null });
}

// Bước 1: Hiện confirmation embed (chỉ admin/manager)

export async function handleProductEditButton(interaction, productId) {
  const E = createEmojiResolver(interaction.guildId);
  const product = getProductById(Number(productId));
  if (!product) {
    await safeReply(interaction, { content: `${E('status_warn')} Sản phẩm không tồn tại.`, ephemeral: true });
    return;
  }

  // Chỉ staff/admin mới được edit
  const guildConfig = getGuildConfig(interaction.guildId);
  const member = await interaction.guild.members.fetch(interaction.user.id).catch(() => null);
  if (!isStaffMember(member, guildConfig)) {
    await safeReply(interaction, { content: `${E('status_cross')} Chỉ staff mới có thể chỉnh sửa sản phẩm.`, ephemeral: true });
    return;
  }

  const modal = new ModalBuilder()
    .setCustomId(`product:edit:modal:${product.id}:${interaction.message?.id || ''}`)
    .setTitle(`Sửa: ${String(product.name).replace(/<a?:[a-zA-Z0-9_]+:\d+>/g, '').trim()}`.slice(0, 45));

  modal.addComponents(
    new ActionRowBuilder().addComponents(
      new TextInputBuilder()
        .setCustomId('name')
        .setLabel('Tên sản phẩm')
        .setValue(product.name)
        .setStyle(TextInputStyle.Short)
        .setRequired(true)
    ),
    new ActionRowBuilder().addComponents(
      new TextInputBuilder()
        .setCustomId('price')
        .setLabel('Giá tiền')
        .setValue(String(product.price))
        .setStyle(TextInputStyle.Short)
        .setRequired(true)
    ),
    new ActionRowBuilder().addComponents(
      new TextInputBuilder()
        .setCustomId('duration')
        .setLabel('Thời hạn (tháng)')
        .setValue(String(product.duration_months))
        .setStyle(TextInputStyle.Short)
        .setRequired(true)
    ),
    new ActionRowBuilder().addComponents(
      new TextInputBuilder()
        .setCustomId('emoji')
        .setLabel('Icon / Emoji')
        .setValue(product.emoji || '📦')
        .setStyle(TextInputStyle.Short)
        .setRequired(false)
    ),
    new ActionRowBuilder().addComponents(
      new TextInputBuilder()
        .setCustomId('description')
        .setLabel('Mô tả')
        .setValue(product.description || '')
        .setStyle(TextInputStyle.Paragraph)
        .setRequired(false)
    )
  );

  await interaction.showModal(modal);
}

export async function handleProductEditModal(interaction, productId) {
  const E = createEmojiResolver(interaction.guildId);
  const product = getProductById(Number(productId));
  if (!product) {
    await safeReply(interaction, { content: `${E('status_warn')} Sản phẩm không tồn tại.`, ephemeral: true });
    return;
  }

  const name = interaction.fields.getTextInputValue('name');
  const rawPrice = interaction.fields.getTextInputValue('price');
  const rawDuration = interaction.fields.getTextInputValue('duration');
  const emoji = interaction.fields.getTextInputValue('emoji');
  const category = interaction.fields.getTextInputValue('category')?.trim() || null;

  const price = parseMoneyInput(rawPrice);
  if (price === null) {
    await safeReply(interaction, { content: `${E('status_cross')} Giá tiền không hợp lệ.`, ephemeral: true });
    return;
  }

  const durationMonths = Number.parseInt(rawDuration, 10);
  if (Number.isNaN(durationMonths) || durationMonths <= 0) {
    await safeReply(interaction, { content: `${E('status_cross')} Thời hạn không hợp lệ.`, ephemeral: true });
    return;
  }

  const updated = updateProduct(Number(productId), {
    name,
    price,
    durationMonths,
    emoji: emoji || '📦',
    description: null,
    serviceType: category || undefined,
  });

  import('../commands/stock.js').then(({ refreshStockPanel }) => {
    refreshStockPanel(interaction.client, interaction.guildId).catch(() => null);
  });
  import('../services/shopPanelService.js').then(({ refreshAllShopPanels }) => {
    refreshAllShopPanels(interaction.client, interaction.guildId).catch(() => null);
  });

  await safeReply(interaction, {
    content: `${E('status_check')} Đã cập nhật **${updated.emoji} ${updated.name}** — Giá: **${Number(updated.price).toLocaleString('vi-VN')} VND** / ${updated.duration_months}T`,
    ephemeral: true,
  });
}

// Duplicate import removed

export async function handleProductAddModal(interaction) {
  const E = createEmojiResolver(interaction.guildId);
  const name = interaction.fields.getTextInputValue('name');
  const rawPrice = interaction.fields.getTextInputValue('price');
  const rawDuration = interaction.fields.getTextInputValue('duration');
  const emoji = interaction.fields.getTextInputValue('emoji');
  const category = interaction.fields.getTextInputValue('category')?.trim() || 'other';

  const price = parseMoneyInput(rawPrice);
  if (price === null || price <= 0) {
    await safeReply(interaction, { content: `${E('status_cross')} Giá tiền không hợp lệ.`, ephemeral: true });
    return;
  }

  const durationMonths = Number.parseInt(rawDuration, 10);
  if (Number.isNaN(durationMonths) || durationMonths <= 0) {
    await safeReply(interaction, { content: `${E('status_cross')} Thời hạn không hợp lệ.`, ephemeral: true });
    return;
  }

  const existing = getProductByName(interaction.guildId, name);
  if (existing) {
    await safeReply(interaction, { content: `${E('status_warn')} Sản phẩm **${name}** đã tồn tại (ID: ${existing.id}).`, ephemeral: true });
    return;
  }

  const product = addProduct({
    guildId: interaction.guildId,
    name,
    description: null,
    price,
    durationMonths,
    serviceType: category,
    emoji: emoji || '📦',
  });

  import('../commands/stock.js').then(({ refreshStockPanel }) => {
    refreshStockPanel(interaction.client, interaction.guildId).catch(() => null);
  });
  import('../services/shopPanelService.js').then(({ refreshAllShopPanels }) => {
    refreshAllShopPanels(interaction.client, interaction.guildId).catch(() => null);
  });

  await safeReply(interaction, {
    content: `${E('status_check')} Đã thêm sản phẩm **${product.emoji} ${product.name}** (ID: ${product.id}) thành công!`,
    ephemeral: true,
  });
}

export async function handleProductSaleModal(interaction) {
  const bulkData = interaction.fields.getTextInputValue('bulk_data');
  const lines = bulkData.split('\n').map(l => l.trim()).filter(l => l);

  let successCount = 0;
  const errors = [];

  for (const line of lines) {
    const parts = line.split('|').map(s => s.trim());
    if (parts.length < 2) {
      errors.push(`- Thiếu giá: \`${line}\``);
      continue;
    }

    const firstPart = parts[0];
    let icon = '📦';
    let name = firstPart;

    // Phân tích emoji (Custom Emoji hoặc Unicode Emoji)
    const customEmojiMatch = firstPart.match(/^(<a?:\w+:\d+>)\s*(.*)$/);
    if (customEmojiMatch) {
      icon = customEmojiMatch[1];
      name = customEmojiMatch[2] || 'Sản phẩm';
    } else {
      const words = firstPart.split(' ');
      if (words.length > 1 && !/[a-zA-Z0-9\u00C0-\u1EF9]/.test(words[0])) {
        icon = words[0];
        name = words.slice(1).join(' ');
      }
    }

    const rawPrice = parts[1];
    const rawDuration = parts[2] || '1';
    const desc = parts[3] || null;

    const price = parseMoneyInput(rawPrice);
    if (price === null || price <= 0) {
      errors.push(`- Lỗi giá: \`${line}\``);
      continue;
    }

    const durationMonths = Number.parseInt(rawDuration, 10);
    if (Number.isNaN(durationMonths) || durationMonths <= 0) {
      errors.push(`- Lỗi thời hạn: \`${line}\``);
      continue;
    }

    const existing = getProductByName(interaction.guildId, name);
    if (existing) {
      errors.push(`- Đã tồn tại: \`${name}\``);
      continue;
    }

    addProduct({
      guildId: interaction.guildId,
      name,
      description: desc,
      price,
      durationMonths,
      serviceType: 'other',
      emoji: icon,
    });
    successCount++;
  }

  const E_sale = createEmojiResolver(interaction.guildId);
  let replyText = `${E_sale('status_check')} Đã thêm **${successCount}** sản phẩm thành công!`;
  if (errors.length) {
    replyText += `\n\n${E_sale('status_warn')} **Có ${errors.length} lỗi:**\n${errors.slice(0, 10).join('\n')}${errors.length > 10 ? '\n...với nhiều lỗi khác' : ''}`;
  }

  if (successCount > 0) {
    import('../commands/stock.js').then(({ refreshStockPanel }) => {
      refreshStockPanel(interaction.client, interaction.guildId).catch(() => null);
    });
    import('../services/shopPanelService.js').then(({ refreshAllShopPanels }) => {
      refreshAllShopPanels(interaction.client, interaction.guildId).catch(() => null);
    });
  }

  await safeReply(interaction, { content: replyText, ephemeral: true });
}

// ═══════════════════════════════════════════════
// ═════════ BOOST SERVER HANDLERS ═══════════════
// ═══════════════════════════════════════════════

export async function handleSaleRunModal(interaction) {
  const E = createEmojiResolver(interaction.guildId);
  const parts = interaction.customId.split(':');
  const percent = Number.parseInt(parts[3], 10) || 0;
  const bulkData = interaction.fields.getTextInputValue('bulk_data');

  await interaction.deferReply({ ephemeral: true });

  try {
    const { runSale } = await import('../services/saleService.js');
    await runSale(interaction.client, interaction.guildId, percent, bulkData);

    await safeReply(interaction, {
      content: `${E('status_check')} Khởi chạy chương trình Sale **${percent}%** thành công! Bảng giá sale đã được ghim/cập nhật.`,
      ephemeral: true
    });
  } catch (error) {
    console.error('[SALE RUN MODAL] Error:', error);
    await safeReply(interaction, {
      content: `${E('status_cross')} Lỗi khi khởi chạy Sale: ${error.message}`,
      ephemeral: true
    });
  }
}

// ═══════════════ Subscription Handlers ═══════════════
