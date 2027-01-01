// The one purchase path for catalogue products picked from a menu or the Locket card:
// the customer reviews the order first, and only a second click creates it or touches the wallet.
import { randomBytes } from 'node:crypto';
import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, ContainerBuilder, MessageFlags, PermissionFlagsBits,
  SeparatorBuilder, SeparatorSpacingSize, TextDisplayBuilder,
} from 'discord.js';
import { config } from '../config.js';
import { isApiCreditProduct } from '../config/apiCreditCatalog.js';
import { isCapcutProduct } from '../config/capcutCatalog.js';
import { clearClaudeProTermsAcceptance, hasAcceptedClaudeProTerms, isClaudeProProduct } from '../config/claudeProTerms202611.js';
import { GEMINI_PAUSE_NOTICE, isGeminiSalePaused } from '../config/geminiProAntigravity202611.js';
import { hasPriorNitroPurchase, isNitroRenewalProduct, NITRO_RENEWAL_NOT_ELIGIBLE } from '../config/nitroPricing202611.js';
import { db } from '../database/db.js';
import { activeTicketCreations, getTicketCategoryId } from '../events/shared.js';
import { aiProductDuration, aiProductSubscriptionDuration } from '../utils/aiProductFacts.js';
import { buildTicketControlComponents, buildTicketWelcomeV2 } from '../utils/embeds.js';
import { createEmojiResolver, withButtonEmoji } from '../utils/emojiHelper.js';
import { buildOrderLogContent, buildTicketChannelName, ticketPrefixForProduct } from '../utils/formatters.js';
import { catalogWarrantyText, coverageText } from '../utils/orderCoverage.js';
import { canOpenMultipleOrderTickets, TICKET_MEMBER_PERMISSIONS } from '../utils/permissions.js';
import { ensureRateLimit } from './abuseService.js';
import { getCustomerFlag, getTicketMuteStatus } from './blacklistService.js';
import { assertCapcutPurchaseQuote } from './capcutPricingService.js';
import { getCenarHub } from './cenarHub.js';
import { attachReferral } from './commissionService.js';
import { buildCtvPriorityNotice } from './ctvOrderLogService.js';
import { isCustomerCtv } from './ctvService.js';
import { getGuildConfig } from './guildConfigService.js';
import { createOrder, payOrderWithWallet, saveOrderLogMessage } from './orderService.js';
import { sendOrRefreshPaymentQr } from './paymentService.js';
import { getProductById, isCatalogProductPaused } from './productCatalogService.js';
import { closeTicket, createTicket, getOpenTicketByCustomer } from './ticketService.js';
import { getWalletBalance } from './walletService.js';

export const CHECKOUT_PREFIX = 'product:checkout:';
/** Customers without enough wallet balance may pay the order by PayOS QR, like orders staff create. */
export const CATALOG_QR_ENABLED = true;
const MAX_QUANTITY = 99;
const REVIEW_MS = 10 * 60_000;
const TERMS_URL = 'https://cenarstore.xyz/terms';
const pending = new Map();

const money = (value) => `${Number(value).toLocaleString('vi-VN')}đ`;
const plain = (value, max = 300) => String(value ?? '').replace(/[*_`~|<>\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
/** Customer-typed details (a Locket username may contain _ or *) must reach staff exactly as typed. */
const verbatim = (value) => `\`${String(value ?? '').replace(/`/g, "'").replace(/\s+/g, ' ').trim().slice(0, 300)}\``;
const text = (...rows) => new TextDisplayBuilder().setContent(rows.filter(Boolean).join('\n'));
const line = () => new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small);
const card = (accent, ...parts) => {
  const container = new ContainerBuilder().setAccentColor(accent);
  for (const part of parts.filter(Boolean)) {
    if (part instanceof ActionRowBuilder) container.addActionRowComponents(part);
    else if (part instanceof SeparatorBuilder) container.addSeparatorComponents(part);
    else container.addTextDisplayComponents(part);
  }
  return { flags: MessageFlags.IsComponentsV2, components: [container], allowedMentions: { parse: [] } };
};
const notice = (E, message, { slot = 'status_warn', row = null } = {}) => card(slot === 'status_check' ? 0x22C55E : 0xF59E0B, text(`${E(slot)} ${message}`), row);

class CheckoutStop extends Error {}
const stop = (message) => { throw new CheckoutStop(message); };

