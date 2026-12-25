import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, ContainerBuilder,
  MessageFlags, PermissionFlagsBits, SeparatorBuilder, SeparatorSpacingSize, TextDisplayBuilder,
  StringSelectMenuBuilder, AttachmentBuilder, MediaGalleryBuilder, MediaGalleryItemBuilder,
  escapeMarkdown,
} from 'discord.js';
import QRCode from 'qrcode';
import { config } from '../config.js';
import { db } from '../database/db.js';
import { createEmojiResolver, withButtonEmoji } from '../utils/emojiHelper.js';
import { STORE_ONE_GUILD_ID } from '../utils/locale.js';
import { isSupplierAutobuyProductKey } from '../utils/supplierAutobuyIdentifiers.js';
import { stripPresentationEmoji, withUniqueCustomEmoji } from '../utils/uniqueCustomEmoji.js';
import { isSupplierCategoryKey, supplierCategoryKey } from '../utils/supplierAutobuyCategory.js';
import { filterSupplierOffers, historyPageSize, isOrderFilter, orderFilters } from '../utils/supplierAutobuyFinder.js';
import { supplierDeliveryGuideSections } from './supplierAutobuyDeliveryGuide.js';

const CATEGORY_ID = '1514606994256957600';
const CHANNEL_NAME = '🛒・autobuy';
const PROVIDERS = ['cdkvietnam', 'dopermind'];
const sourceLabel = provider => provider === 'dopermind' ? 'Dopermind' : 'CDK Việt Nam';
const channelName = provider => provider === 'dopermind' ? '🛒・autobuy-dopermind' : CHANNEL_NAME;
const channelTopic = (botId, provider = 'cdkvietnam') => provider === 'dopermind'
  ? `Cenar AutoBuy Dopermind · Cenar Store quản lý · Bot ${botId}`
  : `Cenar AutoBuy · Cenar Store quản lý · Bot ${botId}`;
const PREFIX = `supplier-autobuy:${STORE_ONE_GUILD_ID}:`;
const CONTROL_IDS = ['supplier-autobuy:catalog', 'supplier-autobuy:status'];
const NO_MENTIONS = { parse: [], users: [], roles: [], repliedUser: false };
const starts = new WeakMap();
const panelHealth = new Map(PROVIDERS.map(provider => [provider,
  Object.freeze({ status: 'NOT_STARTED', channelId: null, messageId: null, ...(provider === 'dopermind' ? { provider } : {}) })]));
const snowflake = value => typeof value === 'string' && /^\d{17,20}$/.test(value);
const decorate = (payload, seed) => withUniqueCustomEmoji(payload, { guildId: STORE_ONE_GUILD_ID, seed });

function recordPanelHealth(status, channelId = null, messageId = null, provider = 'cdkvietnam') {
  const summary = Object.freeze({ status, channelId: snowflake(channelId) ? channelId : null,
    messageId: snowflake(messageId) ? messageId : null, ...(provider === 'dopermind' ? { provider } : {}) });
  panelHealth.set(provider, summary);
  return summary;
}

export function getSupplierAutobuyPanelHealth(provider = 'cdkvietnam') {
  return panelHealth.get(provider) || Object.freeze({ status: 'DISABLED_PROVIDER', channelId: null, messageId: null });
}
export function getSupplierAutobuyPanelsHealth() {
  return Object.fromEntries(PROVIDERS.map(provider => [provider, getSupplierAutobuyPanelHealth(provider)]));
}

function checkedLine(snapshot) {
  const value = snapshot?.checkedAt;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(value)) return 'Đang chờ lần kiểm tra đầu tiên.';
  const date = Date.parse(value);
  if (!Number.isFinite(date)) return 'Đang chờ lần kiểm tra đầu tiên.';
  return `Lần kiểm tra gần nhất: <t:${Math.floor(date / 1000)}:f>.`;
}

function stateLine(snapshot) {
  if (snapshot?.purchasesEnabled === true) return 'Nhận thanh toán trước. Đơn có thể chờ shop bổ sung nguồn; hệ thống tự mua và giao riêng khi nguồn sẵn sàng.';
  if (snapshot?.status === 'CONNECTED' && ['dopermind', 'cdkvietnam'].includes(snapshot?.provider)) return 'Nguồn hàng mới đã kết nối thành công. Shop đang hoàn thiện giá bán và điều kiện từng sản phẩm.';
  if (snapshot?.status === 'HTTP_OK_SCHEMA_UNVERIFIED') return 'Đã nhận phản hồi kết nối. Shop đang kiểm tra danh mục và điều kiện bán.';
  if (snapshot?.status === 'CHECKING') return 'Shop đang kiểm tra kết nối nguồn hàng.';
  return 'Shop đang hoàn thiện kết nối nguồn hàng và bảng giá.';
}

const palette = provider => provider === 'dopermind' ? 0x23bda5 : 0x8675f5;
function section(container, content) {
  container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(content));
}
function containerWithTitle(title, text, accent = 0x41B899) {
  const container = new ContainerBuilder().setAccentColor(accent);
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(title));
  container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(text));
  return container;
}

export function buildSupplierAutobuyPanel({ client, snapshot, supportChannelId, provider = snapshot?.provider || 'cdkvietnam' } = {}) {
  const E = createEmojiResolver(STORE_ONE_GUILD_ID);
  const opened = snapshot?.purchasesEnabled === true;
  const container = containerWithTitle(`## ${E('panel_order')} CENAR AUTOBUY · ${sourceLabel(provider)}`.trim(), [
    `### ${E(snapshot?.status === 'CONNECTED' || opened ? 'status_check' : 'status_loading')} ${opened ? 'Chọn gói · Thanh toán · Nhận hàng riêng' : snapshot?.status === 'CONNECTED' ? 'Đã kết nối nguồn hàng mới' : 'Đang chuẩn bị mở bán'}`,
    opened ? `${E('icon_doc')} **01 · Chọn sản phẩm**\nLọc theo nhu cầu rồi chọn một gói để xem giá, thời hạn và bảo hành.` : stateLine(snapshot),
    '',
    opened ? `${E('icon_wallet')} **02 · Chọn cách thanh toán**\nDùng ví Cenar hoặc quét QR PayOS. QR có hiệu lực 24 giờ.` : 'Danh mục, giá bán và bảo hành sẽ được công bố sau khi kiểm tra đầy đủ.',
    opened ? `\n${E('icon_gift')} **03 · Nhận hàng riêng**\nMở **Đơn của tôi** để theo dõi và nhận hàng ngay trong Discord.` : '**Kênh hiện chưa nhận thanh toán hoặc tạo đơn autobuy.**',
  ].join('\n'), palette(provider));
  if (opened) section(container, `${E('status_warn')} ${stateLine(snapshot)}\n-# Gói giao thủ công cần shop phối hợp với bạn trong ticket.`);
  container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# ${E('status_info')} ${checkedLine(snapshot)}\n-# ${E('panel_warranty')} Các đơn đang có vẫn được shop hỗ trợ theo chính sách đã mua.`));
  const row = new ActionRowBuilder().addComponents(
    withButtonEmoji(new ButtonBuilder().setCustomId(CONTROL_IDS[0]).setLabel('Danh mục & giá').setStyle(ButtonStyle.Primary), E('icon_doc')),
    withButtonEmoji(new ButtonBuilder().setCustomId(CONTROL_IDS[1]).setLabel('Tình trạng mở bán').setStyle(ButtonStyle.Secondary), E('status_loading')),
  );
  if (snowflake(supportChannelId)) row.addComponents(withButtonEmoji(new ButtonBuilder().setLabel('Tạo ticket hỗ trợ')
    .setStyle(ButtonStyle.Link).setURL(`https://discord.com/channels/${STORE_ONE_GUILD_ID}/${supportChannelId}`), E('cenar_support')));
  return decorate({ components: [container, row], flags: MessageFlags.IsComponentsV2 | MessageFlags.SuppressNotifications, allowedMentions: { ...NO_MENTIONS } }, 'autobuy:public');
}

