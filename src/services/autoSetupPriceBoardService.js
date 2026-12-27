import { SPOTIFY_PRODUCTS, SPOTIFY_NOTE } from '../config/spotifyIndividual.js';
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  ContainerBuilder,
  MessageFlags,
  SeparatorBuilder,
  SeparatorSpacingSize,
  StringSelectMenuBuilder,
  TextDisplayBuilder,
} from 'discord.js';
import { getActiveProducts, isCatalogProductPaused } from './productCatalogService.js';
import { getGuildConfig } from './guildConfigService.js';
import { createEmojiResolver, normalizeButtonEmoji } from '../utils/emojiHelper.js';
import { formatCurrency } from '../utils/formatters.js';
import { fmt, subtext } from '../utils/embedHelpers.js';
import { config } from '../config.js';
import { isInternationalGuild } from '../utils/locale.js';
import { formatInternationalPrice, translateCatalogGroup, translateProductName, translateProductWarranty, translateProductDescription } from '../utils/internationalCatalog.js';
import { getNitroTrialEligibility, isNitroTrialProduct } from '../constants/nitroTrial.js';
import { API_CREDIT_DURATION, isApiCreditProduct } from '../config/apiCreditCatalog.js';
import { AUTOMATIC_PRICE_BOARD_PAUSED } from '../config/marketingAutomationPolicy.js';
import { YOUTUBE_TIERS, YOUTUBE_FAMILY_NOTE, youtubeTier } from '../config/youtubePremiumPlans.js';
import { GEMINI_PRO_ANTIGRAVITY_KEYS, isGeminiSalePaused } from '../config/geminiProAntigravity202611.js';
import { STORE_FORUMS } from '../config/storeForums202611.js';
import { isCapcutProduct } from '../config/capcutCatalog.js';
import { listForumPosts, upsertForumPost } from './forumPublicationService.js';
import { noelSale } from './noelOffers.js';

export const PRICE_BOARD_VERSION = 'CENAR-CATALOG-V3.36';
const publicationStates = new Map();
export function getPriceBoardPublicationState(guildId) {
  return publicationStates.get(String(guildId)) || { status: 'not_started' };
}
const PRIMARY_GUILD_ID = '1282637033340403754';
const PRIMARY_PRICE_CHANNEL_ID = '1568246895812280350'; // Store1 price forum (old text channel 1514606995842273280 was deleted)
const PRICE_BOARD_EMOJI = {
  icon_store: 'cenar_board26_mint',
  icon_cart: 'cenar_board26_cart',
  brand_nitro: 'cenar_board26_nitro',
  brand_chatgpt: 'cenar_board26_gpt',
  brand_gemini: 'cenar_gemini',
  brand_claude: 'cenar_board26_claude',
  brand_netflix: 'cenar_board26_netflix',
};

function createPriceBoardEmojiResolver(guildId) {
  const resolve = createEmojiResolver(guildId);
  const emoji = (slot) => resolve(PRICE_BOARD_EMOJI[slot] || slot) || resolve(slot);
  emoji.component = (slot) => normalizeButtonEmoji(emoji(slot), { guildId });
  return emoji;
}
const NOEL_BOARD_URL = 'https://discord.com/channels/1282637033340403754/1515008584549797979/1581933410065186836';
const OFFICIAL_SPOTIFY_PRODUCT_KEYS = new Set(SPOTIFY_PRODUCTS.map(p => p.product_key));

