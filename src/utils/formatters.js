import { isSpotifyFamilyPlan } from '../config/spotifyIndividual.js';
import { addCalendarMonths } from '../services/spotifyFamilyUtils.js';
import { createEmojiResolver } from './emojiHelper.js';
import { API_CREDIT_DURATION, isApiCreditProduct } from '../config/apiCreditCatalog.js';
import { addVietnamMonths } from './time.js';

export function getOrderStatusLabel(status, guildId = null) {
  const E = createEmojiResolver(guildId);
  const map = {
    PENDING_PAYMENT: `${E('order_pending')} CHỜ THANH TOÁN`,
    PROCESSING: `${E('order_processing')} ĐANG XỬ LÝ`,
    COMPLETED: `${E('order_complete')} ĐÃ HOÀN THÀNH`,
    DELIVERED: `${E('order_product')} ĐÃ GIAO HÀNG`,
    CANCELLED: `${E('order_cancel')} ĐÃ HỦY`,
    REFUND_PENDING: `${E('status_warn')} CHỜ HOÀN TIỀN`,
    REFUNDED: `${E('status_check')} ĐÃ HOÀN TIỀN`,
    WARRANTY_OPEN: `${E('panel_warranty')} ĐANG BẢO HÀNH`,
  };
  return map[status] ?? String(status ?? 'Không xác định');
}

export function getPaymentStatusLabel(status) {
  const map = {
    UNPAID: 'Chưa thanh toán',
    PAID: 'Đã thanh toán',
    FREE: 'Không thu tiền',
    CANCELLED: 'Đã hủy',
  };
  return map[status] ?? String(status ?? 'Không xác định');
}

export function formatOrderProduct(quantity, productName) {
  const qty = Number(quantity ?? 1);
  const safeQty = Number.isFinite(qty) && qty > 0 ? qty : 1;
  const safeName = String(productName ?? '').trim();
  return `x${safeQty} ${safeName}`.replace(/\s+/g, ' ').trim();
}

export function normalizeOrderDurationStorage({ durationMonths, durationDays } = {}, fallbackMonths = 1) {
  const parsedDays = Number.parseInt(String(durationDays ?? ''), 10);
  if (Number.isFinite(parsedDays) && parsedDays > 0) {
    return { durationMonths: 0, durationDays: parsedDays };
  }

  const parsedMonths = Number.parseInt(String(durationMonths ?? fallbackMonths), 10);
  if (parsedMonths === 0) {
    return { durationMonths: 0, durationDays: null };
  }
  return {
    durationMonths: Math.max(1, parsedMonths || Number(fallbackMonths) || 1),
    durationDays: null,
  };
}

export function resolveOrderDuration(order = {}, fallbackMonths = 1) {
  const rawDays = Number.parseInt(String(order.duration_days ?? ''), 10);
  if (Number.isFinite(rawDays) && rawDays > 0) {
    return { unit: 'day', value: rawDays };
  }

  const rawMonths = Number.parseInt(String(order.duration_months ?? fallbackMonths), 10);
  if (rawMonths === 0) {
    return { unit: 'permanent', value: 0 };
  }
  return {
    unit: 'month',
    value: Number.isFinite(rawMonths) && rawMonths > 0 ? rawMonths : Math.max(1, Number(fallbackMonths) || 1),
  };
}

export function formatOrderDuration(order = {}, fallbackMonths = 1) {
  if (isApiCreditProduct(order)) return API_CREDIT_DURATION;
  const duration = resolveOrderDuration(order, fallbackMonths);
  if (duration.unit === 'permanent') return 'Vĩnh viễn';
  return duration.unit === 'day'
    ? `${duration.value} ngày`
    : `${duration.value} tháng`;
}

export function addOrderDuration(baseDate, order = {}, fallbackMonths = 1) {
  const next = new Date(baseDate);
  if (Number.isNaN(next.getTime())) return null;

  const duration = resolveOrderDuration(order, fallbackMonths);
  if (duration.unit === 'permanent') return null;
  if (duration.unit === 'day') {
    next.setUTCDate(next.getUTCDate() + duration.value);
  } else {
    if (isSpotifyFamilyPlan(order)) return new Date(addCalendarMonths(next, duration.value));
    return addVietnamMonths(next, duration.value);
  }
  return next;
}

export function formatCurrency(value) {
  const amount = Number(value ?? 0);
  return `${new Intl.NumberFormat('vi-VN').format(amount)} VND`;
}

export function resolveTicketLabel(order) {
  if (!order?.ticket_channel_id) return 'Không có quyền truy cập';
  return `<#${order.ticket_channel_id}>`;
}