export function buildSupplierAutobuyReply({ client, snapshot, action, customerId, manager = false, provider = snapshot?.provider || 'cdkvietnam' } = {}) {
  const E = createEmojiResolver(STORE_ONE_GUILD_ID);
  const catalog = action === 'catalog';
  const title = catalog ? `## ${E('icon_doc')} Danh mục đang được chuẩn bị` : `## ${E(snapshot?.purchasesEnabled === true ? 'status_check' : 'status_loading')} Tình trạng autobuy`;
  const count = snapshot?.status === 'CONNECTED' && Number.isSafeInteger(snapshot?.productCount) && snapshot.productCount >= 0
    ? `Shop đã kiểm tra kết nối danh mục **${snapshot.productCount} sản phẩm**. Giá bán và điều kiện từng gói đang được hoàn thiện.\n\n` : '';
  const text = `${sourceLabel(provider)}\n\n` + (catalog
    ? `${count}Shop chưa công bố sản phẩm hoặc giá bán autobuy. Giá, thời hạn và bảo hành sẽ hiển thị rõ trước khi khách xác nhận mua.\n\n**Hiện chưa nhận tiền hoặc tạo đơn ở kênh này.**`
    : `${stateLine(snapshot)}\n\n${checkedLine(snapshot)}\nĐây là kết quả kiểm tra đã lưu; thao tác này không tạo giao dịch.\n\n**${snapshot?.purchasesEnabled === true ? 'Autobuy đã sẵn sàng. Xem giá và điều kiện trước khi mua.' : 'Autobuy chưa mở bán.'}**`);
  const components = [containerWithTitle(title, text)];
  if (ownerId(customerId)) components.push(row(button(`supplier-autobuy:orders:${customerId}`, 'Đơn của tôi', 'icon_doc'),
    ...(manager ? [operationsButton(customerId)] : [])));
  return decorate({ components, flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral, allowedMentions: { ...NO_MENTIONS } }, `autobuy:reply:${action}`);
}