// `post` is the number in the forum title. A post is found by its title, so a
// number never moves when a group is empty. 18 is the owner's own Facebook post.
export const PRICE_GROUPS = [
  {
    key: 'nitro', post: 1, titleSlot: 'brand_nitro', title: 'Discord Nitro', accent: 0x5865F2,
    note: 'Nitro Login 2 tháng 115k, xong trong 20–30 phút; khách cũ gia hạn 100k (bot tự kiểm tra đơn Nitro trước đó). Login 1 tháng; chính chủ 12 tháng; gói 12 tháng gia hạn tự động mỗi 2 tháng. Trial 3 tháng dành cho tài khoản đủ điều kiện.',
    match: (p) => p.service_type === 'GAME' && /nitro/i.test(p.name),
  },
  {
    key: 'server_boost', post: 2, titleSlot: 'brand_boost', title: 'Discord Server Boost', accent: 0xEB459E,
    note: '14 Boosts trong 3 tháng, loại có liền. Giá hiện tại ở từng gói bên dưới; Admin có thể cập nhật theo thị trường. Bảo hành theo điều kiện của gói.',
    match: (p) => p.service_type === 'GAME' && /server boost/i.test(p.name),
  },
  {
    key: 'decor_nitro', post: 3, titleSlot: 'icon_sparkle', title: 'Decor Discord · Tài Khoản Có Nitro', accent: 0xC084FC,
    note: 'Trang trí hồ sơ trực tiếp trên tài khoản đã có Nitro.',
    match: (p) => p.service_type === 'decor' && /acc có nitro/i.test(p.name),
  },
  {
    key: 'decor_no_nitro', post: 4, titleSlot: 'brand_nitro', title: 'Decor Discord · Tài Khoản Chưa Có Nitro', accent: 0xA78BFA,
    note: 'Gói đã bao gồm phương án phù hợp cho tài khoản chưa có Nitro.',
    match: (p) => p.service_type === 'decor' && /acc không nitro/i.test(p.name),
  },
  {
    key: 'decor_gift', post: 5, titleSlot: 'icon_gift', title: 'Decor Discord · Gift & Combo', accent: 0xF472B6,
    note: 'Nhận dưới dạng Gift hoặc Combo, không cần cung cấp mật khẩu.',
    match: (p) => p.service_type === 'decor' && /gift/i.test(p.name),
  },
  {
    key: 'chatgpt', post: 6, titleSlot: 'brand_chatgpt', title: 'ChatGPT Plus & Pro', accent: 0x10A37F,
    note: 'Bốn gói 1 tháng trên tài khoản chính chủ. Xem phạm vi bảo hành của từng gói.',
    match: (p) => p.service_type === 'AI' && /chat\s*gpt/i.test(p.name),
  },
  {
    key: 'gemini', post: 7, titleSlot: 'brand_gemini', title: 'Gemini & Google One', accent: 0x4285F4,
    note: 'Cả hai gói 3 và 6 tháng đều đăng ký trực tiếp trên tài khoản Google chính chủ của bạn. Không cần tham gia nhóm Google Family.',
    match: (p) => p.service_type === 'AI' && /gemini/i.test(p.name),
  },
  {
    key: 'claude', post: 8, titleSlot: 'brand_claude', title: 'Claude Pro', accent: 0xD97757,
    note: 'CDK iOS 1 tháng · đọc điều kiện tài khoản, rủi ro Apple và chính sách hoàn tiền trước khi mua; không bảo đảm kích hoạt 100%.',
    match: (p) => p.service_type === 'AI' && /claude/i.test(p.name),
  },
  {
    key: 'adobe', post: 9, titleSlot: 'brand_adobe', title: 'Adobe Creative Cloud', accent: 0xFF0000,
    note: 'Tất cả gói đều được cấp sẵn tài khoản và bảo hành full theo thời hạn. Hai gói 4.000 AI Credits được reset credits mỗi tháng.',
    match: (p) => p.service_type === 'AI' && /adobe/i.test(p.name),
  },
  {
    key: 'creative_tools', post: 10, titleSlot: 'brand_capcut', title: 'CapCut Pro & Office 365', accent: 0x22D3EE,
    note: 'Công cụ dựng video, làm việc và lưu trữ đám mây.',
    match: (p) => p.service_type === 'AI' && /(capcut|office)/i.test(p.name),
  },
  {
    key: 'youtube_stable', post: 11, titleSlot: 'brand_youtube', title: 'YouTube Premium · Tiết kiệm & Ưu tiên', accent: 0xFF0033,
    note: 'Chọn mức hỗ trợ phù hợp với tài khoản rồi chọn thời hạn bạn muốn dùng.',
    match: (p) => Boolean(youtubeTier(p.product_key)),
  },
  {
    key: 'spotify', post: 12, titleSlot: 'brand_spotify', title: 'Spotify Premium Individual', accent: 0x1DB954,
    note: SPOTIFY_NOTE,
    match: (p) => String(p.product_key || '').startsWith('spotify-premium-') || p.service_type === 'spotify',
  },
  {
    key: 'netflix', post: 13, titleSlot: 'brand_netflix', title: 'Netflix Premium · 4K Private', accent: 0xE50914,
    note: 'Gói cao cấp nhất · 4K UHD · 1 profile riêng tư · 65.000đ/tháng · Có hàng liền. Hỗ trợ gia hạn tiếp.',
    match: (p) => p.service_type === 'netflix' || /netflix/i.test(p.name),
  },
  {
    key: 'streaming', post: 19, titleSlot: 'icon_sparkle', title: 'Dịch Vụ Giải Trí Khác', accent: 0x8B5CF6,
    note: 'Các dịch vụ giải trí còn lại; vui lòng đọc kỹ chu kỳ và chính sách từng sản phẩm.',
    match: (p) => ['STREAMING', 'youtube'].includes(p.service_type),
  },
  {
    key: 'gearup', post: 14, titleSlot: 'brand_gearup', title: 'GearUP Booster', accent: 0x00E6FF,
    note: 'Tối ưu kết nối và giảm ping game theo chu kỳ 3–12 tháng.',
    match: (p) => p.service_type === 'gearup',
  },
  {
    key: 'locket', post: 15, titleSlot: 'brand_locket', title: 'Locket Gold', accent: 0xFACC15,
    note: 'Gói Premium dài hạn dành riêng cho Locket.',
    match: (p) => p.service_type === 'premium' || /locket/i.test(p.name),
  },
  {
    key: 'services', post: 16, titleSlot: 'icon_settings', title: 'Bot, Website & Setup Discord', accent: 0x6366F1,
    note: 'Giải pháp trọn gói cho store từ 500.000đ–1.000.000đ: setup Discord, bot booking/bảng giá/store, website đồng bộ và tặng hosting bot 3 tháng đầu.',
    match: (p) => ['SERVICE', 'service'].includes(p.service_type),
  },
  {
    key: 'exitlag', post: 17, titleSlot: 'cenar_ui26_rocket', title: 'ExitLag', accent: 0xEC3347,
    note: 'Bảo hành trọn thời hạn của từng gói.',
    match: (p) => p.service_type === 'exitlag' && Object.hasOwn(exitLagPlans, p.product_key),
  },
];

const exitLagPlans = {
  'exitlag-1-month': ['Gói tháng', 'Có liền.', 'Monthly', 'Available immediately.'],
  'exitlag-12-months': ['Gói năm riêng', 'Thường có liền, không cần chờ ghép nhóm.', 'Individual annual', 'Usually available immediately.'],
  'exitlag-12-months-group': ['Gói năm ghép', 'Kích hoạt khi đủ 5 người. Thường chờ 4–5 ngày, có thể đến 1 tuần.', 'Group annual', 'Starts once all 5 slots fill. Usually 4–5 days, sometimes up to a week.'],
};

const PRODUCT_SLOT_ALIASES = {
  claude_ai: 'brand_claude',
  locket_gold: 'brand_locket',
  '🎁': 'icon_gift',
  '✨': 'icon_sparkle',
  '🎨': 'icon_art',
  '📦': 'order_product',
  '💎': 'icon_gem',
  '🎬': 'brand_netflix',
  '🎵': 'brand_spotify',
  '🤖': 'brand_chatgpt',
};

function inferProductSlot(product) {
  const configured = PRODUCT_SLOT_ALIASES[product.emoji] || product.emoji;
  if (product.service_type === 'decor' && configured === 'brand_discord') return 'brand_nitro';
  if (['SERVICE', 'service'].includes(product.service_type) && configured === 'brand_discord') return 'icon_settings';
  if (configured && /^[a-z0-9_]+$/i.test(configured)) return configured;
  const name = String(product.name || '');
  if (/chat\s*gpt/i.test(name)) return 'brand_chatgpt';
  if (/gemini/i.test(name)) return 'brand_gemini';
  if (/claude/i.test(name)) return 'brand_claude';
  if (/adobe/i.test(name)) return 'brand_adobe';
  if (/capcut/i.test(name)) return 'brand_capcut';
  if (/office/i.test(name)) return 'brand_office';
  if (/youtube/i.test(name)) return 'brand_youtube';
  if (/spotify/i.test(name)) return 'brand_spotify';
  if (/netflix/i.test(name)) return 'brand_netflix';
  if (/nitro/i.test(name)) return 'brand_nitro';
  if (/server boost/i.test(name)) return 'brand_boost';
  if (/gearup/i.test(name)) return 'brand_gearup';
  if (/locket/i.test(name)) return 'brand_locket';
  return 'order_product';
}