/** Whole numbers only: "2 cái", "1.5" and "1e3" are questions, not quantities. */
export function parsePurchaseQuantity(value, product) {
  const raw = String(value ?? '').trim();
  const max = isApiCreditProduct(product) ? 10 : MAX_QUANTITY;
  const quantity = /^\d{1,3}$/.test(raw) ? Number(raw) : 0;
  if (quantity < 1 || quantity > max) stop(`Số lượng phải là số nguyên từ 1 đến ${max}. Bạn chọn lại sản phẩm và nhập lại giúp shop.`);
  return quantity;
}

function unitPriceFor(product, isCtv) {
  return Number(isCtv && Number(product.ctv_price) > 0 ? product.ctv_price : product.price);
}

/** Everything that must still be true, checked when the review opens and again right before money moves. */
function readOffer(interaction, { productId, expectedPrice = null }) {
  const { guildId, user, member } = interaction;
  const product = getProductById(Number(productId));
  if (isGeminiSalePaused(product)) stop(GEMINI_PAUSE_NOTICE);
  if (!product || Number(product.is_active) !== 1) stop('Sản phẩm này không còn mở bán. Bạn chọn lại trong bảng giá giúp shop.');
  if (isCatalogProductPaused(product)) stop(`${product.name} đang tạm ngưng nhận đơn mới. Các đơn cũ vẫn được hỗ trợ trong ticket.`);
  if (Number(getCustomerFlag(guildId, user.id).is_blacklisted) === 1) stop('Bạn đang bị chặn mua hàng.');
  if (getTicketMuteStatus(guildId, user.id).is_ticket_muted) stop('Bạn đã bị admin ngăn tạo ticket.');
  if (isClaudeProProduct(product) && !hasAcceptedClaudeProTerms({ guildId, customerId: user.id, productKey: product.product_key })) {
    stop('Bạn mở lại gói Claude, đọc và xác nhận điều khoản trước khi thanh toán.');
  }
  if (isNitroRenewalProduct(product) && !hasPriorNitroPurchase(db, user.id)) stop(NITRO_RENEWAL_NOT_ELIGIBLE);
  const isCtv = isCustomerCtv(guildId, user.id, member);
  let unitPrice = unitPriceFor(product, isCtv);
  if (isCapcutProduct(product)) {
    try { unitPrice = assertCapcutPurchaseQuote(product.id, expectedPrice, isCtv); }
    catch (error) { stop(error.message); }
  } else if (expectedPrice !== null && Number(expectedPrice) !== unitPrice) {
    stop(`Giá **${product.name}** vừa đổi thành **${money(unitPrice)}**. Bạn chọn lại sản phẩm để xem giá mới; chưa tạo đơn hoặc trừ ví.`);
  }
  return { product, isCtv, unitPrice };
}

/** The open purchase ticket that blocks a second one, or null. A ticket whose channel is gone is closed. */
async function blockingTicket(interaction, allowMultiple) {
  if (allowMultiple) return null;
  const ticket = getOpenTicketByCustomer(interaction.guildId, interaction.user.id, 'ORDER');
  if (!ticket) return null;
  if (await interaction.guild.channels.fetch(ticket.channel_id).catch(() => null)) return ticket;
  closeTicket(ticket.id, interaction.client.user.id);
  return null;
}
const memberOf = (interaction) => interaction.guild.members.fetch(interaction.user.id).catch(() => interaction.member ?? null);

function remember(entry) {
  const now = Date.now();
  for (const [token, saved] of pending) if (saved.until <= now || saved.userId === entry.userId) pending.delete(token);
  if (pending.size > 2000) pending.clear();
  const token = randomBytes(6).toString('hex');
  pending.set(token, { ...entry, until: now + REVIEW_MS });
  return token;
}

