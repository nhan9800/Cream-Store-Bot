import { isGeminiSalePaused, GEMINI_PAUSE_NOTICE } from '../config/geminiProAntigravity202611.js';
import { attachReferral } from './commissionService.js';
import { aiProductDuration, aiProductSubscriptionDuration } from '../utils/aiProductFacts.js';
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  MessageFlags,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  TextDisplayBuilder,
} from 'discord.js';
import { config } from '../config.js';
import { isMarketingWritePaused } from '../config/marketingAutomationPolicy.js';
import { createEmojiResolver, withButtonEmoji } from '../utils/emojiHelper.js';
import { accentFor } from '../utils/uiKit.js';
import { getTicketById, getTicketByChannelId } from './ticketService.js';
import {
  createOrder,
  getCompletedOrdersByCustomer,
  getLatestOrderByTicketChannel,
  getQueuePosition,
  saveOrderLogMessage,
} from './orderService.js';
import { sendOrderCreatedMessage } from './orderCreatedMessageService.js';
import { getProductById, isCatalogProductPaused } from './productCatalogService.js';
import { getGuildConfig } from './guildConfigService.js';
import { priceBoardChannelId } from '../config/storeForums202611.js';
import { openWarrantyTicket } from './warrantyService.js';
import { suggestWarranty, handleWarrantyTransfer, awaitingWarrantyOrder } from './supportWarrantyTransferService.js';
import { sendOrRefreshPaymentQr, sendVietQRPayment } from './paymentService.js';
import { buildQueuePositionV2 } from '../utils/embeds.js';
import { buildOrderLogContent } from '../utils/formatters.js';
import { emitStaffLog } from './staffLogService.js';
import { emitAutomationLog } from './automationLogService.js';
import { hasPurchaseNegation, isCommerceFollowup, isContextualPurchaseConfirmation } from './aiCommerceUnderstandingService.js';
import { acceptClaudeProTerms, claudeProTermsText, isClaudeProProduct } from '../config/claudeProTerms202611.js';

export const AI_SUPPORT_PREFIX = 'ai:support:';
const ORDER_CODE_PATTERN = /\b(?:CN|CR)_\d{6}\b/i;
const responseSlots = new Map();
const warrantyGuideSlots = new Map();
const orderConfirmationLocks = new Set();

const PRODUCT_HINT_GROUPS = Object.freeze([
  // Customers commonly shorten YouTube to "ytb" in Discord. Keep the
  // shorthand here so a price/advice question still reaches the commerce
  // resolver instead of falling through to a generic support reply.
  ['youtube', ['youtube', 'yt premium', 'ytb', 'yout', 'yt']],
  ['netflix', ['netflix', 'net']],
  ['spotify', ['spotify', 'spot', 'spoti']],
  ['discord', ['discord', 'nitro', 'nichu', 'boost server', 'server boost', 'decor']],
  ['chatgpt', ['chatgpt', 'chat gpt', 'gpt plus', 'gpt']],
  ['gemini', ['gemini', 'google one']],
  ['capcut', ['capcut']],
  ['canva', ['canva']],
  ['office', ['office', 'onedrive']],
  ['claude', ['claude']],
  ['adobe', ['adobe']],
  ['gearup', ['gearup', 'booster']],
  ['exitlag', ['exitlag', 'exit lag']],
  ['locket', ['locket', 'locket gold']],
  ['windows', ['windows', 'win 10', 'win 11']],
  ['development', ['thiet ke website', 'design website', 'setup server', 'bot custom', 'dev bot', 'dev web']],
]);

function normalize(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase();
}

function short(value, max = 90) {
  const text = String(value || '').replace(/\s+/g, ' ').trim();
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

function money(value) {
  return `${Number(value || 0).toLocaleString('vi-VN')}đ`;
}

function orderDate(order) {
  const value = order.completed_at || order.created_at;
  const timestamp = Math.floor(new Date(value).getTime() / 1000);
  return Number.isFinite(timestamp) ? `<t:${timestamp}:d>` : 'không rõ ngày';
}

function orderDateLabel(order) {
  const date = new Date(order.completed_at || order.created_at);
  return Number.isFinite(date.getTime())
    ? date.toLocaleDateString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })
    : 'không rõ ngày';
}

function messagePayload(lines, color = accentFor('info'), rows = []) {
  const container = new ContainerBuilder()
    .setAccentColor(color)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(lines.filter(Boolean).join('\n')));
  return {
    components: [container, ...rows],
    flags: MessageFlags.IsComponentsV2,
    allowedMentions: { parse: [] },
  };
}

export function extractOrderCode(content) {
  return String(content || '').match(ORDER_CODE_PATTERN)?.[0]?.toUpperCase() || null;
}