function getDurationText(product, international = false) {
  if (isApiCreditProduct(product)) return international ? 'No day limit · Until credit is used up' : API_CREDIT_DURATION;
  const productName = String(product.name || '');
  if (international) {
    if (Number(product.price) === 0) return 'Custom project';
    if (product.service_type === 'decor') return 'Lifetime';
    const dayMatch = productName.match(/(\d+)\s*ngày/i);
    if (dayMatch && !/giữ\s*mail|\d+\s*tháng/i.test(productName)) return `${dayMatch[1]} day${dayMatch[1] === '1' ? '' : 's'}`;
    const yearMatch = productName.match(/(\d+)\s*năm/i);
    if (yearMatch) return `${yearMatch[1]} year${yearMatch[1] === '1' ? '' : 's'}`;
    if (['SERVICE', 'service'].includes(product.service_type)) return 'Custom scope';
    const months = Math.max(1, Number(product.duration_months) || 1);
    return `${months} month${months === 1 ? '' : 's'}`;
  }
  if (Number(product.price) === 0) return 'Theo dự án';
  if (product.service_type === 'decor') return 'Vĩnh viễn';
  const dayMatch = productName.match(/(\d+)\s*ngày/i);
  if (dayMatch && !/giữ\s*mail|\d+\s*tháng/i.test(productName)) return `${dayMatch[1]} ngày`;
  const yearMatch = productName.match(/(\d+)\s*năm/i);
  if (yearMatch) return `${yearMatch[1]} năm`;
  if (['SERVICE', 'service'].includes(product.service_type)) {
    return /duy trì/i.test(String(product.name))
      ? `${Math.max(1, Number(product.duration_months) || 1)} tháng`
      : 'Trọn gói';
  }
  return Number(product.duration_months) > 1 ? `${product.duration_months} tháng` : '1 tháng';
}

function setButtonEmoji(button, E, slot) {
  const emoji = E.component(slot);
  if (emoji) button.setEmoji(emoji);
  return button;
}

const FULL_WARRANTY_PRODUCT_KEYS = new Set([
  'chatgpt-plus-direct-payment-1-month-full-warranty',
  ...GEMINI_PRO_ANTIGRAVITY_KEYS,
  'adobe-creative-cloud-1-month',
  'adobe-creative-cloud-1-month-1000-ai-credits',
  'adobe-creative-cloud-12-months-no-ai-credits',
  'adobe-creative-cloud-4-months-4000-ai-credits',
  'adobe-creative-cloud-12-months-4000-ai-credits',
]);

function hasFullDurationWarranty(product) {
  return FULL_WARRANTY_PRODUCT_KEYS.has(String(product.product_key || ''));
}

/** The same duration and warranty the Discord price board shows. */
export function priceBoardFacts(product) {
  return { termLabel: getDurationText(product),
    warrantyLabel: hasFullDurationWarranty(product) ? 'Bảo hành full trong suốt thời gian sử dụng' : String(product.warranty_policy || '').trim() || null };
}

export function groupPriceProducts(products) {
  // Bảng giá công khai chỉ nhận hai gói Spotify chính thức. Dữ liệu Spotify
  // thủ công cũ được giữ trong DB phục vụ lịch sử đơn hàng nhưng không xuất bản.
  const visibleProducts = products.filter((product) => {
    const key = String(product.product_key || '');
    if (key.startsWith('youtube-premium-') && !youtubeTier(key)) return false;
    const isSpotify = product.service_type === 'spotify' || /spotify/i.test(String(product.name || ''));
    return !isSpotify || OFFICIAL_SPOTIFY_PRODUCT_KEYS.has(key);
  });
  const used = new Set();
  const panels = [];
  for (const group of PRICE_GROUPS) {
    const items = visibleProducts.filter((product) => !used.has(product.id) && group.match(product));
    if (group.key === 'decor_nitro') items.sort((a, b) => a.original_price - b.original_price);
    items.forEach((product) => used.add(product.id));
    if (items.length) panels.push({ group, items });
  }
  // Sản phẩm chưa được phân nhóm không được xuất bản công khai.
  return panels;
}

export function getPriceBoardProducts(products) {
  const publishedIds = new Set(
    groupPriceProducts(products).flatMap((panel) => panel.items.map((product) => String(product.id))),
  );
  return products.filter((product) => publishedIds.has(String(product.id)));
}

const isPaused = product => isGeminiSalePaused(product) || isCatalogProductPaused(product);