export function buildCheckoutReview({ guildId, product, quantity, unitPrice, balance, note = null, token }) {
  const E = createEmojiResolver(guildId), total = unitPrice * quantity, enough = balance >= total;
  const button = (action, label, style, slot) => withButtonEmoji(new ButtonBuilder()
    .setCustomId(`${CHECKOUT_PREFIX}${token}:${action}`).setLabel(label).setStyle(style), E.component?.(slot));
  return card(0x5865F2,
    text(`## ${E('order_created')} Kiểm tra trước khi đặt`, '> Chưa tạo đơn và **chưa trừ tiền**. Bạn xem kỹ rồi chọn cách thanh toán.'),
    line(),
    text(`${E('order_product')} **Sản phẩm:** ${product.name}`,
      `${E('icon_duration')} **Thời hạn:** ${aiProductDuration(product)}`,
      `${E('panel_warranty')} **Bảo hành:** ${coverageText({ warranty_text: catalogWarrantyText(product) }) ?? 'chưa ghi trên bảng giá, bạn hỏi shop trước khi mua'}`,
      note && `${E('icon_doc')} **Thông tin gửi shop:** ${verbatim(note)}`),
    line(),
    text(`${E('payment_money')} **Đơn giá:** ${money(unitPrice)} × ${quantity}`, `### Tổng thanh toán: ${money(total)}`,
      `${E('icon_wallet')} **Ví của bạn:** ${money(balance)} · ${enough ? `còn ${money(balance - total)} sau khi trả` : `thiếu ${money(total - balance)}`}`),
    new ActionRowBuilder().addComponents(...[
      button('wallet', enough ? `Trả bằng ví · ${money(total)}` : 'Ví chưa đủ', ButtonStyle.Success, 'icon_wallet').setDisabled(!enough),
      CATALOG_QR_ENABLED && button('qr', 'Trả bằng QR', ButtonStyle.Primary, 'payment_qr'),
      button('cancel', 'Không mua nữa', ButtonStyle.Secondary, 'status_cross'),
    ].filter(Boolean)),
    text(`-# Bấm thanh toán là bạn đồng ý [điều khoản và cách tính hoàn tiền](${TERMS_URL}). Bảng này giữ trong 10 phút.${!enough && !CATALOG_QR_ENABLED ? ' Nạp thêm bằng `/wallet`.' : ''}`));
}

/** Step 1: called from the quantity or username form. Never creates or charges anything. */
export async function startCheckout(interaction, { productId, rawQuantity = '1', note = null, expectedPrice = null }) {
  const E = createEmojiResolver(interaction.guildId);
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  try {
    if (!getGuildConfig(interaction.guildId)) stop('Server chưa cài đặt ticket.');
    const { product, unitPrice } = readOffer(interaction, { productId, expectedPrice });
    const quantity = parsePurchaseQuantity(rawQuantity, product);
    if (!Number.isSafeInteger(unitPrice) || unitPrice < 1) {
      // Without a price there is nothing to pay, and an order at 0đ would skip payment completely.
      await interaction.editReply(notice(E, `**${product.name}** cần shop báo giá trước. Bạn mở ticket mua hàng, shop sẽ báo giá rồi lên đơn.`, { slot: 'status_info',
        row: new ActionRowBuilder().addComponents(withButtonEmoji(new ButtonBuilder().setCustomId('ticket:intake:open:order')
          .setLabel('Mở ticket hỏi giá').setStyle(ButtonStyle.Primary), E.component?.('ticket_open'))) }));
      return;
    }
    const open = await blockingTicket(interaction, canOpenMultipleOrderTickets(await memberOf(interaction), interaction.guildId));
    if (open) stop(`Bạn đang có đơn xử lý tại <#${open.channel_id}>. Muốn mua thêm, bạn nhắn ngay trong ticket đó.`);
    const token = remember({ guildId: interaction.guildId, userId: interaction.user.id, productId: product.id, quantity, unitPrice, note });
    await interaction.editReply(buildCheckoutReview({ guildId: interaction.guildId, product, quantity, unitPrice, note, token,
      balance: getWalletBalance(interaction.guildId, interaction.user.id) }));
  } catch (error) {
    if (!(error instanceof CheckoutStop)) console.error('[CHECKOUT] Review failed:', error);
    await interaction.editReply(notice(E, error instanceof CheckoutStop ? error.message : 'Chưa mở được bảng kiểm tra đơn. Bạn thử lại sau ít phút.'));
  }
}