export function classifyCustomerIntent(content) {
  const text = normalize(content).replace(/[^a-z0-9_?]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!text.trim()) return 'GENERAL';
  const productMentioned = PRODUCT_HINT_GROUPS.some(([, hints]) => hints.some((hint) => ` ${text} `.includes(` ${hint} `)));
  // Support requests take precedence over words such as "mua" or "chot" in
  // the customer's description of an existing order. None of these intents
  // is evidence that a payment, refund or warranty has been approved.
  const humanRequest = /\b(?:gap|noi chuyen voi|chuyen (?:cho|toi|sang)|goi|nho)\s+(?:staff|admin|nhan vien|nguoi that)\b/;
  const humanRequestText = text
    .replace(/\b(?:khong|chua|dung|khoan|co can|co phai)\s+(?:can\s+)?(?:gap|noi chuyen voi|chuyen (?:cho|toi|sang)|goi|nho)\s+(?:staff|admin|nhan vien|nguoi that)\b/g, '');
  if (humanRequest.test(humanRequestText)) return 'HUMAN_SUPPORT';

  const refundText = text.replace(/\b(?:(?:khong|dung|khoan)\s+(?:(?:muon|can|yeu cau|doi)\s+)?|chua\s+(?:muon|can|yeu cau|doi)\s+)(?:hoan tien|refund|tra lai tien|tra tien lai)\b/g, '');
  const refundSignal = /\b(?:hoan tien|refund|tra lai tien|tra tien lai)\b/.test(refundText);
  const refundPolicy = /\b(?:chinh sach (?:hoan tien|refund)|(?:hoan tien|refund) (?:the nao|ra sao)|co (?:duoc )?(?:hoan tien|refund))\b/.test(refundText)
    || (/\b(?:neu|gia su)\b/.test(refundText) && refundSignal);
  const refundRequest = /\b(?:muon|can|xin|yeu cau|doi|nho|hay)\s+(?:shop\s+)?(?:hoan tien|refund|tra lai tien)\b/.test(refundText)
    || /\b(?:hoan tien|refund|tra lai tien)\s+(?:cho|giup|dum|minh|em|toi|don)\b/.test(refundText)
    || /\b(?:chua|cham|doi|bao gio|khi nao)\b.*\b(?:hoan tien|refund)\b/.test(refundText);
  if (refundSignal && (refundRequest || !refundPolicy)) return 'REFUND';

  const paymentProblem = /\b(?:tru tien|chuyen nham|chuyen thieu|chuyen du|thanh toan (?:loi|that bai)|loi thanh toan|qr (?:loi|het han)|quet qr khong duoc)\b/.test(text)
    || /\b(?:kiem tra|check)\s+(?:giao dich|thanh toan|chuyen khoan)\b/.test(text);
  if (paymentProblem) return 'PAYMENT';
  const paymentSignal = /\b(?:da|vua)\s+(?:chuyen khoan|ck|bank|thanh toan)\b/.test(text)
    || /\b(?:chuyen khoan|ck|bank|thanh toan)\s+(?:xong|roi)\b/.test(text)
    || /\b(?:chuyen khoan|thanh toan)\s+chua (?:nhan|cap nhat|xac nhan)\b/.test(text);
  const orderStatusSignal = /\b(?:tra don|kiem tra don|check don|tien do|trang thai don|don hang (?:den dau|the nao)|bao gio (?:giao|nhan|co) hang|khi nao (?:giao|nhan|co) hang|chua (?:giao|nhan duoc) hang)\b/.test(text)
    || /\b(?:don (?:nay|cua minh|cua em|cua toi)|cn_\d{6}|cr_\d{6})\b.*\b(?:den dau|xong chua|xu ly|giao chua|cho lau|sao roi)\b/.test(text)
    || /^(?:ma don )?(?:cn|cr)_\d{6}$/.test(text);

  const warrantyPolicyQuestion = /\b(?:bao hanh|bh)\b/.test(text)
    && /chinh sach|bao lau|the nao|ra sao|may (ngay|thang|gio|tieng)|co (?:duoc )?(?:bao hanh|bh)|full bh|khong bh|(?:bao hanh|bh)\s+\d+\s+(?:ngay|thang|gio|tieng)/.test(text);
  const hypotheticalFault = (warrantyPolicyQuestion || refundPolicy) && /\b(?:neu|lo|gia su|trong truong hop)\b/.test(text)
    && !/\b(?:da|dang|vua|hom qua|hom nay|hien tai)\b/.test(text);
  const actualFault = !hypotheticalFault && (/mat premium|bi out|out fam|het han som|sai (pass|mat khau)|khong dang nhap|(?:tai khoan|acc) (loi|die|hong)|bi khoa|bi quet|mat goi/.test(text)
    || (productMentioned && /\bloi\b|\bhong\b|\bdie\b|khong dung duoc|khong vao duoc|mat quyen/.test(text.replace(/\bquyen loi\b/g, ' '))));
  const warrantySignal = (!warrantyPolicyQuestion && /bao hanh/.test(text)) || actualFault;
  if (warrantySignal) return 'WARRANTY';
  if (paymentSignal) return 'PAYMENT';
  if (orderStatusSignal) return 'ORDER_LOOKUP';
  if (refundPolicy) return 'PRODUCT_ADVICE';
  // A retrospective statement is not an instruction to order a second time.
  if (/\b(?:da|hom qua|hom truoc)\s+(?:chot|mua|dat mua|lay goi|len don)\b/.test(text)
    && !/\b(?:muon|can)\s+mua (?:them|tiep)\b/.test(text)) return 'ORDER_LOOKUP';
  // A customer can mention a confirmation word while explicitly saying they
  // have not decided yet (for example, "chưa chốt thời hạn"). Treat that as
  // an open purchase conversation so the bot asks one useful follow-up
  // question instead of creating a confirmation step too early.
  const confirmationSignal = /\b(chot|dat mua|xac nhan mua|ok lay|oke lay|mua ngay|mua luon|lay goi|lay cai|len don|tao don|lam luon|dong y)\b/.test(text);
  const unresolvedConfirmation = hasPurchaseNegation(content);
  if (confirmationSignal && !unresolvedConfirmation) return 'PURCHASE_CONFIRM';
  if (unresolvedConfirmation && !/\b(?:muon mua|can mua)\b/.test(text)) return productMentioned ? 'PRODUCT_ADVICE' : 'SUPPORT';
  if (/\b(muon mua|can mua|mua goi|dat hang|dat giup|lay giup)\b/.test(text)
    || (productMentioned && /\bcho minh\b/.test(text) && !/\bcho minh hoi\b/.test(text))) return 'PURCHASE';
  if (warrantyPolicyQuestion || /gia bao nhieu|gia sao|bao nhieu tien|con hang|goi nao|san pham nao|bang gia|ngan sach/.test(text)
    || /tu van/.test(text)
    || (productMentioned && /gia|mua|thang|goi|bao nhieu|\b(?:toi da|duoi|khong qua)\b/.test(text))) return 'PRODUCT_ADVICE';
  if (/shop oi|ho tro|giup|minh hoi|cho hoi|lam sao|the nao|tai sao|khong biet/.test(text) || /\?$/.test(text.trim())) return 'SUPPORT';
  return 'GENERAL';
}