export function buildPricePortalPayload(guildId, guildConfig, panels = [], now = Date.now()) {
  const sale = guildId === PRIMARY_GUILD_ID ? noelSale(now) : null;
  const onSale = panels.map(panel => panel.items.filter(item => !isPaused(item)).length).filter(Boolean);
  const total = onSale.reduce((sum, count) => sum + count, 0);
  const E = createPriceBoardEmojiResolver(guildId);
  const international = isInternationalGuild(guildId);
  const container = new ContainerBuilder().setAccentColor(config.accentColorPrimary);
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent([
      international ? `# ${E('icon_store')} CENAR GLOBAL • LIVE PRICING` : `# ${E('icon_store')} BẢNG GIÁ CENAR STORE`,
      international ? `> ${E('status_check')} **Live catalog synchronized across Discord and the website.**` : `> ${E('status_check')} **Đồng bộ trực tiếp từ hệ thống sản phẩm đang hoạt động.**`,
      ...(sale ? [
        `> ${E('icon_gift')} **${sale.title} · ${sale.datesLabel}** · [Xem giá Noel](${NOEL_BOARD_URL})`,
      ] : []),
    ].join('\n'))
  );
  container.addSeparatorComponents(
    new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small)
  );
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent([
      international ? `### ${E('icon_search')} QUICK GUIDE` : `### ${E('icon_search')} HƯỚNG DẪN NHANH`,
      international ? `${E('icon_search')} **Compare:** Review the package name, current price and duration.` : `${E('icon_search')} **Tra cứu:** Mở bài theo nhóm sản phẩm hoặc lọc bằng thẻ; đối chiếu **tên gói · giá bán · thời hạn**.`,
      international ? `${E('icon_cart')} **Order:** Select the exact package from the menu below its category.` : `${E('icon_cart')} **Đặt hàng:** Chọn đúng sản phẩm trong menu ngay bên dưới danh mục.`,
      international ? `${E('warranty_shield')} **Warranty:** Coverage follows the product description and selected duration.` : `${E('warranty_shield')} **Bảo hành:** Áp dụng theo mô tả sản phẩm và thời gian sử dụng của từng gói.`,
    ].join('\n'))
  );
  container.addSeparatorComponents(
    new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small)
  );
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      subtext(international
        ? `${E('icon_price')} ${onSale.length} categories · ${total} active products · ${PRICE_BOARD_VERSION}`
        : `${E('icon_price')} ${onSale.length} danh mục · ${total} sản phẩm đang mở bán · ${PRICE_BOARD_VERSION}`)
    )
  );

  const row = new ActionRowBuilder();
  if (guildConfig?.ticket_panel_channel_id) {
    row.addComponents(setButtonEmoji(
      new ButtonBuilder()
        .setLabel(international ? 'Order & Support' : 'Mua Hàng & Hỗ Trợ')
        .setStyle(ButtonStyle.Link)
        .setURL(`https://discord.com/channels/${guildId}/${guildConfig.ticket_panel_channel_id}`),
      E,
      'ticket_open',
    ));
  }
  if (/^https?:\/\//i.test(config.storeWebsiteUrl || '')) {
    row.addComponents(setButtonEmoji(
      new ButtonBuilder().setLabel(international ? 'Shop on Website' : 'Mua Trên Website').setStyle(ButtonStyle.Link).setURL(config.storeWebsiteUrl),
      E,
      'icon_cart',
    ));
  }
  row.addComponents(setButtonEmoji(
    new ButtonBuilder().setCustomId(guildId === STORE_FORUMS.guildId ? 'boost:price:edit' : 'price_list:admin:edit_portal')
      .setLabel(international ? 'Manage Catalog' : 'Sửa Giá Boost · Admin').setStyle(ButtonStyle.Secondary),
    E,
    'icon_settings',
  ));

  return {
    components: [container, row],
    flags: MessageFlags.IsComponentsV2,
    allowedMentions: { parse: [] },
  };
}

function buildExitLagPanel(E, group, products, international) {
  const icon = slot => E(slot) || '';
  const container = new ContainerBuilder().setAccentColor(group.accent);
  const line = content => container.addTextDisplayComponents(new TextDisplayBuilder().setContent(content));
  const divide = () => container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
  line(`## ${icon(group.titleSlot) || icon('icon_sparkle')} ExitLag\n> ${icon('cenar_ui27_shield')} **${group.note}**`);
  const select = new StringSelectMenuBuilder().setCustomId('product:select')
    .setPlaceholder(international ? 'Choose an ExitLag plan' : 'Chọn gói ExitLag để mua');
  products.forEach((product, index) => {
    const [label, timing] = exitLagPlans[product.product_key].slice(international ? 2 : 0);
    const duration = getDurationText(product, international);
    const price = international ? formatInternationalPrice(product.price) : Number(product.price).toLocaleString('vi-VN') + 'đ';
    const artwork = ['cenar_ui27_check','cenar_ui27_crown','cenar_ui27_group'][index];
    divide();
    line([
      `### ${icon('cenar_ui27_num'+(index+1))} ${label}`,
      `> ${icon(['cenar_ui27_money','cenar_ui27_price','cenar_ui27_wallet'][index])} **${international ? 'Price' : 'Giá bán'}:** **${price}**  ·  **${international ? 'Duration' : 'Thời hạn'}:** ${duration}`,
      `> ${icon(artwork)} ${timing}`,
    ].join('\n'));
    const emoji = E.component(['cenar_ui27_play','cenar_ui27_diamond','cenar_ui27_queue'][index]) || E.component('order_product');
    select.addOptions({ label: international ? label : product.name, value: String(product.id),
      description: `${price} · ${duration} · ${timing}`.slice(0,100), ...(emoji ? { emoji } : {}) });
  });
  divide();
  line(international
    ? `${icon('cenar_ui27_ticket_open')} Send only a Gmail address never registered with ExitLag in your private ticket.\n-# ${icon('cenar_ui27_verified')} Never send a password or OTP.`
    : `${icon('cenar_ui27_ticket_open')} Trong ticket riêng, bạn chỉ cần gửi **địa chỉ Gmail chưa từng đăng ký ExitLag**.\n-# ${icon('cenar_ui27_verified')} Không gửi mật khẩu hay mã OTP.`);
  return { components: [container, new ActionRowBuilder().addComponents(select)],
    flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } };
}

function buildYouTubePanel(E, group, products, international) {
  const icon = name => E('cenar_ui27_' + name) || '';
  const container = new ContainerBuilder().setAccentColor(group.accent);
  const line = content => container.addTextDisplayComponents(new TextDisplayBuilder().setContent(content));
  const divide = () => container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
  const select = new StringSelectMenuBuilder().setCustomId('product:select')
    .setPlaceholder(international ? 'Choose your plan and duration' : 'Chọn loại và thời hạn YouTube Premium');
  line(`## ${E('brand_youtube')} YouTube Premium\n${icon('tip')} ${international ? 'Choose your support level, then your subscription length.' : group.note}`);
  const markers = ['clock', 'calendar', 'duration', 'shield', 'diamond', 'crown'];
  const options = ['play', 'music', 'playlist', 'star', 'verified', 'trophy'];
  for (const [index, tier] of YOUTUBE_TIERS.entries()) {
    const plans = products.filter(p => youtubeTier(p.product_key) === tier)
      .sort((a, b) => a.duration_months - b.duration_months);
    if (!plans.length) continue;
    const label = international ? tier.en : tier.label;
    divide();
    const block = [`### ${icon('num' + (index + 1))} ${label}`, international ? tier.noteEn : tier.note];
    for (const product of plans) {
      const slot = index * 3 + [3, 6, 12].indexOf(Number(product.duration_months));
      const duration = product.duration_months + (international ? ' months' : ' tháng');
      const price = international ? formatInternationalPrice(product.price) : Number(product.price).toLocaleString('vi-VN') + 'đ';
      block.push(`> ${icon(markers[slot])} ${duration}  ·  **${price}**`);
      const emoji = E.component('cenar_ui27_' + options[slot]);
      select.addOptions({ label: international ? `${label} · ${duration}` : product.name,
        value: String(product.id), description: price + ' · ' + (international ? label : tier.support),
        ...(emoji ? { emoji } : {}) });
    }
    line(block.join('\n'));
  }
  divide();
  line(`-# ${icon('info')} ${international ? 'Google requires the same household and limits family group changes to once every 12 months. Check eligibility with us before ordering.' : YOUTUBE_FAMILY_NOTE}`);
  return { components: [container, new ActionRowBuilder().addComponents(select)],
    flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } };
}