const PAGE_SIZE = 8;
const ownerId = value => typeof value === 'string' && /^\d{17,20}$/.test(value);
const identifier = value => typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,100}$/.test(value);
function clipText(value, limit) {
  let end = Math.min(value.length, limit);
  if (end > 0 && end < value.length && /[\uD800-\uDBFF]/.test(value[end - 1]) && /[\uDC00-\uDFFF]/.test(value[end])) end--;
  return value.slice(0, end);
}
const clean = (value, limit = 200) => clipText(String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim(), limit);
// Supplier artwork never enters a name as Discord markup. The view supplies
// verified custom artwork separately, and names remain inert readable text.
const displayText = (value, limit = 200) => clean(stripPresentationEmoji(value)
  .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
  .replace(/@/g, '＠').replace(/</g, '‹').replace(/>/g, '›')
  .replace(/(https?):\/\//gi, '$1:\u200b//'), limit);
const markdown = (value, limit = 200) => escapeMarkdown(displayText(value, limit), {
  maskedLink: true, heading: true, bulletedList: true, numberedList: true,
});
const productLabel = (value, limit) => displayText(value, limit) || 'Sản phẩm AutoBuy';
const money = amount => Number.isSafeInteger(amount) && amount >= 0 ? `${new Intl.NumberFormat('vi-VN').format(amount)}đ` : 'Đang cập nhật';
const PREPAY_DISCLOSURE_LABEL = '**Thanh toán trước:**';
const prepaymentDisclosure = E => `${E('status_info')} ${PREPAY_DISCLOSURE_LABEL} Đơn có thể chờ shop bổ sung nguồn sau khi trả tiền. Hệ thống tự mua và giao khi nguồn sẵn sàng; chỉ tiếp tục nếu bạn đồng ý chờ.`;

/** Old private payment buttons must first display the changed delivery terms. */
export function hasSupplierPrepayDisclosure(message) {
  try {
    const pending = Array.isArray(message?.components) ? [...message.components] : [];
    for (let inspected = 0; pending.length && inspected < 100; inspected++) {
      const item = pending.pop();
      const value = typeof item?.toJSON === 'function' ? item.toJSON() : item;
      if (value?.type === 10 && typeof value.content === 'string' && value.content.includes(PREPAY_DISCLOSURE_LABEL)) return true;
      if (Array.isArray(value?.components)) pending.push(...value.components);
    }
  } catch { /* Unreadable cards are refreshed before any financial action. */ }
  return false;
}
const priceOf = offer => offer?.unitPriceVnd ?? offer?.priceVnd;
function productIcon(name) {
  const value = clean(name, 500).toLowerCase();
  for (const [pattern, slot] of [[/capcut/, 'brand_capcut'], [/adobe/, 'brand_adobe'], [/chatgpt|gpt/, 'brand_chatgpt'], [/spotify/, 'brand_spotify'], [/gemini/, 'brand_gemini'], [/office/, 'brand_office']]) if (pattern.test(value)) return slot;
  if (/vpn|proxy/.test(value)) return 'icon_key';
  if (/udemy|coursera|duolingo|autodesk/.test(value)) return 'icon_book';
  if (/zoom/.test(value)) return 'icon_group';
  if (/grok|perplexity|elevenlabs|wispr/.test(value)) return 'icon_brain';
  return 'icon_doc';
}
function categoryIcon(name) {
  const value = clean(name, 100).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  if (/vpn|bao mat|security/.test(value)) return 'icon_key';
  if (/ai|tri tue/.test(value)) return 'icon_brain';
  if (/sang tao|creative|design/.test(value)) return 'icon_art';
  if (/hoc|education|learning/.test(value)) return 'icon_book';
  if (/office|van phong|productivity/.test(value)) return 'brand_office';
  if (/giai tri|entertainment|stream/.test(value)) return 'icon_gift';
  return 'icon_settings';
}
function selectEmoji(E, slot) { const emoji = E.component?.(slot); return emoji ? { emoji } : {}; }
const validOffer = offer => isSupplierAutobuyProductKey(offer?.productKey) && clean(offer?.name).length > 0
  && Number.isSafeInteger(priceOf(offer)) && priceOf(offer) > 0 && offer.available === true;
const privatePayload = components => decorate({ components, flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral, allowedMentions: { ...NO_MENTIONS } }, 'autobuy:private');
const button = (id, label, slot = 'icon_doc', style = ButtonStyle.Secondary) => {
  const E = createEmojiResolver(STORE_ONE_GUILD_ID);
  return withButtonEmoji(new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style), E(slot));
};
const row = (...buttons) => new ActionRowBuilder().addComponents(buttons);
const nav = (customerId, retry) => row(
  ...(retry === 'lookup' || retry === 'find'
    ? [button(`supplier-autobuy:${retry}:${customerId}`, retry === 'lookup' ? 'Tra lại' : 'Tìm lại', 'icon_search', ButtonStyle.Primary)]
    : []),
  button(`supplier-autobuy:page:${customerId}:0:0`, 'Danh mục', 'icon_store'),
  button(`supplier-autobuy:orders:${customerId}`, 'Đơn của tôi', 'icon_doc'));
function requireOwner(customerId) { if (!ownerId(customerId)) throw new Error('INVALID_CUSTOMER'); }

const operationsButton = customerId => button(`supplier-autobuy:ops:${customerId}:1:0`, 'Quản lý AutoBuy', 'icon_chart');

function catalogSummary(catalog) {
  if (!catalog?.enabled) return 'Tạm dừng mở bán';
  if (catalog.status === 'UNAVAILABLE') return 'Không kết nối được nguồn';
  if (catalog.status !== 'READY') return 'Chờ kiểm tra danh mục';
  const checked = Date.parse(catalog.checkedAt);
  const expiry = Date.parse(catalog.nextReferenceExpiry);
  const lines = [
    `**${catalog.availableCount}** đang bán · ${catalog.outOfStockCount} hết hàng · ${catalog.blockedCount} tạm ẩn`,
    Number.isFinite(checked) && `Cập nhật kho <t:${Math.floor(checked / 1000)}:R>`,
    catalog.pricingStatus === 'NO_OFFERS' && 'Cần kiểm tra lại giá và tồn kho.',
    Number.isFinite(expiry) && `Rà giá trước <t:${Math.floor(expiry / 1000)}:d>`,
  ];
  return lines.filter(Boolean).join('\n');
}
const queueLabels = new Map([
  ['WAITING_SUPPLIER_FUNDS', 'Chờ nạp nguồn'], ['WAITING_STOCK', 'Chờ hàng'],
  ['REVIEW', 'Cần kiểm tra'], ['BLOCKED', 'Cần kiểm tra'], ['UNKNOWN', 'Cần đối soát'],
  ['RECONCILING', 'Đang đối soát'], ['DELIVERY_PENDING', 'Chờ nhận riêng'], ['DELIVERING', 'Đang giao'],
  ['TELEGRAM_MANUAL', 'Telegram, chờ bạn giao'],
]);

export function buildSupplierOperationsView({ report, customerId }) {
  requireOwner(customerId);
  const E = createEmojiResolver(STORE_ONE_GUILD_ID);
  const { sources, queue, days, page, pages, count } = report;
  if (report.exceptions) {
    const card = containerWithTitle(`## ${E('icon_doc')} Đối soát AutoBuy · ${count} đơn`, [
      `Trang ${page + 1}/${pages} · Chỉ xem, không tự mua lại hoặc giao lại.`,
      ...queue.map(item => `**${item.code}** · ${item.orderState} · ${item.payment} · ${item.delivery || 'Thiếu dữ liệu nguồn'}${item.missingReceipt ? ' · Thiếu chứng từ' : ''}`),
      count ? 'Kiểm tra giao dịch gốc, mã mua ở nguồn và biên nhận trước khi xử lý.' : 'Không thấy đơn lệch trạng thái.',
    ].join('\n'), count ? 0xe8b977 : 0x41b899);
    const controls = [button(`supplier-autobuy:ops:${customerId}:1:0`, 'Tổng quan', 'icon_chart')];
    const move = (p, label, icon) => button(`supplier-autobuy:ops:${customerId}:review:${p}`, label, icon);
    if (page > 0) controls.push(move(page - 1, 'Trang trước', 'icon_prev'));
    if (page + 1 < pages) controls.push(move(page + 1, 'Trang sau', 'icon_next'));
    return privatePayload([card, row(...controls)]);
  }
  const total = key => sources.reduce((n, s) => n + s[key], 0);
  const warning = !report.workerRunning || report.monitor !== 'READY' || total('overdue') ||
    sources.some(s => s.catalog?.pricingStatus !== 'READY' || !s.catalog?.enabled);
  const period = days === 1 ? 'Hôm nay' : '7 ngày qua';
  const card = containerWithTitle(`## ${E('icon_chart')} AutoBuy · ${period}`, [
    `${E('icon_wallet')} **${money(total('value'))}** · ${total('orders')} đơn đã trả tiền · ${total('completed')} hoàn thành`,
    '-# Tính theo ngày thanh toán giờ Việt Nam, chỉ gồm đơn đang xử lý và hoàn thành.',
    `${E('status_info')} Xử lý tự động **${report.workerRunning ? 'đang chạy' : 'đang dừng'}** · <t:${Math.floor(report.now / 1000)}:T>`,
    report.monitor === 'NO_PRIVATE_ADMIN_CHANNEL' ? 'Chưa có kênh riêng đủ điều kiện nhận cảnh báo.'
      : report.monitor === 'CHECK_PREVIOUS_SEND' ? 'Cần đối chiếu cảnh báo đã gửi trước đó.'
      : report.monitor !== 'READY' ? 'Cần kiểm tra bộ cảnh báo.' : '',
  ].filter(Boolean).join('\n'), warning ? 0xe8b977 : 0x41b899);
  for (const s of sources) {
    section(card, [
      `### ${E(s.provider === 'dopermind' ? 'icon_store' : 'icon_key')} ${sourceLabel(s.provider)}`,
      `**${money(s.value)}** · ${s.orders} đơn đã trả tiền · ${s.completed} hoàn thành`,
      catalogSummary(s.catalog),
      `${E('icon_clock')} **${s.waiting}** đang chờ · ${s.funding} chờ nạp · ${s.review} cần kiểm tra`,
    ].join('\n'));
  }
  section(card, [
    `### ${E('panel_order')} Đơn đang chờ · Mọi thời điểm`,
    count ? `**${count}** đơn đã trả tiền · **${total('overdue')}** chờ từ 15 phút · Trang ${page + 1}/${pages}`
      : 'Không có đơn đã thanh toán đang chờ xử lý.',
    ...queue.map(item => {
      const code = /^CN_\d{6,12}$/.test(item.code) ? item.code : 'Kiểm tra mã đơn';
      const time = Date.parse(item.paidAt);
      const since = Number.isFinite(time) ? `<t:${Math.floor(time / 1000)}:R>` : 'Chưa rõ thời gian';
      return `**${code}** · ${sourceLabel(item.provider)} · ${queueLabels.get(item.status) || 'Đang xử lý'} · ${since}`;
    }),
    count ? '-# Kiểm tra giao dịch gốc trước khi xử lý. Không mua lại đơn đang đối soát.' : '',
  ].filter(Boolean).join('\n'));
  const go = (d, p, label, icon) => button(`supplier-autobuy:ops:${customerId}:${d}:${p}`, label, icon);
  const controls = [go(days === 1 ? 7 : 1, 0, days === 1 ? '7 ngày qua' : 'Hôm nay', 'icon_doc'),
    go(days, page, 'Làm mới', 'icon_refresh')];
  if (page > 0) controls.push(go(days, page - 1, 'Trang trước', 'icon_prev'));
  if (page + 1 < pages) controls.push(go(days, page + 1, 'Trang sau', 'icon_next'));
  controls.push(go('review', 0, 'Đối soát', 'panel_order'));
  return privatePayload([card, row(...controls)]);
}

export function buildSupplierCatalogView({ catalog, customerId, page = 0, category = 0, manager = false, search = null, provider = catalog?.provider || 'cdkvietnam' } = {}) {
  requireOwner(customerId);
  const E = createEmojiResolver(STORE_ONE_GUILD_ID);
  const offers = Array.isArray(catalog?.offers) ? catalog.offers.filter(validOffer) : [];
  const allCategories = [...new Set(offers.map(offer => displayText(offer.category, 60) || 'Khác'))].sort();
  // Numeric arguments remain usable for internal/legacy callers. Handlers map
  // old numeric controls through the original menu, never a refreshed index.
  const categoryToken = isSupplierCategoryKey(category) ? category : Number.isInteger(category) && category > 0 && category <= allCategories.length
    ? supplierCategoryKey(allCategories[category - 1]) : category === null ? null : 0;
  const matches = allCategories.filter(name => supplierCategoryKey(name) === categoryToken);
  const selectedCategory = matches.length === 1 ? matches[0] : null;
  const missingCategory = categoryToken !== 0 && !selectedCategory;
  let categories = allCategories.slice(0, 24);
  if (selectedCategory && !categories.includes(selectedCategory)) categories = [...categories.slice(0, 23), selectedCategory];
  const filtered = search ? filterSupplierOffers(offers, search) : categoryToken === 0 ? offers : selectedCategory
    ? offers.filter(offer => (displayText(offer.category, 60) || 'Khác') === selectedCategory) : [];
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const currentPage = Number.isInteger(page) ? Math.max(0, Math.min(page, pages - 1)) : 0;
  const visible = filtered.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE);
  const text = visible.length ? visible.map((offer, index) => `${E(productIcon(offer.name)) || E('order_product')} **${String(currentPage * PAGE_SIZE + index + 1).padStart(2, '0')} · ${markdown(productLabel(offer.name, 90), 90)}**\n${E('icon_price')} **${money(priceOf(offer))}** · ${markdown(offer.termLabel || 'Xem điều kiện gói', 65)}${offer.deliveryMode === 'manual' ? ' · **Thủ công**' : ''}`).join('\n\n')
    : search ? 'Chưa có gói còn hàng phù hợp. Thử từ khóa ngắn hơn hoặc tăng ngân sách.'
    : missingCategory ? 'Nhóm vừa chọn đã thay đổi hoặc tạm hết hàng. Bấm Tất cả sản phẩm để chọn lại nhóm; bot chưa chuyển bạn sang nhóm khác.'
    : 'Chưa có gói phù hợp còn hàng. Bạn có thể quay lại sau hoặc tạo ticket để shop kiểm tra.';
  const sourceNote = Number.isSafeInteger(catalog?.sourceCount) && catalog.sourceCount > offers.length
    ? `\n-# Nguồn đang kết nối: ${catalog.sourceCount} gói. Những gói chưa đủ giá hoặc điều kiện được giữ lại để shop kiểm tra.` : '';
  const heading = search ? 'Kết quả tìm gói' : 'Chọn gói bạn cần';
  const criteria = search ? [
    search.query && `Từ khóa **${markdown(search.query, 65)}**`,
    search.ceiling && `Tối đa **${money(search.ceiling)}**`, 'Giá thấp trước',
  ].filter(Boolean).join(' · ') + '\n\n' : '';
  const container = containerWithTitle(`## ${E('icon_store')} ${heading} · ${sourceLabel(provider)}`, criteria + text, palette(provider));
  section(container, `${E('icon_doc')} **Trang ${currentPage + 1}/${pages}** · ${filtered.length} gói đã duyệt còn hàng.\n-# Giá và tồn kho được kiểm tra lại trước khi tạo đơn.${sourceNote}`);
  const components = [container];
  if (!search && categories.length > 1) {
    components.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
      .setCustomId(`supplier-autobuy:category:${customerId}`).setPlaceholder('Lọc theo nhu cầu')
      .addOptions([{ label: 'Tất cả sản phẩm', value: '0', default: categoryToken === 0, ...selectEmoji(E, 'icon_store') },
        ...categories.map(name => ({ label: clean(name, 100), value: supplierCategoryKey(name), default: name === selectedCategory, ...selectEmoji(E, categoryIcon(name)) }))])));
  }
  if (visible.length) {
    components.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
      .setCustomId(`supplier-autobuy:select:${customerId}`).setPlaceholder('Chọn sản phẩm để xem điều kiện')
      .addOptions(visible.map(offer => ({ label: productLabel(offer.name, 100), value: offer.productKey,
        description: clipText(`${money(priceOf(offer))} · ${displayText(offer.warrantyLabel || 'Xem bảo hành', 55)}`, 100), ...selectEmoji(E, productIcon(offer.name)) })))));
  }
  const controls = [];
  const go = p => search ? `supplier-autobuy:result:${customerId}:${search.id}:${p}`
    : `supplier-autobuy:page:${customerId}:${categoryToken}:${p}`;
  if (currentPage > 0) controls.push(button(go(currentPage - 1), 'Trang trước', 'icon_prev'));
  if (currentPage + 1 < pages) controls.push(button(go(currentPage + 1), 'Trang sau', 'icon_next'));
  if (missingCategory) controls.push(button(`supplier-autobuy:page:${customerId}:0:0`, 'Tất cả sản phẩm', 'icon_store'));
  controls.push(button(`supplier-autobuy:find:${customerId}`, search ? 'Tìm lại' : 'Tìm gói', 'icon_search', ButtonStyle.Primary));
  if (search) controls.push(button(`supplier-autobuy:page:${customerId}:0:0`, 'Danh mục', 'icon_store'));
  controls.push(button(`supplier-autobuy:orders:${customerId}`, 'Đơn của tôi', 'icon_doc'));
  if (manager && !search) controls.push(operationsButton(customerId));
  components.push(row(...controls));
  return privatePayload(components);
}