export function hasExplicitPurchaseConfirmation(content) {
  return classifyCustomerIntent(content) === 'PURCHASE_CONFIRM';
}

export function sanitizeCustomerTextForAi(content) {
  return String(content || '')
    .replace(/\b(?:authorization\s*[:=]\s*)?bearer\s+[a-z0-9._~+\/-]+=*/gi, '[TOKEN ĐÃ ẨN]')
    .replace(/\b(?:cookie|set-cookie)\s*[:=]\s*[^\r\n]+/gi, '[COOKIE ĐÃ ẨN]')
    .replace(/\b(?:access[_ -]?token|refresh[_ -]?token|token|api[_ -]?key|client[_ -]?secret|session[_ -]?(?:id|token))\s*["']?\s*[:=]\s*["']?[^\s"',;]+/gi, '[THÔNG TIN XÁC THỰC ĐÃ ẨN]')
    .replace(/\b(?:sk-(?:proj-)?[a-z0-9_-]{16,}|gsk_[a-z0-9_-]{16,}|AIza[a-z0-9_-]{20,})\b/gi, '[API KEY ĐÃ ẨN]')
    .replace(/https?:\/\/\S+/gi, '[LIÊN KẾT ĐÃ ẨN]')
    .replace(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi, '[EMAIL ĐÃ ẨN]')
    .replace(/\b(password|pass|mật khẩu|mat khau)\s*[:=]\s*\S+/gi, '$1: [ĐÃ ẨN]')
    .replace(/\b(otp|mã otp|ma otp|2fa)\s*[:=]?\s*\d{4,8}\b/gi, '$1: [ĐÃ ẨN]')
    .replace(/(?<![A-Z_])\b\d{9,16}\b(?!_\d)/gi, '[SỐ NHẠY CẢM ĐÃ ẨN]')
    .replace(/\b[A-Za-z\d_-]{20,}\.[A-Za-z\d_-]{6,}\.[A-Za-z\d_-]{20,}\b/g, '[TOKEN ĐÃ ẨN]')
    .slice(0, 1800);
}

export function claimAiResponseSlot(key, cooldownSeconds, now = Date.now()) {
  const normalizedKey = String(key || '');
  const expiresAt = responseSlots.get(normalizedKey) || 0;
  if (expiresAt > now) return false;
  responseSlots.set(normalizedKey, now + Math.max(1, Number(cooldownSeconds) || 1) * 1000);
  if (responseSlots.size > 2000) {
    for (const [entry, expiry] of responseSlots) if (expiry <= now) responseSlots.delete(entry);
  }
  return true;
}

export function isAiPublicChannel(message) {
  const allowed = new Set((config.aiPublicChannelIds || []).map(String));
  return allowed.has(String(message?.channel?.id || ''));
}

export function shouldAiReplyInPublic(message, { mentioned = false, isStaff = false } = {}) {
  // Promotion and campaign channels can remain paused while support stays
  // available in tickets. Do not enqueue an AI reply there, because the
  // Discord write boundary intentionally rejects campaign writes.
  if (isMarketingWritePaused(message?.channel?.id)) return false;
  if (isStaff) return Boolean(mentioned);
  if (mentioned) return true;
  return isAiPublicChannel(message)
    && String(message?.content || '').trim().length >= 5
    && classifyCustomerIntent(message.content) !== 'GENERAL';
}

export function shouldAiReplyInTicket(message, ticket) {
  if (!ticket || ticket.status !== 'OPEN' || ticket.customer_id !== message.author?.id) return false;
  const intent = classifyCustomerIntent(message.content);
  return message.mentions?.has?.(message.client.user)
    || intent !== 'GENERAL'
    || isCommerceFollowup(message.content)
    || isContextualPurchaseConfirmation(message.content)
    || /\?/.test(String(message.content || ''));
}

export function matchWarrantyOrders(orders, content) {
  const text = normalize(content);
  const matchedGroups = PRODUCT_HINT_GROUPS.filter(([, hints]) => hints.some((hint) => text.includes(hint)));
  if (!matchedGroups.length) return orders;
  const filtered = orders.filter((order) => {
    const product = normalize(order.product_name);
    return matchedGroups.some(([, hints]) => hints.some((hint) => product.includes(hint)));
  });
  return filtered.length ? filtered : orders;
}