function boardTerms(group, product, international) {
  if (international) return translateProductDescription(product.description);
  const shared = 'Đăng ký trực tiếp trên tài khoản Google chính chủ của bạn. Không cần tham gia nhóm Google Family.';
  if (group.key === 'gemini' && GEMINI_PRO_ANTIGRAVITY_KEYS.includes(product.product_key)
    && group.note?.toLowerCase().includes(shared.toLowerCase()) && product.description?.startsWith(shared + ' ')) {
    return product.description.slice(shared.length + 1);
  }
  return product.description;
}

function buildNitroDecorPanel(E, group, items) {
  const panel = new ContainerBuilder().setAccentColor(group.accent);
  const text = content => panel.addTextDisplayComponents(new TextDisplayBuilder().setContent(content));
  const divider = () => panel.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
  const menu = new StringSelectMenuBuilder().setCustomId('product:select')
    .setPlaceholder('Chọn theo giá gốc trên Discord');
  text([
    '## ' + E('cenar_decor27_pink') + ' Decor & Nameplate · Tài khoản có Nitro',
    '> ' + E('cenar_board26_nitro') + ' Dành cho tài khoản đã có Nitro. Xem giá gốc của từng món trên Discord rồi chọn đúng mức bên dưới.',
  ].join('\n'));
  divider();
  const icons = ['star', 'gift', 'gem', 'tag', 'heart', 'cart', 'crown', 'wallet', 'card', 'package', 'receipt'];
  const lines = ['### ' + E('cenar_ui26_store') + ' Giá Discord → Giá Cenar'];
  items.forEach((item, index) => {
    const slot = 'cenar_ui26_' + icons[index % icons.length];
    const original = formatCurrency(item.original_price);
    const retail = formatCurrency(item.price);
    lines.push('> ' + E(slot) + '  ' + original + '  →  **' + retail + '**');
    const option = { label: 'Discord ' + original, description: 'Giá Cenar · ' + retail, value: String(item.id) };
    const emoji = E.component(slot);
    if (emoji) option.emoji = emoji;
    menu.addOptions(option);
  });
  text(lines.join('\n'));
  divider();
  text([
    E('cenar_ui26_link') + ' **Combo** · Cộng giá Cenar của từng món. Nếu thiếu mức giá, gửi liên kết để shop báo giá.',
    '-# ' + E('cenar_ui26_shield') + ' Chỉ gửi liên kết vật phẩm. Giữ kín mật khẩu, OTP và mã dự phòng.',
  ].join('\n'));
  return {
    flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] },
    components: [panel, new SeparatorBuilder().setDivider(false).setSpacing(SeparatorSpacingSize.Large),
      new ActionRowBuilder().addComponents(menu)],
  };
}

const PAUSED_BOARDS = {
  gemini: {
    title: 'Gemini Pro · 5 TB Google One',
    vi: ['**Tạm ngưng nhận đơn mới**\nShop đang kiểm tra lại nguồn cung. Cenar sẽ thông báo giá mới khi mở bán trở lại.',
      '**Đã mua trước đó?** Shop vẫn tiếp nhận bảo hành. Bạn gửi mã đơn trong ticket riêng để được hỗ trợ.'],
    en: ['**New orders paused**\nWe will announce new prices when sales resume.',
      '**Already purchased?** Please send your order number in a private ticket for warranty support.'],
  },
  spotify: {
    title: 'Spotify Premium Individual',
    vi: ['**Tạm ngưng nhận đơn mới**\nShop đang rà soát nguồn hàng và độ ổn định của dịch vụ. Cenar sẽ thông báo trước khi mở bán trở lại.',
      '**Đang dùng gói đã mua tại shop?** Đơn cũ vẫn được theo dõi và bảo hành. Bạn giữ nguyên tài khoản, không tự rời nhóm Family. Nếu gói gặp lỗi, gửi mã đơn trong ticket riêng để được hỗ trợ.'],
    en: ['**New orders paused**\nWe will announce it before sales resume.',
      '**Already purchased?** Keep your account as it is and send your order number in a private ticket for warranty support.'],
  },
};

function buildPausedPanel(E, group, products, international) {
  const board = PAUSED_BOARDS[group.key];
  const [status, support] = international ? board.en : board.vi;
  const title = '## ' + E(group.titleSlot) + ' ' + board.title;
  const panel = new ContainerBuilder().setAccentColor(group.accent)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(title + '\n' + E('cenar_ui27_pause') + ' ' + status))
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(E('cenar_ui27_shield') + ' ' + support));
  const buttons = new ActionRowBuilder();
  for (const item of [...products].sort((a, b) => a.duration_months - b.duration_months)) {
    const label = international ? ' months · Paused' : ' tháng · Tạm ngưng bán';
    const button = new ButtonBuilder().setCustomId('product:paused:' + item.id)
      .setStyle(ButtonStyle.Secondary).setLabel(item.duration_months + label).setDisabled(true);
    buttons.addComponents(setButtonEmoji(button, E, buttons.components.length ? 'cenar_ui27_stop' : 'cenar_ui27_lock'));
  }
  return { flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] }, components: [panel, buttons] };
}