/** Step 2: a button under the review. The review is used up by the first click, so a double click cannot buy twice. */
export async function handleCheckoutButton(interaction) {
  const E = createEmojiResolver(interaction.guildId);
  const [token, action] = interaction.customId.slice(CHECKOUT_PREFIX.length).split(':');
  const entry = pending.get(token);
  if (!entry || entry.until <= Date.now() || entry.userId !== interaction.user.id || entry.guildId !== interaction.guildId) {
    await interaction.update(notice(E, 'Bảng kiểm tra này đã hết hạn hoặc đã dùng. Bạn chọn lại sản phẩm để xem giá mới. Bảng này chưa trừ thêm khoản nào.'));
    return;
  }
  if (action === 'cancel') {
    pending.delete(token);
    await interaction.update(notice(E, 'Đã hủy. Chưa tạo đơn và chưa trừ tiền.', { slot: 'status_info' }));
    return;
  }
  if (action !== 'wallet' && !(action === 'qr' && CATALOG_QR_ENABLED)) return;
  pending.delete(token);
  await interaction.update(notice(E, 'Đang tạo đơn, bạn chờ một chút…', { slot: 'status_loading' }));
  const lock = `${interaction.guildId}:${interaction.user.id}:ORDER`;
  if (activeTicketCreations.has(lock)) {
    await interaction.editReply(notice(E, 'Shop đang tạo ticket trước đó của bạn. Bạn chờ xong rồi chọn lại sản phẩm nhé.'));
    return;
  }
  activeTicketCreations.add(lock);
  try {
    const { order, channel, walletFailed } = await placeOrder(interaction, entry, action);
    await interaction.editReply(notice(E, `Đã tạo đơn **${order.order_code}** tại <#${channel.id}>.${walletFailed ? ' Ví chưa bị trừ, bạn thanh toán trong ticket nhé.'
      : order.payment_status === 'PAID' ? ` Đã trừ ${money(order.total_amount)} trong ví.` : ' Bạn vào ticket để quét QR thanh toán.'}`, { slot: 'status_check' }));
  } catch (error) {
    const known = error instanceof CheckoutStop || error.code === 'RATE_LIMITED';
    if (!known) console.error('[CHECKOUT] Order failed:', error);
    await interaction.editReply(notice(E, known ? error.message : 'Chưa tạo được đơn và chưa trừ tiền. Bạn thử lại, hoặc bấm Hỗ trợ để shop kiểm tra.')).catch(() => null);
  } finally {
    activeTicketCreations.delete(lock);
  }
}

async function placeOrder(interaction, entry, method) {
  const { guild, guildId, user, client } = interaction;
  const guildConfig = getGuildConfig(guildId);
  if (!guildConfig) stop('Server chưa cài đặt ticket.');
  const total = entry.unitPrice * entry.quantity;
  const recheck = () => {
    const offer = readOffer(interaction, { productId: entry.productId, expectedPrice: entry.unitPrice });
    if (method === 'wallet' && getWalletBalance(guildId, user.id) < total) stop('Số dư ví không còn đủ. Chưa tạo đơn và chưa trừ tiền.');
    return offer;
  };
  const { product, isCtv } = recheck();
  const allowMultiple = canOpenMultipleOrderTickets(await memberOf(interaction), guildId);
  const open = await blockingTicket(interaction, allowMultiple);
  if (open) stop(`Bạn đang có đơn xử lý tại <#${open.channel_id}>. Muốn mua thêm, bạn nhắn ngay trong ticket đó.`);
  ensureRateLimit({ guildId, userId: user.id, action: 'OPEN_TICKET_ORDER',
    limit: allowMultiple ? config.ctvTicketOpenBurstLimit : 1,
    windowSeconds: allowMultiple ? config.ctvTicketOpenBurstWindowSeconds : config.ticketOpenCooldownSeconds,
    message: allowMultiple ? `Bạn đã mở quá nhiều ticket liên tiếp. Bạn chờ ${config.ctvTicketOpenBurstWindowSeconds} giây rồi thử lại.`
      : 'Bạn vừa mở ticket rồi. Bạn chờ một chút rồi thử lại.' });

  const overwrites = [
    { id: guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
    { id: user.id, allow: TICKET_MEMBER_PERMISSIONS },
    { id: client.user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.ManageChannels] },
  ];
  if (guildConfig.support_role_id) overwrites.push({ id: guildConfig.support_role_id, allow: TICKET_MEMBER_PERMISSIONS });
  const channel = await guild.channels.create({ name: `tmp-${randomBytes(3).toString('hex')}`, type: ChannelType.GuildText,
    parent: getTicketCategoryId(guildConfig, 'ORDER'), permissionOverwrites: overwrites });
  const ticket = createTicket({ guildId, channelId: channel.id, customerId: user.id, openedById: user.id, ticketType: 'ORDER' });
  getCenarHub()?.upsertUser({ discord_id: user.id, discord_username: user.username, display_name: interaction.member?.displayName })
    .catch((error) => console.error('[HUB] Lỗi upsertUser:', error.message));
  await channel.setName(isCtv ? `🥝-ctv-${ticket.ticket_code}`
    : buildTicketChannelName(ticket.ticket_code, ticketPrefixForProduct(product.name))).catch(() => null);

  let order;
  try {
    // Creating the channel waited on Discord, so price, eligibility and balance are read again. Nothing below awaits
    // until the order is paid or waiting for payment.
    recheck();
    const { days, months } = aiProductSubscriptionDuration(product);
    order = createOrder({
      guildId, ticketId: ticket.id, ticketChannelId: channel.id, customerId: user.id, productId: product.id, productName: product.name,
      serviceType: product.service_type, quantity: entry.quantity, note: entry.note, totalAmount: total,
      durationMonths: days ? product.duration_months : months ?? 0, durationDays: days, warrantyText: catalogWarrantyText(product),
      orderLogChannelId: guildConfig.order_log_channel_id ?? null, createdById: client.user.id,
    });
  } catch (error) {
    closeTicket(ticket.id, client.user.id);
    const message = error instanceof CheckoutStop ? error.message : 'Chưa tạo được đơn. Chưa trừ tiền, bạn chọn lại sản phẩm để thử lại.';
    await channel.send({ content: message, allowedMentions: { parse: [] } }).catch(() => null);
    throw error;
  }
  let walletFailed = false;
  if (method === 'wallet') {
    try { order = payOrderWithWallet({ orderCode: order.order_code, guildId, customerId: user.id, amount: total }).order; }
    catch (error) {
      walletFailed = true;
      console.error('[CHECKOUT] Wallet debit failed:', order.order_code, error.code || error.message);
    }
  }
  // The order is saved and maybe paid, so a problem from here on must never be reported as "no order".
  try {
    if (isClaudeProProduct(product)) clearClaudeProTermsAcceptance({ guildId, customerId: user.id, productKey: product.product_key });
    attachReferral(order);
    await announceOrder({ interaction, guildConfig, channel, ticket, order, product, isCtv });
  } catch (error) {
    console.error('[CHECKOUT] Order saved, follow-up failed:', order.order_code, error.message);
  }
  return { order, channel, walletFailed };
}