export function buildWarrantyLookupPayload({ ticket, guildId, orders = [], reason = null }) {
  const E = createEmojiResolver(guildId);
  const validOrders = orders.slice(0, 5);
  const lines = [
    `## ${E('warranty_shield')} TRỢ LÝ TRA ĐƠN BẢO HÀNH`,
    reason ? `> ${E('status_warn')} ${reason}` : `> ${E('status_info')} Bạn chưa cần nhớ chính xác mã đơn; hệ thống đã tra lịch sử của đúng tài khoản Discord này.`,
  ];
  const rows = [];

  if (validOrders.length) {
    lines.push(
      '',
      `${E('status_check')} Tìm thấy **${validOrders.length} đơn đã hoàn thành** có thể phù hợp. Hãy chọn đúng đơn đang gặp lỗi:`,
      ...validOrders.map((order) => `${E('order_id')} \`${order.order_code}\` · **${short(order.product_name, 70)}** · ${orderDate(order)}`),
      `-# Chọn đơn chỉ mở hồ sơ bảo hành; bot không tự kết luận lỗi hay cam kết phương án xử lý.`,
    );
    const select = new StringSelectMenuBuilder()
      .setCustomId(`${AI_SUPPORT_PREFIX}warranty_select:${ticket.id}`)
      .setPlaceholder('Chọn đơn cần bảo hành')
      .setMinValues(1)
      .setMaxValues(1)
      .addOptions(validOrders.map((order) => new StringSelectMenuOptionBuilder()
        .setLabel(short(`${order.order_code} · ${order.product_name}`, 100))
        .setDescription(short(`Mua ${orderDateLabel(order)} · ${order.status}`, 100))
        .setValue(order.order_code)));
    rows.push(new ActionRowBuilder().addComponents(select));
  } else {
    lines.push(
      '',
      `${E('status_warn')} Hệ thống chưa tìm thấy đơn hoàn thành phù hợp trên tài khoản Discord này.`,
      `${E('icon_clipboard')} Vui lòng gửi **tên sản phẩm · ngày mua gần đúng · email nhận hàng (nếu có) · nội dung chuyển khoản hoặc ảnh giao dịch**.`,
      `${E('cenar_support')} AI sẽ không tạo đơn 0đ hay lịch sử giả; thông tin sẽ được chuyển để staff xác minh thủ công.`,
    );
    const escalate = withButtonEmoji(
      new ButtonBuilder()
        .setCustomId(`${AI_SUPPORT_PREFIX}escalate:${ticket.id}`)
        .setLabel('Chuyển Staff Xác Minh')
        .setStyle(ButtonStyle.Secondary),
      E.component('cenar_support'),
    );
    rows.push(new ActionRowBuilder().addComponents(escalate));
  }
  return messagePayload(lines, validOrders.length ? accentFor('info') : accentFor('warning'), rows);
}

export async function sendTicketAiWelcome({ channel, ticket, guildId }) {
  if (!channel?.isTextBased?.() || !ticket || ticket.ticket_type === 'APPEAL') return null;
  const E = createEmojiResolver(guildId);
  const priceChannelId = priceBoardChannelId(guildId, getGuildConfig(guildId));
  const priceUrl = priceChannelId ? `https://discord.com/channels/${guildId}/${priceChannelId}` : null;
  const lookup = withButtonEmoji(
    new ButtonBuilder()
      .setCustomId(`${AI_SUPPORT_PREFIX}warranty_lookup:${ticket.id}`)
      .setLabel('Tra Đơn Bảo Hành')
      .setStyle(ButtonStyle.Secondary),
    E.component('warranty_shield'),
  );
  const prices = priceUrl ? withButtonEmoji(
    new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Xem Bảng Giá').setURL(priceUrl),
    E.component('icon_price'),
  ) : null;
  const typeLine = ticket.ticket_type === 'ORDER'
    ? 'Hãy gửi tên sản phẩm, thời hạn và số lượng. AI sẽ tư vấn từ bảng giá thật; khi bạn chốt, bot tạo bước xác nhận trước khi lên đơn.'
    : 'Hãy mô tả vấn đề. Nếu đây là yêu cầu bảo hành hoặc bạn tạo nhầm loại ticket, dùng nút tra đơn bên dưới.';
  return channel.send(messagePayload([
    `## ${E('icon_brain')} CENAR AI ĐANG TRỰC`,
    `> ${E('cenar_support')} ${typeLine}`,
    `${E('status_info')} Staff nhắn vào ticket sẽ tạm tiếp quản; AI tự quay lại sau thời gian tạm nghỉ nếu khách vẫn cần hỗ trợ.`,
    `${E('status_warn')} AI không xác nhận thanh toán, hoàn tiền, kết quả bảo hành hoặc yêu cầu mật khẩu/OTP.`,
  ], accentFor('info'), [new ActionRowBuilder().addComponents(...[lookup, prices].filter(Boolean))]));
}

async function sendWarrantyOpened(message, result, orderCode) {
  if (!result.channel?.id) {
    throw new Error('Hồ sơ bảo hành cũ không còn kênh xử lý; cần staff khôi phục thủ công.');
  }
  const E = createEmojiResolver(message.guildId);
  const text = result.reused
    ? `${E('status_info')} Đơn \`${orderCode}\` đã có hồ sơ bảo hành tại <#${result.channel.id}>.`
    : `${E('status_check')} Mình đã xác minh đơn \`${orderCode}\` thuộc đúng tài khoản của bạn và mở hồ sơ tại <#${result.channel.id}>.`;
  await message.channel.send({ content: text, allowedMentions: { parse: [] } });
}

function beforePurchase(text) {
  return /\b(?:chua (?:tung )?mua|truoc khi mua|dinh mua|tinh mua|neu (?:minh |em |toi )?mua)\b/.test(normalize(text));
}

export async function triageSupportForm(channel, ticket, form) {
  if (!config.supportToWarrantyEnabled || ticket.ticket_type !== 'SUPPORT') return false;
  const text = [form.topic, form.issue].join('\n');
  if (beforePurchase(text) || ![text, form.topic, form.issue].some(value => classifyCustomerIntent(value) === 'WARRANTY')) return false;
  if (classifyCustomerIntent(text) === 'PRODUCT_ADVICE' && classifyCustomerIntent(form.issue) !== 'WARRANTY') return false;
  return suggestWarranty(channel, ticket, extractOrderCode(form.code) || extractOrderCode(text), text);
}