export function buildPriceGroupPayload(guildId, group, products) {
  const E = createPriceBoardEmojiResolver(guildId);
  const international = isInternationalGuild(guildId);
  if (PAUSED_BOARDS[group.key] && products.length && products.every(isPaused)) {
    return buildPausedPanel(E, group, products, international);
  }
  if (international) group = translateCatalogGroup(group);
  if (guildId === STORE_FORUMS.guildId && group.key === 'decor_nitro'
    && products.every(item => Number(item.original_price) > 0 && Number(item.price) > 0)) {
    return buildNitroDecorPanel(E, group, products);
  }
  if (group.key === 'exitlag') return buildExitLagPanel(E, group, products, international);
  if (group.key === 'youtube_stable') return buildYouTubePanel(E, group, products, international);
  const groupArt = { decor_nitro: 'cenar_decor27_pink', decor_no_nitro: 'cenar_decor27_gold', services: 'cenar_code27_dev' }[group.key];
  const groupIcon = (groupArt && E(groupArt)) || E(group.titleSlot);
  const container = new ContainerBuilder().setAccentColor(group.accent || config.accentColorPrimary);
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent([
      `## ${groupIcon} ${group.title}`,
      `> ${E('status_info')} ${group.note}`,
      subtext(international ? `${products.length} options · Live prices` : `${products.length} lựa chọn · Giá hiển thị là giá bán hiện tại`),
    ].join('\n'))
  );
  container.addSeparatorComponents(
    new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small)
  );

  products.forEach((product, index) => {
    if (index > 0) {
      container.addSeparatorComponents(
        new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small)
      );
    }
    const slot = inferProductSlot(product);
    const productIcon = (groupArt && E(groupArt)) || E(slot) || groupIcon || E('order_product');
    const duration = getDurationText(product, international);
    const hasDiscount = Number(product.original_price) > Number(product.price) && Number(product.price) > 0;
    const price = Number(product.price) > 0
      ? (hasDiscount
        ? `~~${international ? formatInternationalPrice(product.original_price) : formatCurrency(product.original_price)}~~ → ${fmt.b(international ? formatInternationalPrice(product.price) : formatCurrency(product.price))}`
        : `\`${international ? formatInternationalPrice(product.price) : formatCurrency(product.price)}\``)
      : fmt.b(international ? 'Contact for quote' : 'Liên hệ báo giá');
    const trialEligibility = isNitroTrialProduct(product)
      ? getNitroTrialEligibility(international)
      : [];
    const fullDurationWarranty = hasFullDurationWarranty(product);
    const warrantyPolicy = String(product.warranty_policy || '').trim();
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent([
        `### ${productIcon} ${international ? translateProductName(product.name) : product.name}`,
        `> ${E('payment_money')} **${international ? 'Price' : 'Giá bán'}:** ${price}`,
        `> ${E('icon_duration')} **${international ? 'Duration' : 'Thời hạn'}:** \`${duration}\``,
        ...(trialEligibility.length ? [
          `> ${E('status_check')} **${international ? 'Eligibility' : 'Đối tượng áp dụng'}:**`,
          ...trialEligibility.map((item) => `> - ${item}`),
        ] : []),
        ...(fullDurationWarranty ? [
          `> ${E('warranty_shield')} **${international ? 'Warranty' : 'Bảo hành'}:** ${international ? 'Full coverage for the entire service period' : 'Full trong suốt thời gian sử dụng'}`,
        ] : warrantyPolicy ? [
          `> ${E('warranty_shield')} **${international ? 'Warranty' : 'Bảo hành'}:** ${international ? translateProductWarranty(warrantyPolicy) : warrantyPolicy}`,
        ] : []),
        ...([...GEMINI_PRO_ANTIGRAVITY_KEYS, 'claude-pro-1-month',
          'discord-nitro-boost-12-months-auto-renew-2-months'].includes(product.product_key) ? [
          `> ${E('status_info')} **${international ? 'Terms' : 'Điều kiện'}:** ${boardTerms(group, product, international)}`,
        ] : []),
      ].join('\n'))
    );
  });

  container.addSeparatorComponents(
    new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small)
  );
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      subtext(international
        ? `${E('icon_heart_purple')} Cenar Global · Select the exact package below to order`
        : `${E('icon_heart_purple')} Cenar Store · Chọn đúng tên gói trong menu để đặt hàng`)
    )
  );

  const options = products.slice(0, 25).map((product) => {
    const option = {
      label: String(international ? translateProductName(product.name) : product.name).slice(0, 100),
      description: `${Number(product.price) > 0 ? (international ? formatInternationalPrice(product.price) : formatCurrency(product.price)) : (international ? 'Contact us' : 'Liên hệ')} · ${getDurationText(product, international)}`.slice(0, 100),
      value: String(product.id),
    };
    const emoji = (groupArt && E.component(groupArt)) || E.component(inferProductSlot(product)) || E.component(group.titleSlot) || E.component('order_product');
    if (emoji) option.emoji = emoji;
    return option;
  });

  const select = new StringSelectMenuBuilder()
    .setCustomId('product:select')
    .setPlaceholder(`${international ? 'Select a product' : 'Chọn sản phẩm'} · ${group.title}`.slice(0, 150))
    .addOptions(options);

  const rows = [];
  if (guildId === STORE_FORUMS.guildId && group.key === 'creative_tools' && products.some(isCapcutProduct)) {
    rows.push(new ActionRowBuilder().addComponents(setButtonEmoji(
      new ButtonBuilder().setCustomId('capcut:price:edit').setLabel('Sửa Giá CapCut · Admin').setStyle(ButtonStyle.Secondary),
      E, 'icon_settings',
    )));
  }
  rows.push(new ActionRowBuilder().addComponents(select));

  return {
    components: [container, ...rows],
    flags: MessageFlags.IsComponentsV2,
    allowedMentions: { parse: [] },
  };
}

export function buildPriceBoardPayloads(guildId, guildConfig, products = getActiveProducts(guildId)) {
  const panels = groupPriceProducts(getPriceBoardProducts(products));
  return [
    buildPricePortalPayload(guildId, guildConfig, panels),
    ...panels.flatMap(({ group, items }) => buildPriceGroupPages(guildId, group, items)),
  ];
}

function isPricePayloadWithinLimits(payload) {
  let textLength = 0;
  let componentCount = 0;
  const visit = (component) => {
    componentCount += 1;
    textLength += typeof component.content === 'string' ? component.content.length : 0;
    for (const child of component.components || []) visit(child);
  };
  for (const component of payload.components) visit(component.toJSON());
  // Leave room below Discord's aggregate text and recursive component limits.
  return textLength <= 3800 && componentCount <= 38;
}