export function buildSupplierQuoteView({ quote, customerId, manager = false } = {}) {
  requireOwner(customerId);
  if (!identifier(quote?.quoteId) || !isSupplierAutobuyProductKey(quote?.productKey)) throw new Error('INVALID_QUOTE');
  const E = createEmojiResolver(STORE_ONE_GUILD_ID);
  const expiry = Date.parse(quote.expiresAt);
  const text = [
    `${E(productIcon(quote.productName))} **Sản phẩm:** ${markdown(productLabel(quote.productName, 150), 150)}`,
    `### ${E('icon_price')} **${money(quote.totalPriceVnd)}** · ${Number.isSafeInteger(quote.quantity) ? quote.quantity : 1} sản phẩm`,
    `${E('icon_duration')} Thời hạn: **${markdown(quote.termLabel || 'Theo mô tả gói', 100)}**`,
    `${E('panel_warranty')} Bảo hành: ${markdown(quote.warrantyLabel || 'Chưa có thông tin', 160)}`,
    `${E('ticket_user')} Hình thức: ${markdown(quote.accountForm || 'Xem mô tả gói', 130)}`,
    quote.deliveryMode === 'manual' ? `${E('cenar_support')} **Giao thủ công** · Shop sẽ hỗ trợ bạn trong ticket.` : '',
    quote.comparisonDisclosure ? `-# ${E('icon_doc')} ${markdown(quote.comparisonDisclosure, 240)}` : '',
    Number.isFinite(expiry) ? `-# Báo giá hết hạn <t:${Math.floor(expiry / 1000)}:R>. Nếu giá hoặc tồn kho thay đổi, shop sẽ yêu cầu bạn xem lại.` : '',
  ].filter(Boolean).join('\n');
  const controls = [button(`supplier-autobuy:confirm:${customerId}:${quote.quoteId}`, 'Xác nhận tạo đơn', 'icon_cart', ButtonStyle.Success)];
  const quantityId = `supplier-autobuy:qty:${customerId}:${encodeURIComponent(quote.productKey)}`;
  if (quantityId.length <= 100) controls.push(button(quantityId, 'Đổi số lượng', 'icon_edit'));
  const priceId = `supplier-autobuy:editprice:${customerId}:${encodeURIComponent(quote.productKey)}`;
  if (manager && priceId.length <= 100) controls.push(button(priceId, 'Admin · Sửa giá', 'panel_edit'));
  const quoteCard = containerWithTitle(`## ${E('status_info')} Kiểm tra gói đã chọn · ${sourceLabel(quote.provider)}`, text, 0xe8b977);
  section(quoteCard, `${prepaymentDisclosure(E)}\n-# ${E('status_check')} Kiểm tra đúng gói và điều kiện trước khi xác nhận tạo đơn.`);
  return privatePayload([quoteCard, row(...controls), nav(customerId)]);
}