export async function triageWarrantyMessage(message, ticket) {
  const intent = classifyCustomerIntent(message.content);
  const code = extractOrderCode(message.content);
  const answer = config.supportToWarrantyEnabled && code && intent === 'ORDER_LOOKUP'
    && message.content.trim().toUpperCase() === code && awaitingWarrantyOrder(ticket.id);
  if (!answer && intent !== 'WARRANTY') return false;
  if (config.supportToWarrantyEnabled) {
    if (message.author.id !== ticket.customer_id || message.guildId !== ticket.guild_id || beforePurchase(message.content)) return false;
    if (code && ticket.ticket_type === 'WARRANTY' && ticket.related_order_code === code) return false;
    return suggestWarranty(message.channel, ticket, code, answer ? '' : message.content);
  }
  const key = `${message.guildId}:${ticket.id}`;
  const now = Date.now();
  if ((warrantyGuideSlots.get(key) || 0) > now) return true;
  warrantyGuideSlots.set(key, now + 30_000);

  const orderCode = extractOrderCode(message.content);
  if (orderCode && ticket.ticket_type === 'WARRANTY' && ticket.related_order_code === orderCode) {
    return false;
  }

  if (orderCode) {
    try {
      const result = await openWarrantyTicket({
        guild: message.guild,
        customerId: message.author.id,
        actorId: message.client.user.id,
        orderCode,
        reason: short(message.content, 500),
      });
      await sendWarrantyOpened(message, result, orderCode);
    } catch (error) {
      const orders = matchWarrantyOrders(
        getCompletedOrdersByCustomer(message.guildId, message.author.id, 25),
        message.content,
      );
      await message.channel.send(buildWarrantyLookupPayload({
        ticket,
        guildId: message.guildId,
        orders,
        reason: 'Mã vừa gửi chưa thể xác minh với tài khoản Discord của bạn. Vui lòng chọn từ lịch sử bên dưới hoặc chuyển staff kiểm tra.',
      }));
    }
    return true;
  }

  const orders = matchWarrantyOrders(
    getCompletedOrdersByCustomer(message.guildId, message.author.id, 25),
    message.content,
  );
  await message.channel.send(buildWarrantyLookupPayload({ ticket, guildId: message.guildId, orders }));
  return true;
}

function resolveOrderProduct(guildId, productId) {
  const product = getProductById(Number(productId));
  if (isGeminiSalePaused(product)) throw new Error(GEMINI_PAUSE_NOTICE);
  if (!product || Number(product.is_active) !== 1 || isCatalogProductPaused(product)) {
    throw new Error('Sản phẩm này đang tạm ngưng nhận đơn mới.');
  }
  if (!['WEB', String(guildId)].includes(String(product.guild_id))) throw new Error('Sản phẩm không thuộc cửa hàng này.');
  if (!Number.isFinite(Number(product.price)) || Number(product.price) <= 0) {
    throw new Error('Sản phẩm cần staff báo giá trước khi tạo đơn.');
  }
  return product;
}

function productDurationLabel(product) {
  return aiProductDuration(product);
}

function productQuoteRevision(product) {
  const timestamp = new Date(product.updated_at || product.created_at || 0).getTime();
  return Number.isFinite(timestamp) && timestamp > 0 ? Math.trunc(timestamp).toString(36) : 'catalog';
}

export function evaluateCatalogOrderQuote(product, quantity, quotedTotal, quotedRevision) {
  const safeQuantity = Math.min(10, Math.max(1, Number.parseInt(quantity, 10) || 1));
  const currentTotal = Math.trunc(Number(product?.price || 0) * safeQuantity);
  const currentRevision = productQuoteRevision(product || {});
  return {
    quantity: safeQuantity,
    currentTotal,
    currentRevision,
    isCurrent: Number.isSafeInteger(Number(quotedTotal))
      && Number(quotedTotal) === currentTotal
      && String(quotedRevision || '') === currentRevision,
  };
}

export function buildAiOrderConfirmationPayload({ guildId, ticket, product, quantity = 1, notice = null }) {
  const safeQuantity = Math.min(10, Math.max(1, Number.parseInt(quantity, 10) || 1));
  const total = Math.trunc(Number(product.price) * safeQuantity);
  const revision = productQuoteRevision(product);
  const E = createEmojiResolver(guildId);
  const confirm = withButtonEmoji(
    new ButtonBuilder()
      .setCustomId(`${AI_SUPPORT_PREFIX}order_confirm:${ticket.id}:${product.id}:${safeQuantity}:${total}:${revision}`)
      .setLabel('Xác Nhận Tạo Đơn & QR')
      .setStyle(ButtonStyle.Success),
    E.component('status_check'),
  );
  const cancel = withButtonEmoji(
    new ButtonBuilder()
      .setCustomId(`${AI_SUPPORT_PREFIX}order_cancel:${ticket.id}`)
      .setLabel('Chọn Lại Sau')
      .setStyle(ButtonStyle.Secondary),
    E.component('status_cross'),
  );
  const claudeTerms = isClaudeProProduct(product) ? [claudeProTermsText({ emoji: E }), E('status_check') + ' Bấm nút xanh chỉ sau khi bạn đã đọc và chấp nhận toàn bộ điều khoản trên.'] : [];
  return messagePayload([
    `## ${E('icon_cart')} MÌNH ĐÃ CHUẨN BỊ ĐƠN CHO BẠN`,
    notice ? `> ${E('status_warn')} ${notice}` : `> ${E('status_info')} Bạn kiểm tra lại một lượt trước khi mình lên đơn và tạo mã QR nhé.`,
    '',
    `${E('order_product')} **Sản phẩm** — ${product.name}`,
    `${E('icon_duration')} **Thời hạn** — ${productDurationLabel(product)}`,
    product.warranty_policy ? `${E('warranty_shield')} **Bảo hành** — ${product.warranty_policy}` : null,
    `${E('icon_clipboard')} **Số lượng** — ${safeQuantity}`,
    `${E('payment_money')} **Đơn giá** — ${money(product.price)}`,
    `${E('payment_money')} **Tổng thanh toán** — **${money(total)}**`,
    '',
    `${E('status_warn')} Chỉ khi chính bạn bấm nút xanh thì hệ thống mới tạo đơn và gửi QR.`,
    ...claudeTerms,
  ], accentFor(notice ? 'warning' : 'info'), [new ActionRowBuilder().addComponents(confirm, cancel)]);
}