function buildPriceGroupPages(guildId, group, products) {
  const pages = [];
  let current = [];
  for (const product of products) {
    const candidate = [...current, product];
    if (current.length && (candidate.length > 25
      || !isPricePayloadWithinLimits(buildPriceGroupPayload(guildId, group, candidate)))) {
      pages.push(buildPriceGroupPayload(guildId, group, current));
      current = [product];
    } else {
      current = candidate;
    }
    if (!isPricePayloadWithinLimits(buildPriceGroupPayload(guildId, group, current))) {
      throw new Error(`Sản phẩm ${product.id} vượt giới hạn hiển thị bảng giá Discord.`);
    }
  }
  if (current.length) pages.push(buildPriceGroupPayload(guildId, group, current));
  return pages;
}

async function findPriceChannel(guild, guildConfig) {
  if (guild.id === STORE_FORUMS.guildId) {
    const forum = await guild.channels.fetch(STORE_FORUMS.priceForumId).catch(() => null);
    if (forum?.type === ChannelType.GuildForum) return forum;
  }
  const configuredId = guildConfig?.price_list_channel_id
    || (guild.id === PRIMARY_GUILD_ID ? PRIMARY_PRICE_CHANNEL_ID : null);
  if (configuredId) {
    const configured = await guild.channels.fetch(configuredId).catch(() => null);
    if (configured?.type === ChannelType.GuildForum || (configured?.isTextBased() && !configured.isThread())) return configured;
  }

  const sendableChannels = [...guild.channels.cache.values()].filter((channel) => (
    channel.isTextBased?.()
    && !channel.isThread?.()
    && typeof channel.send === 'function'
  ));
  const exactNames = new Set(['pricing', 'price-list', 'bang-gia', 'bảng-giá']);
  return sendableChannels.find((channel) => exactNames.has(channel.name))
    || sendableChannels.find((channel) => (
      channel.parent?.name === 'GLOBAL MARKETPLACE'
      && channel.name.includes('price')
    ))
    || null;
}

async function hasCurrentPriceBoard(channel, botId) {
  let before;
  for (let scanned = 0; scanned < 5000;) {
    const messages = await channel.messages.fetch({
      limit: Math.min(100, 5000 - scanned),
      ...(before ? { before } : {}),
    }).catch(() => null);
    if (!messages?.size) return false;
    if (messages.some((message) =>
      message.author.id === botId && JSON.stringify(message.toJSON()).includes(PRICE_BOARD_VERSION)
    )) return true;
    const values = [...messages.values()];
    scanned += values.length;
    before = values.at(-1)?.id;
    if (messages.size < 100) return false;
  }
  return false;
}

async function clearBotMessages(channel, botId, keepIds = new Set()) {
  const messages = await channel.messages.fetch({ limit: 100 }).catch(() => null);
  if (!messages) return 0;
  let deleted = 0;
  for (const message of messages.filter((item) =>
    item.author.id === botId && !keepIds.has(item.id)
  ).values()) {
    if (await message.delete().then(() => true).catch(() => false)) deleted++;
  }
  return deleted;
}

export async function publishPriceBoard(guild, { force = false, keepMessageIds = [] } = {}) {
  await guild.channels.fetch().catch(() => null);
  await guild.emojis.fetch().catch(() => null);
  const guildConfig = getGuildConfig(guild.id);
  const channel = await findPriceChannel(guild, guildConfig);
  if (!channel) return { guildId: guild.id, status: 'channel_not_found' };

  if (channel.type === ChannelType.GuildForum) {
    const posts = await listForumPosts(channel);
    // A paused group keeps its post, so the post must say it is paused.
    const products = getPriceBoardProducts(getActiveProducts(guild.id, { includePaused: true }));
    const entries = buildPriceForumEntries(guild.id, guildConfig, products);
    const sentMessageIds = [];
    for (const entry of entries) {
      const post = await upsertForumPost(channel, posts, entry);
      sentMessageIds.push(post.id);
    }
    return { guildId: guild.id, channelId: channel.id, status: 'published',
      sent: sentMessageIds.length, sentMessageIds, products: products.length, version: PRICE_BOARD_VERSION };
  }

  if (!force && await hasCurrentPriceBoard(channel, guild.client.user.id)) {
    return { guildId: guild.id, channelId: channel.id, status: 'current' };
  }

  const products = getPriceBoardProducts(getActiveProducts(guild.id));
  const payloads = buildPriceBoardPayloads(guild.id, guildConfig, products);
  const sentMessageIds = [];
  try {
    // Đăng đủ panel mới trước, chỉ xóa panel cũ sau khi tất cả đã thành công.
    // Nếu Discord từ chối một payload, rollback các tin mới và giữ nguyên bảng cũ.
    for (const payload of payloads) {
      const message = await channel.send(payload);
      sentMessageIds.push(message.id);
    }
  } catch (error) {
    for (const messageId of sentMessageIds) {
      await channel.messages.delete(messageId).catch(() => null);
    }
    throw error;
  }
  const deleted = await clearBotMessages(
    channel,
    guild.client.user.id,
    new Set([...sentMessageIds, ...keepMessageIds.map(String)]),
  );

  return {
    guildId: guild.id,
    channelId: channel.id,
    status: 'published',
    deleted,
    sent: sentMessageIds.length,
    sentMessageIds,
    products: products.length,
    version: PRICE_BOARD_VERSION,
  };
}