const STATUSES = Object.freeze({ PENDING_PAYMENT: 'Chờ thanh toán', UNPAID: 'Chờ thanh toán', PROCESSING: 'Đang xử lý', PAID: 'Đã thanh toán', COMPLETED: 'Đã hoàn thành', DELIVERED: 'Đã giao hàng', READY: 'Có hàng để nhận', UNKNOWN: 'Đang đối soát với nguồn', RECONCILING: 'Đang đối soát với nguồn', REVIEW_REQUIRED: 'Shop đang kiểm tra', REVIEW: 'Shop đang kiểm tra đơn', BLOCKED: 'Shop đang kiểm tra đơn', WAITING_STOCK: 'Đang chờ nguồn bổ sung hàng', WAITING_SUPPLIER_FUNDS: 'Đã thanh toán · Chờ shop bổ sung nguồn', SUBMITTING: 'Đang lấy hàng', PURCHASED: 'Đã có hàng · Đang giao riêng', DELIVERY_PENDING: 'Đang chờ gửi hàng riêng', DELIVERING: 'Đang gửi hàng riêng', PENDING: 'Đang chờ lấy hàng', FAILED: 'Cần shop hỗ trợ', CANCELLED: 'Đã hủy', REFUNDED: 'Đã hoàn tiền' });
function orderCodeOf(order) { return order?.orderCode ?? order?.order_code; }
function orderProductName(order) {
  // Legacy orders carry an already escaped public-card snapshot. Only unwrap
  // that exact marked storage format; reviewed intent productName is raw.
  const raw = order?.productName ?? order?.product_name ?? 'Đơn autobuy';
  const marker = '\\[AutoBuy\\] ';
  if (order?.productName != null || typeof raw !== 'string' || !raw.startsWith(marker)) return raw;
  const encoded = raw.slice(marker.length);
  const decoded = encoded.replace(/\\([\\`*_~|[\]()#])/g, '$1');
  return decoded.replace(/[\\`*_~|[\]()#]/g, '\\$&') === encoded ? decoded : raw;
}
function orderStatusText(order) {
  const terminal = ['COMPLETED', 'CANCELLED', 'REFUNDED'].includes(order?.status);
  const paid = ['PAID', 'FREE'].includes(order?.paymentStatus ?? order?.payment_status);
  return (terminal ? STATUSES[order.status] : paid ? STATUSES[order?.deliveryStatus] : null) || STATUSES[order?.status] || 'Đang cập nhật';
}
function publicOrderText(order, nameLimit = 150, E = null, includeCode = true) {
  const status = orderStatusText(order);
  const name = orderProductName(order);
  const amount = order?.totalPriceVnd ?? order?.totalAmount ?? order?.total_amount;
  const icon = slot => E ? `${E(slot)} ` : '';
  return [`${icon(productIcon(name))}**Sản phẩm:** ${markdown(productLabel(name, nameLimit), nameLimit)}`,
    includeCode ? `${icon('order_id')}Mã đơn: \`${orderCodeOf(order)}\`` : null,
    `${icon('icon_price')}Tổng tiền: **${money(amount)}**`,
    `${icon('status_info')}Trạng thái: **${status}**`].filter(Boolean).join('\n');
}

function ticketNavigation(order) {
  if (!PROVIDERS.includes(order?.provider)) return [];
  const panel = getSupplierAutobuyPanelHealth(order.provider);
  if (panel.status !== 'READY' || !snowflake(panel.channelId) || !snowflake(panel.messageId)) return [];
  const E = createEmojiResolver(STORE_ONE_GUILD_ID);
  return [row(withButtonEmoji(new ButtonBuilder().setLabel(`AutoBuy · ${sourceLabel(order.provider)}`)
    .setStyle(ButtonStyle.Link).setURL(`https://discord.com/channels/${STORE_ONE_GUILD_ID}/${panel.channelId}/${panel.messageId}`), E('icon_store')))];
}

function payosUrl(value) {
  if (typeof value !== 'string' || value.length > 2048) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && ['pay.payos.vn', 'payos.vn'].includes(url.hostname)
      && !url.username && !url.password && !url.port ? url.href : null;
  } catch { return null; }
}
function paymentExpiry(payment) {
  const value = payment?.expiresAt;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T[\d:.]+(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : null;
}
function paymentState(order, payment) {
  const unpaid = !payment?.paid && !['PAID', 'FREE'].includes(order?.paymentStatus ?? order?.payment_status)
    && !['COMPLETED', 'REFUNDED', 'CANCELLED'].includes(order?.status);
  const expiresAt = paymentExpiry(payment);
  return { unpaid, expiresAt, expired: expiresAt !== null && expiresAt <= Date.now() };
}

/** Local clock check for a view that may have waited in the publication queue. */
export function isSupplierPaymentViewExpired({ order, payment = order?.payment ?? null } = {}) {
  const expiresAt = paymentExpiry(payment);
  return expiresAt !== null && expiresAt <= Date.now();
}

export function buildSupplierCancelView({ order, customerId } = {}) {
  requireOwner(customerId);
  const code = orderCodeOf(order);
  if (!/^CN_\d{6,12}$/.test(code || '') || order.status !== 'PENDING_PAYMENT' || order.paymentStatus !== 'UNPAID') throw new Error('INVALID_ORDER');
  const E = createEmojiResolver(STORE_ONE_GUILD_ID);
  const card = containerWithTitle(`## ${E('status_warn')} Hủy đơn ${code}?`, publicOrderText(order, 150, E, false), 0xdb665e);
  section(card, `${E('icon_clock')} Chỉ xác nhận khi bạn **chưa chuyển tiền**. Nếu đã chuyển, hãy kiểm tra đơn để shop đối soát. QR đã hủy sẽ không dùng lại được.`);
  return privatePayload([card, row(button(`supplier-autobuy:order:${customerId}:${code}`, 'Giữ đơn và kiểm tra', 'icon_refresh'),
    button(`supplier-autobuy:void:${customerId}:${code}`, 'Xác nhận hủy', 'order_cancel', ButtonStyle.Danger))]);
}

function assistance(order, code, E, ticketContext) {
  const links = [];
  if (!ticketContext && snowflake(order.ticketChannelId)) {
    links.push(withButtonEmoji(new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(`Hỗ trợ · ${code}`)
      .setURL(`https://discord.com/channels/${STORE_ONE_GUILD_ID}/${order.ticketChannelId}`), E('cenar_support')));
  }
  if (!ticketContext && !links.length && snowflake(order.helpChannelId)) {
    links.push(withButtonEmoji(new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(`Tạo ticket · ${code}`)
      .setURL(`https://discord.com/channels/${STORE_ONE_GUILD_ID}/${order.helpChannelId}`), E('cenar_support')));
  }
  if (order.status === 'COMPLETED' && !order.feedbackSubmitted && (order.paymentStatus ?? order.payment_status) === 'PAID') {
    links.push(withButtonEmoji(new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Đánh giá trên web')
      .setURL(`${config.storeWebsiteUrl.replace(/\/$/, '')}/orders/${code}#danh-gia`), E('icon_star')));
  }
  return links.length ? [row(...links)] : [];
}

export function buildSupplierOrderView({ order, customerId, payment = order?.payment ?? null, qrAttachmentName = null, qrUnavailable = false, ticketContext = false } = {}) {
  requireOwner(customerId);
  const code = orderCodeOf(order) ?? payment?.orderCode;
  if (!/^CN_\d{6,12}$/.test(code || '')) throw new Error('INVALID_ORDER');
  const E = createEmojiResolver(STORE_ONE_GUILD_ID);
  const { unpaid, expiresAt, expired } = paymentState(order, payment);
  const waitingForSource = !unpaid && (order?.paymentStatus ?? order?.payment_status) === 'PAID'
    && order?.status === 'PROCESSING' && order?.deliveryStatus === 'WAITING_SUPPLIER_FUNDS';
  const method = (order?.selectedMethod || payment?.method || (payment?.checkoutUrl ? 'PAYOS' : '')).toUpperCase();
  const hasQr = method === 'PAYOS' && Boolean(payment?.qrCode || payment?.checkoutUrl || qrAttachmentName);
  const terminal = ['REFUNDED','CANCELLED'].includes(order?.status);
  const complete = order?.status === 'COMPLETED';
  const canCollect = !terminal && !unpaid && (order?.hasDelivery ?? (complete || !order?.deliveryStatus));
  const stage = terminal ? STATUSES[order.status] : complete ? 'Đã hoàn thành' : unpaid
    ? expired ? 'QR hết hạn' : '02 · Thanh toán' : canCollect ? '03 · Nhận hàng' : '03 · Theo dõi giao hàng';
  const text = [`-# ${E('icon_store')} AutoBuy · ${sourceLabel(order?.provider)} · ${stage}`, '', publicOrderText({ ...order, orderCode: code }, 150, E, false),
    order?.termLabel ? `${E('icon_duration')} Thời hạn: ${markdown(order.termLabel, 100)}` : null,
    order?.warrantyLabel ? `${E('panel_warranty')} Bảo hành: ${markdown(order.warrantyLabel, 160)}` : null, '',
    terminal ? `${E('order_cancel')} Đơn đã kết thúc. Không chuyển tiền vào mã QR cũ.`
      : waitingForSource ? `${E('icon_clock')} Khoản thanh toán đã được ghi nhận. Hệ thống tự mua và giao khi shop bổ sung nguồn. Bạn không cần thanh toán lại hoặc tạo đơn mới; bấm Kiểm tra đơn để theo dõi.`
        + (Date.parse(order.retryAt) > Date.now() ? `\n-# Hệ thống kiểm tra lại nguồn <t:${Math.floor(Date.parse(order.retryAt)/1000)}:R>.` : '')
      : canCollect ? `${E('status_check')} Bấm **Nhận hàng riêng** để xem lại sản phẩm. Chỉ bạn thấy nội dung này.`
      : !unpaid ? `${E('status_info')} Đã ghi nhận thanh toán. Kiểm tra tiến độ ngay tại đây, không cần đặt lại.`
        + (['WAITING_STOCK','RECONCILING','PENDING'].includes(order.deliveryStatus) && Date.parse(order.retryAt) > Date.now() ? `\n-# Lần kiểm tra tiếp theo dự kiến <t:${Math.floor(Date.parse(order.retryAt)/1000)}:R>.` : '')
      : method === 'PAYOS' && !hasQr && !expired ? `${E('status_warn')} Đang đối soát hóa đơn. Bấm **Kiểm tra đơn** hoặc liên hệ shop, đừng chuyển tiền lần nữa.`
      : expired ? 'Hóa đơn đã hết hạn. Vui lòng kiểm tra đơn hoặc tạo ticket hỗ trợ; không chuyển tiền vào mã QR cũ.'
      : qrAttachmentName ? 'Quét mã QR bên dưới hoặc bấm Mở trang thanh toán. Bot tự xác nhận khi nhận được tiền.'
      : qrUnavailable ? 'Chưa hiển thị được ảnh QR. Bạn có thể dùng trang thanh toán PayOS hoặc bấm Kiểm tra đơn để xem lại hóa đơn hiện có.'
      : 'Thanh toán cho đúng mã đơn. Mọi lần kiểm tra và nhận lại hàng đều sử dụng đơn này.',
    unpaid && expiresAt !== null ? `${E('icon_expire')} **${expired ? 'Đã hết hạn' : 'Hạn thanh toán'}:** <t:${Math.floor(expiresAt / 1000)}:f> · <t:${Math.floor(expiresAt / 1000)}:R>` : null,
    unpaid && !expired ? `\n${prepaymentDisclosure(E)}` : null,
    order?.helpChannelId && !ticketContext ? `-# ${E('cenar_support')} Khi mở ticket, ghi mã **${code}** để shop tra đúng đơn.` : null,
  ].filter(line => line !== null).join('\n');
  const controls = [];
  if (unpaid && !expired && !method) controls.push(
    button(`supplier-autobuy:pay:${customerId}:${code}:payos`, 'Thanh toán QR / PayOS', 'payment_payos', ButtonStyle.Primary),
    button(`supplier-autobuy:pay:${customerId}:${code}:wallet`, 'Dùng ví Cenar', 'icon_wallet'));
  const link = unpaid && !expired ? payosUrl(payment?.checkoutUrl) : null;
  if (link) controls.push(withButtonEmoji(new ButtonBuilder().setLabel('Mở trang thanh toán').setStyle(ButtonStyle.Link).setURL(link), E('payment_payos')));
  controls.push(button(`supplier-autobuy:order:${customerId}:${code}`, hasQr && unpaid && !expired ? 'Kiểm tra đơn · Xem lại QR' : 'Kiểm tra đơn', 'icon_refresh'));
  if (canCollect) controls.push(button(`supplier-autobuy:delivery:${customerId}:${code}`, 'Nhận hàng riêng', 'icon_gift', ButtonStyle.Success));
  if (unpaid && order.status === 'PENDING_PAYMENT' && !expired && (!method || hasQr))
    controls.push(button(`supplier-autobuy:cancel:${customerId}:${code}`, 'Hủy đơn', 'order_cancel'));
  const container = containerWithTitle(`## ${E('panel_order')} Đơn ${code}`, text,
    terminal ? 0x747f8d : unpaid ? 0xe8b977 : canCollect ? 0x41b899 : palette(order?.provider));
  if (unpaid && !expired && qrAttachmentName === `payos-${code}.png`) {
    container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
    container.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder()
      .setURL(`attachment://${qrAttachmentName}`).setDescription(`Mã QR thanh toán PayOS cho đơn ${code}`)));
  }
  return privatePayload([container, row(...controls), ...assistance(order, code, E, ticketContext), ...(ticketContext === true ? ticketNavigation(order) : [nav(customerId)])]);
}

/** Render locally; payment data must already be resolved by the owned order. */
export async function buildSupplierPaymentView({ order, customerId, payment = order?.payment ?? null, ticketContext = false } = {}) {
  requireOwner(customerId);
  const code = orderCodeOf(order) ?? payment?.orderCode;
  if (!/^CN_\d{6,12}$/.test(code || '')) throw new Error('INVALID_ORDER');
  const { unpaid, expired } = paymentState(order, payment);
  const method = typeof payment?.method === 'string' ? payment.method.toUpperCase() : null;
  let qrAttachmentName = null, files;
  const payos = unpaid && !expired && method === 'PAYOS';
  if (payos) {
    const raw = payment?.qrCode;
    // PayOS returns an EMV/VietQR payload. Never fetch remote image URLs or
    // encode arbitrary supplier URLs; only the verified PayOS link is fallback.
    const data = typeof raw === 'string' && raw.length <= 4096 && /^000201[\x20-\x7e]{20,}$/.test(raw)
      && !/(?:https?|data|javascript|file|ftp):/i.test(raw)
      ? raw : payosUrl(payment?.checkoutUrl);
    if (data) {
      try {
        const image = await QRCode.toBuffer(data, { type: 'png', width: 720, margin: 2,
          errorCorrectionLevel: 'M', color: { dark: '#111827', light: '#FFFFFFFF' } });
        if (Buffer.isBuffer(image) && image.length <= 1024 * 1024) {
          qrAttachmentName = `payos-${code}.png`;
          files = [new AttachmentBuilder(image, { name: qrAttachmentName })];
        }
      } catch { /* Keep the existing invoice link; never create another one. */ }
    }
  }
  // Rendering is asynchronous. An invoice may expire before its PNG is ready;
  // discard the bytes as well as the gallery/link rather than attaching old QR.
  const current = paymentState(order, payment);
  if (!current.unpaid || current.expired) { qrAttachmentName = null; files = undefined; }
  return { ...buildSupplierOrderView({ order, customerId, payment, qrAttachmentName, qrUnavailable: payos && !qrAttachmentName, ticketContext }), ...(files ? { files } : {}) };
}

export function buildSupplierOrderListView({ orders, customerId, provider = 'cdkvietnam', page = 0, filter = 'all' } = {}) {
  requireOwner(customerId);
  if (!isOrderFilter(filter) || !Number.isInteger(page) || page < 0 || page > 9999) throw new Error('INVALID_HISTORY');
  const E = createEmojiResolver(STORE_ONE_GUILD_ID);
  const cleanOrders = Array.isArray(orders) ? orders.filter(o => /^CN_\d{6,12}$/.test(orderCodeOf(o) || '')) : [];
  const safe = cleanOrders.slice(0, historyPageSize);
  const text = safe.length ? safe.map(order => {
    const time = Date.parse(order.createdAt);
    const date = Number.isFinite(time) ? ` · <t:${Math.floor(time / 1000)}:d>` : '';
    const amount = money(order.totalPriceVnd ?? order.totalAmount ?? order.total_amount);
    return `${E(productIcon(orderProductName(order)))} **${orderCodeOf(order)}** · **Sản phẩm:** ${markdown(productLabel(orderProductName(order), 70), 70)}\n`
      + `${E('icon_price')} **${amount}** · ${orderStatusText(order)}${date}`;
  }).join('\n\n') : page ? 'Danh sách vừa thay đổi. Quay lại trang trước để xem đơn.'
    : filter !== 'all' ? 'Bạn chưa có đơn ở trạng thái này. Chọn Tất cả đơn để xem lại.'
    : 'Bạn chưa có đơn autobuy. Vào Danh mục để chọn gói và xem điều kiện.';
  const card = containerWithTitle(`## ${E('icon_doc')} Đơn autobuy của tôi · ${sourceLabel(provider)}`,
    `**${orderFilters[filter]}** · Trang ${page + 1}\n\n${text}`, palette(provider));
  const icons = { all: 'icon_folder', unpaid: 'icon_clock', processing: 'status_loading', completed: 'status_check', closed: 'order_cancel' };
  const components = [card, row(new StringSelectMenuBuilder().setCustomId(`supplier-autobuy:filter:${customerId}`)
    .setPlaceholder('Lọc theo trạng thái').addOptions(Object.entries(orderFilters).map(([value, label]) =>
      ({ value, label, default: value === filter, ...selectEmoji(E, icons[value]) }))))];
  if (safe.length) components.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(`supplier-autobuy:orderselect:${customerId}`)
    .setPlaceholder('Chọn đơn để kiểm tra hoặc nhận hàng').addOptions(safe.map(order => ({ label: orderCodeOf(order), value: orderCodeOf(order), ...selectEmoji(E, productIcon(orderProductName(order))), description: productLabel(orderProductName(order), 100) })))));
  const go = next => `supplier-autobuy:history:${customerId}:${filter}:${next}`;
  const controls = [];
  if (page > 0) controls.push(button(go(page - 1), 'Trang trước', 'icon_prev'));
  if (cleanOrders.length > historyPageSize && page < 9999) controls.push(button(go(page + 1), 'Trang sau', 'icon_next'));
  controls.push(button(`supplier-autobuy:lookup:${customerId}`, 'Tra mã đơn', 'icon_search', ButtonStyle.Primary),
    button(go(page), 'Làm mới', 'icon_refresh'), button(`supplier-autobuy:page:${customerId}:0:0`, 'Danh mục', 'icon_store'));
  components.push(row(...controls));
  return privatePayload(components);
}