export function buildAiProductSelectionPayload({ guildId, ticket, products = [], quantity = 1 }) {
  const E = createEmojiResolver(guildId);
  const safeQuantity = Math.min(10, Math.max(1, Number.parseInt(quantity, 10) || 1));
  const available = products
    .filter((product) => product && Number(product.is_active) === 1 && Number(product.price) > 0)
    .slice(0, 10);
  if (!available.length) throw new Error('Chưa có gói đang mở bán phù hợp để lựa chọn.');
  const select = new StringSelectMenuBuilder()
    .setCustomId(`${AI_SUPPORT_PREFIX}order_select:${ticket.id}:${safeQuantity}`)
    .setPlaceholder('Chọn đúng gói bạn muốn mua')
    .setMinValues(1)
    .setMaxValues(1)
    .addOptions(available.map((product) => new StringSelectMenuOptionBuilder()
      .setLabel(short(product.name, 100))
      .setDescription(short(`${money(product.price)} · ${productDurationLabel(product)}${product.warranty_policy ? ` · ${product.warranty_policy}` : ''}`, 100))
      .setValue(String(product.id))));
  return messagePayload([
    `## ${E('icon_brain')} MÌNH CẦN BẠN CHỌN ĐÚNG GÓI`,
    `> ${E('status_info')} Mình nhận ra sản phẩm bạn cần, nhưng catalog đang có vài lựa chọn gần giống nhau. Chọn một gói bên dưới để tránh lên nhầm đơn nhé.`,
    `${E('icon_clipboard')} **Số lượng dự kiến** — ${safeQuantity}`,
    `${E('status_warn')} Bước này chưa tạo đơn và chưa phát sinh thanh toán.`,
  ], accentFor('info'), [new ActionRowBuilder().addComponents(select)]);
}

async function validateMessageCanPrepareOrder(message) {
  const ticket = getTicketByChannelId(message.channel.id);
  if (!ticket || ticket.status !== 'OPEN' || ticket.ticket_type !== 'ORDER') {
    throw new Error('AI chỉ chuẩn bị đơn trong ticket mua hàng đang mở.');
  }
  if (ticket.customer_id !== message.author.id) throw new Error('Chỉ chủ ticket mới có thể chốt đơn.');
  const existing = getLatestOrderByTicketChannel(ticket.channel_id);
  if (existing && !['COMPLETED', 'CANCELLED'].includes(existing.status)) {
    throw new Error(`Ticket đã có đơn ${existing.order_code} đang xử lý.`);
  }
  return ticket;
}

export async function sendAiProductSelection(message, { products, quantity = 1 }) {
  const ticket = await validateMessageCanPrepareOrder(message);
  const currentProducts = products.map((product) => resolveOrderProduct(message.guildId, product.id));
  await message.channel.send(buildAiProductSelectionPayload({
    guildId: message.guildId,
    ticket,
    products: currentProducts,
    quantity,
  }));
  return { ticket, products: currentProducts };
}

export async function prepareAiOrderConfirmation(message, { productId, quantity = 1 }) {
  const ticket = await validateMessageCanPrepareOrder(message);
  const product = resolveOrderProduct(message.guildId, productId);
  const safeQuantity = Math.min(10, Math.max(1, Number.parseInt(quantity, 10) || 1));
  const total = Math.trunc(Number(product.price) * safeQuantity);
  await message.channel.send(buildAiOrderConfirmationPayload({
    guildId: message.guildId,
    ticket,
    product,
    quantity: safeQuantity,
  }));
  return { ticket, product, quantity: safeQuantity, total };
}