// Keep the approved migration notice for existing Family customers in forum
// previews. Amounts and menu IDs are always read from the active catalog.
function buildForumPages(guildId, group, items) {
  if (guildId !== STORE_FORUMS.guildId || group.key !== 'spotify' || items.every(isPaused)
    || items.length > 2 || !items.every(item => SPOTIFY_PRODUCTS.some(p =>
      p.product_key === item.product_key && p.name === item.name
      && p.duration_months === Number(item.duration_months) && p.activation_method === item.activation_method
      && Number(item.price) > 0 && !(Number(item.original_price) > Number(item.price))))) {
    return buildPriceGroupPages(guildId, group, items);
  }
  const E = createPriceBoardEmojiResolver(guildId);
  const panel = new ContainerBuilder().setAccentColor(group.accent);
  const text = content => panel.addTextDisplayComponents(new TextDisplayBuilder().setContent(content));
  const separator = (divider, spacing) => new SeparatorBuilder().setDivider(divider).setSpacing(spacing);
  text([
    `## ${E(group.titleSlot)} ${group.title}`,
    `> ${E('cenar_ui27_user')} Nâng cấp ngay trên **tài khoản chính chủ** của bạn.`,
    `> ${E('cenar_ui27_playlist')} Giữ nguyên playlist, không cần sao lưu hay chuyển tài khoản.`,
    `> ${E('cenar_ui27_music_refresh')} Shop gia hạn định kỳ. Gói cá nhân không phụ thuộc nhóm Family nên hạn chế gián đoạn khi nhóm thay đổi.`,
  ].join('\n'));
  const menu = new StringSelectMenuBuilder().setCustomId('product:select').setPlaceholder('Chọn thời hạn Spotify Individual');
  for (const product of [...items].sort((a, b) => a.duration_months - b.duration_months)) {
    const yearly = Number(product.duration_months) === 12;
    const price = Number(product.price).toLocaleString('vi-VN') + 'đ';
    const emoji = E.component(yearly ? 'cenar_ui27_sparkles' : 'cenar_ui27_play') || E.component(group.titleSlot);
    panel.addSeparatorComponents(separator(true, SeparatorSpacingSize.Large));
    text(`### ${E(yearly ? 'cenar_ui27_diamond' : 'cenar_ui27_clock')} ${product.duration_months} tháng  ·  **${price}**`);
    menu.addOptions({ label: product.name, value: String(product.id), description: price + ' · Tài khoản chính chủ',
      ...(emoji ? { emoji } : {}) });
  }
  panel.addSeparatorComponents(separator(true, SeparatorSpacingSize.Small));
  text(`${E('cenar_ui27_ticket_open')} **Đã mua Family trước đây?** Shop vẫn duy trì nhóm đang hoạt động. Nếu nhóm ngừng, gửi mã đơn trong ticket để shop tính thời gian Individual có thể quy đổi và trao đổi với bạn trước khi chuyển.`);
  return [{
    flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] },
    components: [panel, separator(false, SeparatorSpacingSize.Large), new ActionRowBuilder().addComponents(menu)],
  }];
}

export function buildPriceForumEntries(guildId, guildConfig, products = getActiveProducts(guildId)) {
  const groups = groupPriceProducts(getPriceBoardProducts(products));
  return [
    { key: 'portal', name: '00 · Bắt đầu mua hàng', tagName: 'Bắt đầu', payloads: [buildPricePortalPayload(guildId, guildConfig, groups)] },
    ...groups.map(({ group, items }) => ({
      key: group.key, name: `${String(group.post).padStart(2, '0')} · ${group.title}`,
      tagName: /nitro|boost|decor/.test(group.key) ? 'Discord'
        : /chatgpt|gemini|claude|adobe|creative/.test(group.key) ? 'AI & công việc'
          : /youtube|spotify|netflix|streaming/.test(group.key) ? 'Giải trí' : 'Dịch vụ',
      payloads: buildForumPages(guildId, group, items),
    })),
  ];
}

export async function refreshBoostPriceForumPost(guild) {
  const channel = await findPriceChannel(guild, getGuildConfig(guild.id));
  if (channel?.type !== ChannelType.GuildForum) throw new Error('Không tìm thấy forum bảng giá.');
  const posts = await listForumPosts(channel);
  const entry = buildPriceForumEntries(guild.id, getGuildConfig(guild.id)).find(item => item.key === 'server_boost');
  if (!entry) throw new Error('Không tìm thấy gói Boost trong catalog.');
  return upsertForumPost(channel, posts, entry);
}

export async function refreshCapcutPriceForumPost(guild) {
  if (guild?.id !== STORE_FORUMS.guildId) throw new Error('Chỉ cập nhật bảng giá Cenar Store.');
  const channel = await findPriceChannel(guild, getGuildConfig(guild.id));
  if (channel?.type !== ChannelType.GuildForum) throw new Error('Không tìm thấy forum bảng giá.');
  const posts = await listForumPosts(channel);
  const entry = buildPriceForumEntries(guild.id, getGuildConfig(guild.id)).find(item => item.key === 'creative_tools');
  if (!entry || ![...posts.values()].some(post => post.name === entry.name && post.ownerId === guild.client.user.id)) {
    throw new Error('Không tìm thấy bài CapCut hiện có; dùng /product sync để đồng bộ.');
  }
  return upsertForumPost(channel, posts, entry);
}

export async function autoSetupPriceBoard(client, { force = false, targetGuildId = null, automatic = true } = {}) {
  if (automatic && AUTOMATIC_PRICE_BOARD_PAUSED) {
    const guildIds = targetGuildId ? [String(targetGuildId)] : [];
    for (const guildId of guildIds) publicationStates.set(guildId, {
      status: 'paused', version: PRICE_BOARD_VERSION, finishedAt: new Date().toISOString(), reason: 'owner_request',
    });
    return guildIds.map((guildId) => ({ guildId, status: 'paused', reason: 'owner_request' }));
  }
  const results = [];
  for (const guild of client.guilds.cache.values()) {
    if (targetGuildId && guild.id !== targetGuildId) continue;
    publicationStates.set(guild.id, { status: 'in_progress', version: PRICE_BOARD_VERSION, startedAt: new Date().toISOString() });
    try {
      const result = await publishPriceBoard(guild, { force });
      publicationStates.set(guild.id, { status: result.status, version: PRICE_BOARD_VERSION, finishedAt: new Date().toISOString() });
      results.push(result);
      console.log('[PRICE BOARD]', JSON.stringify(result));
    } catch (error) {
      const code = String(error.code || 'PUBLISH_FAILED');
      publicationStates.set(guild.id, {
        status: 'failed', version: PRICE_BOARD_VERSION, finishedAt: new Date().toISOString(),
        errorCode: /^[A-Z0-9_]{1,60}$/.test(code) ? code : 'PUBLISH_FAILED',
      });
      console.error(`[PRICE BOARD] Lỗi guild ${guild.id}:`, error);
      results.push({ guildId: guild.id, status: 'error', error: error.message });
    }
  }
  return results;
}

export const priceBoardInternals = { findPriceChannel };