export function buildSupplierNoticeView({ title = 'Thông tin autobuy', text, customerId, warning = false, ticketContext = false, order, recoverOrderCode, retry } = {}) {
  requireOwner(customerId);
  const E = createEmojiResolver(STORE_ONE_GUILD_ID);
  return privatePayload([containerWithTitle(`## ${E(warning ? 'status_warn' : 'status_check')} ${markdown(title, 100)}`, markdown(text, 1200), warning ? 0xDDAA55 : 0x41B899),
    ...(/^CN_\d{6,12}$/.test(recoverOrderCode || '') ? [row(button(`supplier-autobuy:order:${customerId}:${recoverOrderCode}`, 'Kiểm tra đơn', 'icon_refresh'))] : []),
    ...(ticketContext === true ? ticketNavigation(order) : [nav(customerId, retry)])]);
}

export function buildSupplierDeliveryView({ delivery, orderCode, customerId, ticketContext = false } = {}) {
  requireOwner(customerId);
  const E = createEmojiResolver(STORE_ONE_GUILD_ID);
  const guide = supplierDeliveryGuideSections({ ...delivery, orderCode }, E);
  const container = containerWithTitle(`## ${guide.title}`, guide.summary);
  for (const text of [guide.steps, guide.support]) {
    container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(text));
  }
  return privatePayload([container, ...(ticketContext ? ticketNavigation(delivery) : [nav(customerId)])]);
}