async function createVerifiedOrderFromInteraction(interaction, ticket, product, quantity) {
  const guildConfig = getGuildConfig(interaction.guildId);
  if (!guildConfig?.order_log_channel_id) throw new Error('Server chưa cấu hình kênh log đơn hàng.');
  const existing = getLatestOrderByTicketChannel(ticket.channel_id);
  if (existing && !['COMPLETED', 'CANCELLED'].includes(existing.status)) {
    throw new Error(`Ticket đã có đơn ${existing.order_code} đang xử lý.`);
  }
  const total = Number(product.price) * quantity;
  const effectiveDays = aiProductSubscriptionDuration(product).days;
  const order = createOrder({
    guildId: interaction.guildId,
    ticketId: ticket.id,
    ticketChannelId: ticket.channel_id,
    customerId: ticket.customer_id,
    productId: product.id,
    productName: product.name,
    serviceType: product.service_type,
    quantity,
    note: `AI hỗ trợ · catalog #${product.id} · khách xác nhận bằng nút`,
    totalAmount: total,
    durationMonths: effectiveDays ? 0 : (product.duration_months ?? 1),
    durationDays: effectiveDays || null,
    orderLogChannelId: guildConfig.order_log_channel_id,
    createdById: interaction.client.user.id,
  });
  attachReferral(order);

  const orderLogChannel = await interaction.guild.channels.fetch(guildConfig.order_log_channel_id);
  const logMessage = await orderLogChannel.send({ content: buildOrderLogContent(order) });
  saveOrderLogMessage(order.order_code, logMessage.id);
  const queue = getQueuePosition(order);
  const { container: queueContainer, actionRow: queueActionRow } = buildQueuePositionV2(order, queue.position, queue.total);
  await sendOrderCreatedMessage({
    ticketChannel: interaction.channel,
    order,
    orderChannelId: guildConfig.order_log_channel_id,
    extraComponents: [queueContainer, queueActionRow],
  });

  let qrProvider = 'PAYOS';
  try {
    await sendOrRefreshPaymentQr({ guild: interaction.guild, orderCode: order.order_code });
  } catch (payosError) {
    if (['PAYMENT_RECONCILIATION_REQUIRED', 'PAYMENT_IDENTITY_MISMATCH', 'PAYMENT_METHOD_LOCKED', 'PAYMENT_DELIVERY_FAILED'].includes(payosError.code)) throw payosError;
    qrProvider = 'VIETQR';
    await sendVietQRPayment({ guild: interaction.guild, orderCode: order.order_code }).catch(async (vietqrError) => {
      qrProvider = null;
      const E = createEmojiResolver(interaction.guildId);
      await interaction.channel.send({
        content: `${E('status_warn')} Đơn đã tạo nhưng chưa sinh được QR. Staff đã nhận log để kiểm tra.`,
        allowedMentions: { parse: [] },
      });
      await emitAutomationLog(interaction.client, {
        guildId: interaction.guildId,
        customerId: ticket.customer_id,
        action: 'AI_ORDER_QR_FAILED',
        title: 'ĐƠN AI CHƯA TẠO ĐƯỢC QR',
        summary: 'Đơn đã được tạo đúng giá catalog nhưng cả PayOS và VietQR đều chưa phản hồi thành công. Staff cần kiểm tra và cấp lại QR.',
        reference: order.order_code,
        status: 'danger',
        fields: [
          { label: 'PayOS', value: short(payosError.message, 160), emoji: 'status_warn' },
          { label: 'VietQR', value: short(vietqrError.message, 160), emoji: 'status_warn' },
        ],
      });
      console.error('[AI ORDER] Không tạo được QR:', payosError.message, vietqrError.message);
    });
  }

  await emitStaffLog(interaction.client, {
    guildId: interaction.guildId,
    actorId: interaction.client.user.id,
    targetId: ticket.customer_id,
    action: 'AI_ORDER_CREATE_CONFIRMED',
    detail: `${product.name} x${quantity} · giá catalog ${total}`,
    relatedOrderCode: order.order_code,
    relatedTicketCode: ticket.ticket_code,
  });
  return { order, qrProvider };
}

async function validateOwnedTicket(interaction, ticketId) {
  const ticket = getTicketById(Number(ticketId));
  if (!ticket || ticket.guild_id !== interaction.guildId || ticket.status !== 'OPEN') {
    throw new Error('Ticket không còn hoạt động.');
  }
  if (ticket.customer_id !== interaction.user.id) throw new Error('Chỉ chủ ticket mới dùng được thao tác này.');
  return ticket;
}

async function replyEphemeral(interaction, content) {
  const payload = typeof content === 'string' ? { content } : content;
  const next = {
    ...payload,
    flags: (Number(payload.flags) || 0) | MessageFlags.Ephemeral,
    allowedMentions: { parse: [] },
  };
  if (interaction.deferred) {
    const { flags: _flags, ...editPayload } = next;
    return interaction.editReply(editPayload);
  }
  return interaction.replied ? interaction.followUp(next) : interaction.reply(next);
}