export function buildOrderLogContent(order, guildId = null) {
  const orderCode = `> \`${order.order_code}\``;
  const customer = `<@${order.customer_id}>`;
  const product = `**${formatOrderProduct(order.quantity, order.product_name)}**`;
  // Không bọc trong backtick vì getOrderStatusLabel trả về custom emoji
  const resolvedGuildId = guildId || order.guild_id || null;
  const status = getOrderLogStatusLabel(order, resolvedGuildId);
  const ticket = resolveTicketLabel(order);
  const duration = formatOrderDuration(order);
  return `${orderCode} ${customer} ${product} · **${duration}** ${status} | ${ticket}`;
}

export function getOrderLogStatusLabel(order, guildId = order.guild_id) {
  if (order.status === 'CANCELLED' && order.payment_status === 'PAID') {
    return `${createEmojiResolver(guildId)('status_warn')} ĐÃ NHẬN TIỀN · CẦN ĐỐI SOÁT`;
  }
  return getOrderStatusLabel(order.status, guildId);
}

export function toStars(stars, guildId = null) {
  const E = createEmojiResolver(guildId);
  const star = E('icon_star');
  const n = Math.max(1, Math.min(5, Number(stars) || 1));
  return star ? star.repeat(n) : String(n);
}

export function numericEmoji(stars, guildId = null) {
  const E = createEmojiResolver(guildId);
  const n = Math.max(1, Math.min(5, Number(stars) || 1));
  const star = E('icon_star');
  return star ? `${star} ${n}` : String(n);
}

export function sanitizeChannelName(input) {
  return String(input ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 70);
}

/** An order name as people read it: without Discord's emoji codes ("<:cenar_ai:123>") and markdown escapes ("\[AutoBuy\]"). */
export const plainOrderName = (name) => String(name ?? '').replace(/\\([\\`*_{}[\]()#+\-.!|>~])/g, '$1').replace(/<a?:\w+:\d+>/g, ' ').replace(/\s+/g, ' ').trim();

export function normalizeQueueGroup(productName) {
  return String(productName ?? '')
    .replace(/<a?:[a-zA-Z0-9_]+:\d+>/g, ' ')
    .replace(/:[a-zA-Z0-9_]+:/g, ' ')
    .replace(/\b\d{15,22}\b/g, ' ')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseMoneyInput(rawAmount) {
  if (rawAmount === null || rawAmount === undefined) return null;
  const cleaned = String(rawAmount).trim().toLowerCase();
  if (!cleaned) return null;

  let multiplier = 1;
  let normalized = cleaned;

  if (normalized.endsWith('k')) {
    multiplier = 1000;
    normalized = normalized.slice(0, -1);
  }

  const digits = normalized.replace(/[^\d]/g, '');
  if (!digits) return null;

  const value = Number.parseInt(digits, 10) * multiplier;
  return Number.isFinite(value) ? value : null;
}

export function buildTicketChannelName(ticketCode, prefix = 'ticket') {
  const shortId = String(ticketCode ?? '')
    .replace(/^TKT_/, '')
    .toLowerCase();
  return sanitizeChannelName(`${prefix}-${shortId}`);
}

// A shop category ("GAME", "AI", "STREAMING") covers many services, so staff could not tell a Nitro
// ticket from its channel name. First match wins: Decor names also mention Nitro, API names mention Claude.
const TICKET_PREFIX_BY_PRODUCT = [
  [/\bdecor\b/, 'decor'],
  [/server boost/, 'boost-server'],
  [/nitro/, 'nitro'],
  [/\bapi\b/, 'api'],
  [/chat ?gpt/, 'chatgpt'],
  [/claude/, 'claude'],
  [/gemini/, 'gemini'],
  [/adobe/, 'adobe'],
  [/capcut/, 'capcut'],
  [/canva/, 'canva'],
  [/office 365/, 'office'],
  [/netflix/, 'netflix'],
  [/spotify/, 'spotify'],
  [/youtube/, 'youtube'],
  [/duolingo/, 'duolingo'],
  [/locket/, 'locket'],
  [/gear ?up/, 'gearup'],
  [/exitlag/, 'exitlag'],
];

/** Channel prefix for an order ticket, from the product the customer bought. */
export function ticketPrefixForProduct(productName) {
  const name = plainOrderName(productName).toLowerCase();
  return TICKET_PREFIX_BY_PRODUCT.find(([pattern]) => pattern.test(name))?.[1] ?? 'ticket';
}

/** Staff renamed the channel after Nitro. The bot's own "nitro-…" names do not say which Nitro plan was bought. */
export function isStaffNamedNitroTicket(channelName, ticketCode) {
  return /nitro|nichu|boost|trial/i.test(channelName)
    && !['nitro', 'boost-server'].some((prefix) => channelName === buildTicketChannelName(ticketCode, prefix));
}

export function buildWarrantyChannelName(orderCode) {
  const shortId = String(orderCode ?? '')
    .replace(/^(CN|CR)_/, '')
    .toLowerCase();
  return `bao-hanh-${shortId}`;
}