const settingPrefix = provider => provider === 'dopermind' ? `${PREFIX}dopermind:` : PREFIX;
function readProviderSetting(name, provider) { return db.prepare('SELECT value FROM system_settings WHERE key = ?').get(`${settingPrefix(provider)}${name}`)?.value ?? null; }
function saveProviderSetting(name, value, provider) {
  db.prepare(`INSERT INTO system_settings (key,value,updated_at) VALUES (?,?,?)
    ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at`).run(`${settingPrefix(provider)}${name}`, value, new Date().toISOString());
}
function componentIds(message) {
  const ids = [];
  const walk = value => {
    if (!value || typeof value !== 'object') return;
    if (typeof value.custom_id === 'string') ids.push(value.custom_id);
    if (Array.isArray(value.components)) value.components.forEach(walk);
  };
  for (const component of message.components || []) walk(typeof component.toJSON === 'function' ? component.toJSON() : component);
  return ids.sort();
}
function ownedPanel(message, botId) {
  return message?.author?.id === botId && !message.webhookId
    && JSON.stringify(componentIds(message)) === JSON.stringify([...CONTROL_IDS].sort());
}
function ownedChannel(channel, botId, provider = 'cdkvietnam') {
  return channel?.type === ChannelType.GuildText && channel.guildId === STORE_ONE_GUILD_ID
    && channel.parentId === CATEGORY_ID && channel.name === channelName(provider)
    && channel.topic === channelTopic(botId, provider);
}
function readOnlyPermissions(channel, botId) {
  const everyone = channel.permissionOverwrites?.cache?.get(STORE_ONE_GUILD_ID);
  const bot = channel.permissionsFor?.(botId);
  const deny = [PermissionFlagsBits.SendMessages, PermissionFlagsBits.CreatePublicThreads, PermissionFlagsBits.CreatePrivateThreads, PermissionFlagsBits.SendMessagesInThreads];
  const permittedWriter = [...(channel.permissionOverwrites?.cache?.values() || [])]
    .some(overwrite => overwrite.id !== botId && overwrite.id !== STORE_ONE_GUILD_ID && overwrite.allow?.any(deny));
  return everyone?.allow?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory])
    && everyone?.deny?.has(deny)
    && !permittedWriter
    && bot?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory]);
}