export async function handleAiSupportInteraction(interaction) {
  if (!interaction.customId?.startsWith(AI_SUPPORT_PREFIX)) return false;
  if (!interaction.inGuild?.()) return true;
  const parts = interaction.customId.slice(AI_SUPPORT_PREFIX.length).split(':');
  const action = parts[0];
  const E = createEmojiResolver(interaction.guildId);

  try {
    if (action === 'transfer' || (config.supportToWarrantyEnabled && ['warranty_select', 'warranty_lookup'].includes(action))) {
      await handleWarrantyTransfer(interaction, parts);
      return true;
    }
    if (!claimAiResponseSlot(
      `interaction:${interaction.guildId}:${interaction.user.id}:${action}`,
      action === 'order_confirm' ? 10 : 5,
    )) {
      await replyEphemeral(interaction, `${E('icon_clock')} Thao tác vừa được tiếp nhận; vui lòng không bấm liên tục.`);
      return true;
    }

    if (action === 'warranty_lookup') {
      const ticket = await validateOwnedTicket(interaction, parts[1]);
      const orders = getCompletedOrdersByCustomer(interaction.guildId, interaction.user.id, 25);
      await replyEphemeral(interaction, buildWarrantyLookupPayload({ ticket, guildId: interaction.guildId, orders }));
      return true;
    }

    if (action === 'warranty_select' && interaction.isStringSelectMenu()) {
      const ticket = await validateOwnedTicket(interaction, parts[1]);
      const orderCode = String(interaction.values[0] || '').toUpperCase();
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const result = await openWarrantyTicket({
        guild: interaction.guild,
        customerId: interaction.user.id,
        actorId: interaction.client.user.id,
        orderCode,
        reason: 'Khách chọn đơn qua trợ lý AI',
      });
      if (!result.channel?.id) throw new Error('Hồ sơ bảo hành cũ không còn kênh xử lý; đã chuyển staff kiểm tra.');
      await interaction.editReply(`${E('status_check')} Đã ${result.reused ? 'mở lại' : 'tạo'} hồ sơ bảo hành tại <#${result.channel.id}>.`);
      return true;
    }

    if (action === 'escalate') {
      const ticket = await validateOwnedTicket(interaction, parts[1]);
      await emitAutomationLog(interaction.client, {
        guildId: interaction.guildId,
        customerId: interaction.user.id,
        action: 'AI_SUPPORT_ESCALATED',
        title: 'AI CHUYỂN YÊU CẦU CHO STAFF',
        summary: 'Khách không tìm thấy mã đơn hoặc lịch sử hoàn thành phù hợp; cần xác minh thủ công.',
        reference: ticket.ticket_code,
        status: 'warning',
        fields: [{ label: 'Ticket', value: `#${interaction.channel.name}`, emoji: 'ticket_open' }],
      });
      await replyEphemeral(interaction, `${E('status_check')} Đã chuyển yêu cầu sang staff. Hãy bổ sung tên sản phẩm, ngày mua gần đúng và bằng chứng thanh toán trong ticket này.`);
      return true;
    }

    if (action === 'order_cancel') {
      await validateOwnedTicket(interaction, parts[1]);
      const cancelled = messagePayload([
        `## ${E('status_cross')} ĐÃ HUỶ BƯỚC TẠO ĐƠN`,
        `${E('status_info')} Chưa có đơn hàng hoặc giao dịch thanh toán nào được tạo.`,
      ], accentFor('warning'));
      await interaction.update({
        components: cancelled.components,
        allowedMentions: { parse: [] },
      });
      return true;
    }

    if (action === 'order_select' && interaction.isStringSelectMenu()) {
      const ticket = await validateOwnedTicket(interaction, parts[1]);
      if (ticket.ticket_type !== 'ORDER') throw new Error('Đây không phải ticket mua hàng.');
      const existing = getLatestOrderByTicketChannel(ticket.channel_id);
      if (existing && !['COMPLETED', 'CANCELLED'].includes(existing.status)) {
        throw new Error(`Ticket đã có đơn ${existing.order_code} đang xử lý.`);
      }
      const product = resolveOrderProduct(interaction.guildId, interaction.values[0]);
      const quantity = Math.min(10, Math.max(1, Number.parseInt(parts[2], 10) || 1));
      const confirmation = buildAiOrderConfirmationPayload({
        guildId: interaction.guildId,
        ticket,
        product,
        quantity,
      });
      await interaction.update({
        components: confirmation.components,
        allowedMentions: { parse: [] },
      });
      return true;
    }

    if (action === 'order_confirm') {
      const ticket = await validateOwnedTicket(interaction, parts[1]);
      if (ticket.ticket_type !== 'ORDER') throw new Error('Đây không phải ticket mua hàng.');
      const product = resolveOrderProduct(interaction.guildId, parts[2]);
      const quantity = Math.min(10, Math.max(1, Number.parseInt(parts[3], 10) || 1));
      const quote = evaluateCatalogOrderQuote(product, quantity, parts[4], parts[5]);
      if (!quote.isCurrent) {
        const refreshed = buildAiOrderConfirmationPayload({
          guildId: interaction.guildId,
          ticket,
          product,
          quantity: quote.quantity,
          notice: 'Catalog vừa được cập nhật. Mình đã làm mới thông tin bên dưới; vui lòng kiểm tra lại trước khi xác nhận.',
        });
        await interaction.update({
          components: refreshed.components,
          allowedMentions: { parse: [] },
        });
        await interaction.followUp({
          content: `${E('status_warn')} Giá hoặc thông tin gói đã thay đổi nên đơn cũ chưa được tạo. Hãy xem báo giá mới rồi bấm xác nhận lại.`,
          flags: MessageFlags.Ephemeral,
          allowedMentions: { parse: [] },
        }).catch(() => null);
        return true;
      }
      if (isClaudeProProduct(product)) {
        acceptClaudeProTerms({ guildId: interaction.guildId, customerId: interaction.user.id, productKey: product.product_key });
      }
      const lockKey = `${interaction.guildId}:${ticket.id}`;
      if (orderConfirmationLocks.has(lockKey)) throw new Error('Đơn đang được tạo, vui lòng không bấm lại.');
      orderConfirmationLocks.add(lockKey);
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      try {
        const { order, qrProvider } = await createVerifiedOrderFromInteraction(interaction, ticket, product, quantity);
        const qrLine = qrProvider
          ? `Mã QR thanh toán ${qrProvider === 'PAYOS' ? 'PayOS' : 'VietQR'} đã được gửi ngay trong ticket.`
          : 'QR đang chờ staff cấp lại; đơn của bạn vẫn được giữ nguyên.';
        await interaction.editReply(`${E('status_check')} Đã tạo đơn \`${order.order_code}\` theo đúng giá catalog **${money(order.total_amount)}**. ${qrLine}`);
        await interaction.message.edit({
          components: messagePayload([
            `## ${E('status_check')} ĐƠN ĐÃ ĐƯỢC XÁC NHẬN`,
            `${E('order_id')} Mã đơn — \`${order.order_code}\``,
            `${E('order_product')} ${product.name} · số lượng ${quantity}`,
            `${E('payment_money')} Tổng thanh toán — **${money(order.total_amount)}**`,
            qrProvider
              ? `${E('status_check')} QR thanh toán đã được gửi bên dưới.`
              : `${E('status_warn')} QR chưa tạo được; staff đã nhận cảnh báo để xử lý.`,
          ], accentFor(qrProvider ? 'success' : 'warning')).components,
          allowedMentions: { parse: [] },
        }).catch(() => null);
      } finally {
        orderConfirmationLocks.delete(lockKey);
      }
      return true;
    }
  } catch (error) {
    console.error('[AI SUPPORT INTERACTION]', error);
    await replyEphemeral(interaction, `${E('status_warn')} ${error.message}`).catch(() => null);
    return true;
  }
  return false;
}