/** The order is saved by now. Every message here is best effort and never undoes it. */
async function announceOrder({ interaction, guildConfig, channel, ticket, order, product, isCtv }) {
  const { guild, guildId, user } = interaction;
  const E = createEmojiResolver(guildId);
  try {
    const log = guildConfig.order_log_channel_id ? await guild.channels.fetch(guildConfig.order_log_channel_id).catch(() => null) : null;
    if (log?.isTextBased()) saveOrderLogMessage(order.order_code, (await log.send({ content: buildOrderLogContent(order, guildId) })).id);
  } catch (error) { console.error('[CHECKOUT] Lỗi gửi log đơn:', error.message); }

  const { container, flags } = buildTicketWelcomeV2(ticket.ticket_code, user.id, 'ORDER', order.order_code, product.name, guildId);
  await channel.send({ components: [container, ...buildTicketControlComponents(ticket.id, user.id)], flags });
  await channel.send({ content: `${E('cenar_verified')} <@${user.id}> — Đơn hàng **${order.order_code}** đã được tạo!${order.note ? `\n> ${E('cenar_support')} ${verbatim(order.note)}` : ''}`,
    allowedMentions: { users: [user.id], parse: [] } }).catch(() => null);
  if (isCtv) await channel.send(buildCtvPriorityNotice(guildId, user.id, order, [guildConfig.support_role_id, guildConfig.shipper_role_id])).catch(() => null);

  if (order.payment_status === 'PAID') {
    const coverage = coverageText(order);
    await channel.send(card(0x22C55E,
      text(`### ${E('status_check')} Đã thanh toán ${money(order.total_amount)} bằng ví`),
      text(`${E('order_product')} **Sản phẩm:** ${order.quantity} × ${product.name}`, `${E('icon_duration')} **Thời hạn:** ${aiProductDuration(product)}`,
        coverage && `${E('panel_warranty')} **Bảo hành:** ${coverage}`),
      text('-# Nhân viên xử lý và giao hàng ngay trong ticket này.'))).catch(() => null);
    return;
  }
  await sendOrRefreshPaymentQr({ guild, orderCode: order.order_code }).catch(async (error) => {
    console.error('[CHECKOUT] Lỗi tạo QR PayOS:', order.order_code, error.message);
    await channel.send({ content: `${E('status_warn')} Chưa tạo được mã QR cho đơn **${order.order_code}**. Nhân viên sẽ gửi lại mã trong ticket này, bạn chưa cần chuyển tiền.`,
      allowedMentions: { parse: [] } }).catch(() => null);
  });
}