export function ensureSupplierAutobuyChannel(client, { guildId, envFile, snapshot, provider = 'cdkvietnam' } = {}) {
  if (!PROVIDERS.includes(provider)) return Promise.resolve({ status: 'DISABLED_PROVIDER', channelId: null, messageId: null });
  const setHealth = (status, channelId = null, messageId = null) => recordPanelHealth(status, channelId, messageId, provider);
  const readSetting = name => readProviderSetting(name, provider);
  const saveSetting = (name, value) => saveProviderSetting(name, value, provider);
  const targetName = channelName(provider);
  if (guildId !== STORE_ONE_GUILD_ID || envFile !== '.env') return Promise.resolve(setHealth('DISABLED_OTHER_STORE'));
  if (snapshot?.provider && PROVIDERS.includes(snapshot.provider) && snapshot.provider !== provider) return Promise.resolve(setHealth('DEGRADED_SOURCE_MISMATCH'));
  if (!starts.has(client)) starts.set(client, new Map());
  const tasks = starts.get(client);
  if (tasks.has(provider)) return tasks.get(provider);
  const task = Promise.resolve().then(async () => {
    let channelId = null;
    let messageId = null;
    try {
      const botId = client.user?.id;
      if (!snowflake(botId)) return setHealth('DEGRADED_BOT_UNAVAILABLE');
      const guild = await client.guilds.fetch(STORE_ONE_GUILD_ID);
      if (guild?.id !== STORE_ONE_GUILD_ID) return setHealth('DEGRADED_GUILD_UNAVAILABLE');
      // Authoritative inventory, never a cache-only absence followed by create.
      const channels = await guild.channels.fetch();
      if (!channels || typeof channels.values !== 'function') return setHealth('DEGRADED_CHANNEL_READ');
      const parent = channels.get(CATEGORY_ID);
      if (parent?.type !== ChannelType.GuildCategory || parent.guildId !== STORE_ONE_GUILD_ID) return setHealth('DEGRADED_CATEGORY_UNAVAILABLE');
      channelId = readSetting('channel_id');
      messageId = readSetting('message_id');
      if ((channelId && !snowflake(channelId)) || (messageId && !snowflake(messageId)) || (!channelId && messageId)) return setHealth('DEGRADED_SAVED_REFERENCE');
      let channel;
      if (channelId) {
        channel = channels.get(channelId);
        if (!ownedChannel(channel, botId, provider)) return setHealth('DEGRADED_SAVED_CHANNEL', channelId, messageId);
      } else {
        const matches = [...channels.values()].filter(item => ownedChannel(item, botId, provider));
        if (matches.length > 1) return setHealth('DEGRADED_AMBIGUOUS_CHANNEL');
        channel = matches[0];
        if (!channel) {
          // A conflicting name is not ours to adopt, rename or overwrite.
          if ([...channels.values()].some(item => item.parentId === CATEGORY_ID && item.name === targetName)) return setHealth('DEGRADED_CHANNEL_CONFLICT');
          if (readSetting('channel_pending') === '1') return setHealth('DEGRADED_CHANNEL_UNCERTAIN');
          if (!parent.permissionsFor?.(botId)?.has(PermissionFlagsBits.ManageChannels)) return setHealth('DEGRADED_NO_ACCESS');
          saveSetting('channel_pending', '1');
          channel = await guild.channels.create({
            name: targetName, type: ChannelType.GuildText, parent: CATEGORY_ID,
            topic: channelTopic(botId, provider),
            permissionOverwrites: [
              { id: STORE_ONE_GUILD_ID, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory], deny: [PermissionFlagsBits.SendMessages, PermissionFlagsBits.CreatePublicThreads, PermissionFlagsBits.CreatePrivateThreads, PermissionFlagsBits.SendMessagesInThreads] },
              { id: botId, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks, PermissionFlagsBits.ManageMessages] },
            ],
            reason: `Owner-requested separate ${sourceLabel(provider)} autobuy channel`,
          });
          if (!ownedChannel(channel, botId, provider)) return setHealth('DEGRADED_CREATED_CHANNEL');
        }
        channelId = channel.id;
        saveSetting('channel_id', channelId);
        saveSetting('channel_pending', '0');
      }
      if (!readOnlyPermissions(channel, botId)) return setHealth('DEGRADED_CHANNEL_PERMISSIONS', channelId, messageId);
      const supportId = db.prepare('SELECT ticket_panel_channel_id FROM guild_settings WHERE guild_id = ?').get(STORE_ONE_GUILD_ID)?.ticket_panel_channel_id;
      const support = snowflake(supportId) ? channels.get(supportId) : null;
      const supportChannelId = support?.guildId === STORE_ONE_GUILD_ID && [ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(support.type) ? supportId : null;
      const payload = buildSupplierAutobuyPanel({ client, snapshot, supportChannelId, provider });
      let message;
      if (messageId) {
        message = await channel.messages.fetch(messageId);
        if (!ownedPanel(message, botId)) return setHealth('DEGRADED_SAVED_MESSAGE', channelId, messageId);
      } else {
        const recent = await channel.messages.fetch({ limit: 100 });
        const matching = [...recent.values()].filter(item => ownedPanel(item, botId));
        if (matching.length > 1) return setHealth('DEGRADED_AMBIGUOUS_PANEL', channelId);
        message = matching[0];
        if (!message) {
          // Unknown send outcomes require reconciliation; don't duplicate a
          // potentially posted card when its receipt was lost or aged away.
          if (readSetting('panel_pending') === '1' || recent.size >= 100) return setHealth('DEGRADED_PUBLICATION_UNCERTAIN', channelId);
          saveSetting('panel_pending', '1');
          message = await channel.send(payload);
          if (!ownedPanel(message, botId) || !snowflake(message.id)) return setHealth('DEGRADED_SENT_MESSAGE', channelId);
        }
        messageId = message.id;
        saveSetting('message_id', messageId);
        saveSetting('panel_pending', '0');
      }
      // SuppressNotifications is a send-only flag; edits retain silence through
      // allowedMentions and do not attempt to set an unsupported edit flag.
      await message.edit({ ...payload, flags: MessageFlags.IsComponentsV2 });
      return setHealth('READY', channelId, messageId);
    } catch {
      return setHealth('DEGRADED_SETUP_FAILED', channelId, messageId);
    }
  });
  tasks.set(provider, task);
  return task;
}
