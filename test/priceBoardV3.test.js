import { translateProductDescription } from '../src/utils/internationalCatalog.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Collection, MessageFlags } from 'discord.js';
import { CORE_UI_EMOJI_ASSETS } from '../src/config/coreEmojiPack2026.js';
import { DEFAULT_PRODUCT_CATALOG, initDatabase } from '../src/database/db.js';
import { config } from '../src/config.js';
import { findCatalogProductForOrder, getActiveProducts } from '../src/services/productCatalogService.js';
import { classifyProduct } from '../src/utils/serviceDetection.js';
import { buildTicketWelcomeV2 } from '../src/utils/embeds.js';
import { rankCatalogProducts } from '../src/services/aiCommerceUnderstandingService.js';
import {
  PRICE_BOARD_VERSION,
  PRICE_GROUPS,
  buildPriceForumEntries,
  buildPriceBoardPayloads,
  buildPricePortalPayload,
  getPriceBoardProducts,
  groupPriceProducts,
} from '../src/services/autoSetupPriceBoardService.js';
import { buildPriceAnnouncementContent } from '../src/commands/thong-bao-bang-gia.js';
import {
  AI_CREATIVE_PRICING_UPDATE,
  buildAiCreativePricingAnnouncement,
} from '../src/campaigns/aiCreativePricingUpdate2026.js';

const GUILD_ID = '1282637033340403754';
const NATIVE_EMOJI = /[\u{1F000}-\u{1FAFF}\u2600-\u27BF]/u;
const RAW_EMOJI_NAME = /(^|[^<a]):[a-zA-Z0-9_]+:/;
const previousClient = global.discordClient;
const liveNames = [...CORE_UI_EMOJI_ASSETS.map((asset) => asset.name),
  'cenar_spotify', 'cenar_price_chatgpt', 'cenar_price_nitro', 'cenar_boost',
  'cenar_gemini', 'cenar_claude', 'cenar_adobe', 'cenar_capcut', 'cenar_office',
  'cenar_decor27_pink', 'cenar_decor27_gold', 'cenar_code27_dev', 'cenar_youtube', 'cenar_netflix', 'cenar_gearup', 'cenar_locket', 'cenar_discord'];
const liveInventory = new Collection(liveNames.map((name, index) => {
  const id = String(1550000000000000200n + BigInt(index));
  return [id, { id, name, animated: false }];
}));

beforeAll(() => {
  initDatabase();
  // Discord inventory is part of the publication contract: arbitrary static
  // snowflakes are not a valid source of artwork after deletion or renaming.
  global.discordClient = {
    guilds: { cache: new Collection([[GUILD_ID, { id: GUILD_ID, emojis: { cache: liveInventory } }]]) },
    application: { emojis: { cache: liveInventory } },
  };
});
afterAll(() => { global.discordClient = previousClient; });

function serialize(payload) {
  return JSON.stringify({
    ...payload,
    components: payload.components.map((component) => component.toJSON()),
  });
}

function collectTextContent(payload) {
  return payload.components
    .flatMap((component) => component.toJSON().components || [])
    .filter((component) => component.type === 10)
    .map((component) => component.content)
    .join('\n');
}

describe('Cenar price board V3', () => {
  it('keeps three distinct ExitLag packages with full warranty and manual activation by unused Gmail address', () => {
    const products = getActiveProducts(GUILD_ID);
    const plans = products.filter(p => p.service_type === 'exitlag');
    expect(plans.map(p => [p.product_key,p.duration_months,p.price])).toEqual([
      ['exitlag-1-month',1,160000], ['exitlag-12-months',12,650000], ['exitlag-12-months-group',12,560000],
    ]);
    for (const plan of plans) {
      expect(plan).toMatchObject({activation_method:'OWN_ACCOUNT', login_required:0, username_required:0});
      expect(plan.warranty_policy).toBe(`Bảo hành trọn ${plan.duration_months} tháng`);
      expect(plan.description).toContain('địa chỉ Gmail chưa từng đăng ký ExitLag');
      expect(classifyProduct(plan.name).serviceType).toBe('exitlag');
      expect(findCatalogProductForOrder(GUILD_ID,plan.name)?.id).toBe(plan.id);
      const ticket = buildTicketWelcomeV2('T','12345','ORDER',null,plan.name,GUILD_ID);
      const text = collectTextContent({components:[ticket.container]});
      expect(text).toContain('Gmail chưa từng đăng ký ExitLag');
      expect(text).toContain('Không gửi mật khẩu hay mã OTP');
      expect(text.includes('đủ 5 người')).toBe(plan.price === 560000);
    }
    expect(plans[0].description).toContain('Có liền');
    expect(plans[1].description).toContain('Thường có liền');
    expect(plans[2].description).toMatch(/đủ 5 người.*4–5 ngày.*1 tuần/);
    const result = rankCatalogProducts(products,{content:'Exit Lag 12 tháng'});
    expect(result.products.map(p => p.price).sort()).toEqual([560000,650000]);
    expect(result.confidentProduct).toBeNull();
  });

  it('preserves existing forum numbering and links each ExitLag choice to its own live SKU without pings', () => {
    const products = getActiveProducts(GUILD_ID);
    const entries = buildPriceForumEntries(GUILD_ID,{},products);
    const old = buildPriceForumEntries(GUILD_ID,{},products.filter(p=>p.service_type !== 'exitlag'));
    expect(entries.slice(0,-1).map(e=>e.name)).toEqual(old.map(e=>e.name));
    const entry = entries.at(-1);
    expect(entry.key).toBe('exitlag');
    expect(entry.payloads).toHaveLength(1);
    const [panel] = entry.payloads;
    expect(panel.allowedMentions).toEqual({parse:[]});
    const text = collectTextContent(panel);
    expect(text).toMatch(/160\.000đ.*\n.*Có liền/);
    expect(text).toMatch(/650\.000đ.*\n.*Thường có liền/);
    expect(text).toMatch(/560\.000đ.*\n.*đủ 5 người.*4–5 ngày.*1 tuần/);
    expect(text).toContain('Bảo hành trọn thời hạn');
    expect(text).toContain('Gmail chưa từng đăng ký ExitLag');
    const menu = panel.components.at(-1).toJSON().components[0];
    expect(menu.custom_id).toBe('product:select');
    expect(menu.options.map(o=>o.value)).toEqual(products.filter(p=>p.service_type==='exitlag').map(p=>String(p.id)));
    expect(menu.options.map(o=>o.description.split(' · ')[0])).toEqual(['160.000đ','650.000đ','560.000đ']);
  });

  it('uses the distinct live custom artwork for Decor and development headings, cards and selectors', () => {
    const payloads = buildPriceBoardPayloads(GUILD_ID, {}, getActiveProducts(GUILD_ID)).map(serialize);
    for (const [title, name] of [['Decor & Nameplate', 'cenar_decor27_pink'], ['Tài Khoản Chưa Có Nitro', 'cenar_decor27_gold'], ['Bot, Website & Setup Discord', 'cenar_code27_dev']]) {
      const board = payloads.find(json => json.includes(title));
      expect(board).toContain(name);
      expect(board.replace(/<a?:[a-zA-Z0-9_]+:\d+>/g, '')).not.toMatch(NATIVE_EMOJI);
      const parsed = JSON.parse(board);
      const selector = parsed.components.find(c => c.type === 1 && c.components[0]?.type === 3)?.components[0];
      if (title === 'Decor & Nameplate') {
        expect(selector.options).toHaveLength(11);
        expect(selector.options.every(o => o.emoji?.id)).toBe(true);
        expect(new Set(selector.options.map(o => o.emoji.id)).size).toBe(11);
      } else {
        expect(selector.options.every(o => o.emoji?.name === name)).toBe(true);
      }
    }
  });
  it('assigns every active product to exactly one clear category', () => {
    const products = getActiveProducts(GUILD_ID);
    const panels = groupPriceProducts(products);
    const groupedIds = panels.flatMap((panel) => panel.items.map((product) => product.id));

    expect(new Set(groupedIds).size).toBe(products.length);
    expect(groupedIds).toHaveLength(products.length);
    expect(panels.find((panel) => panel.group.key === 'chatgpt')?.items.length).toBeGreaterThan(0);
    expect(panels.find((panel) => panel.group.key === 'gemini')?.items.length).toBeGreaterThan(0);
    expect(panels.find((panel) => panel.group.key === 'adobe')?.items.length).toBeGreaterThan(0);
    expect(panels.find((panel) => panel.group.key === 'youtube_stable')?.items).toHaveLength(10);
    expect(panels.some((panel) => panel.group.key === 'youtube_family_switch')).toBe(false);
    expect(panels.find((panel) => panel.group.key === 'spotify')?.items).toHaveLength(2);
    expect(panels.find((panel) => panel.group.key === 'server_boost')?.items).toHaveLength(1);
    expect(panels.find((panel) => panel.group.key === 'netflix')?.items).toHaveLength(1);
    expect(panels.some((panel) => panel.group.key === 'other')).toBe(false);
  });

  it('sells the 6- and 13-month Spotify Family plans on the existing post', () => {
    const products = getActiveProducts(GUILD_ID).filter(p => p.service_type === 'spotify')
      .sort((a, b) => a.duration_months - b.duration_months);
    expect(products).toMatchObject([['spotify-premium-family-6-months', 6, 270000, 0], ['spotify-premium-13-months', 13, 380000, 1]].map(([product_key, months, price, is_featured]) => ({
      product_key, name: `Spotify Premium ${months} Tháng (Family riêng theo quốc gia)`,
      duration_months: months, price, ctv_price: null, warranty_policy: `Full ${months} tháng`,
      original_price: 0, activation_method: 'OWN_ACCOUNT', is_featured, emoji: 'brand_spotify',
    })));
    // Same description, apart from the length of the pack.
    expect(products[0].description).toBe(products[1].description.replace('13 tháng', '6 tháng'));
    expect(products[0].description).toContain('Nếu mất Premium trong 6 tháng, shop thêm lại');
    expect(translateProductDescription(products[0].description)).toContain('during the 6 months');
    expect(translateProductDescription(products[1].description)).toContain('during the 13 months');
    const entry = buildPriceForumEntries(GUILD_ID, {}, products).find(p => p.key === 'spotify');
    expect(entry.name).toBe('12 · Spotify Premium');
    const english = buildPriceForumEntries('1070676180103086132', {}, products).find(p => p.key === 'spotify');
    expect(serialize(english.payloads[0])).toContain('The shop does not need your password.');
    expect(serialize(english.payloads[0])).not.toMatch(/Tháng|quốc gia|Individual/);
    const text = serialize(entry.payloads[0]);
    for (const phrase of ['270.000đ', '380.000đ', 'trong thời hạn gói', 'product:select', 'Shop không cần mật khẩu.', '1–2 tài khoản', 'sống cùng địa chỉ',
      'Shop có công cụ sao lưu playlist', 'Đơn cũ vẫn được hỗ trợ']) expect(text).toContain(phrase);
    expect(text).not.toMatch(/Individual|gia hạn định kỳ/);
    expect(entry.payloads[0].components.at(-1).toJSON().components[0].options)
      .toMatchObject(products.map(product => ({ value: String(product.id), label: product.name })));
  });

  it('keeps the post numbers and shows disabled buttons when Spotify is paused', () => {
    const services = config.pausedCatalogServices;
    config.pausedCatalogServices = ['spotify'];
    try {
      const visible = buildPriceForumEntries(GUILD_ID, {}, getActiveProducts(GUILD_ID));
      const all = buildPriceForumEntries(GUILD_ID, {}, getActiveProducts(GUILD_ID, { includePaused: true }));
      expect(visible.map(p => p.name)).toEqual(all.filter(p => p.key !== 'spotify').map(p => p.name));
      expect(all.slice(-5).map(p => p.name.slice(0, 2))).toEqual(['13', '14', '15', '16', '17']);
      const numbers = PRICE_GROUPS.map(group => group.post);
      expect(new Set(numbers).size).toBe(PRICE_GROUPS.length);
      expect(numbers).not.toContain(18);
      const [closed] = all.find(entry => entry.key === 'spotify').payloads;
      expect(serialize(closed)).toContain('Tạm ngưng nhận đơn mới');
      expect(serialize(closed)).toContain('Đơn cũ vẫn được hỗ trợ');
      expect(serialize(closed)).not.toMatch(/[23][78]0\.000|product:select/);
      expect(closed.components.at(-1).toJSON().components).toMatchObject([
        { label: '6 tháng · Tạm ngưng bán', disabled: true, custom_id: expect.stringMatching(/^product:paused:\d+$/) },
        { label: '13 tháng · Tạm ngưng bán', disabled: true, custom_id: expect.stringMatching(/^product:paused:\d+$/) },
      ]);
    } finally { config.pausedCatalogServices = services; }
  });

  it('counts only products on sale and shows the Noel sale just while it runs', () => {
    const panels = groupPriceProducts(getActiveProducts(GUILD_ID, { includePaused: true }));
    const start = day => serialize(buildPricePortalPayload(GUILD_ID, {}, panels, Date.parse(day)));
    const during = start('2026-12-27T12:00:00+07:00');
    const onSale = getPriceBoardProducts(getActiveProducts(GUILD_ID)).filter(p => !/gemini/i.test(p.name)).length;
    expect(during).toContain(`${panels.length - 1} danh mục · ${onSale} sản phẩm đang mở bán`);
    expect(during).toContain('Noel cùng Cenar · 01/12/2026 – 01/01/2027');
    expect(during).not.toMatch(/Cenar Studio|Bàn Làm Việc/);
    expect(start('2027-01-01T23:59:00+07:00')).toContain('Xem giá Noel');
    expect(start('2027-01-02T00:00:00+07:00')).not.toMatch(/Noel/);
  });

  it('hides legacy Spotify plans while keeping the Family offer', () => {
    const products = [
      ...getActiveProducts(GUILD_ID),
      {
        id: 'legacy-spotify-slot',
        product_key: '5-slot-spotify',
        name: '5 Slot Spotify',
        price: 290000,
        duration_months: 1,
        service_type: 'other',
        emoji: 'brand_spotify',
      },
      {
        id: 'unknown-product',
        product_key: 'unknown-product',
        name: 'Sản Phẩm Chưa Phân Loại',
        price: 10000,
        duration_months: 1,
        service_type: 'other',
        emoji: 'order_product',
      },
    ];
    const publicProducts = getPriceBoardProducts(products);
    const spotify = publicProducts.filter((product) => String(product.product_key || '').startsWith('spotify-premium-'));
    const serialized = buildPriceBoardPayloads(GUILD_ID, {}, products).map(serialize).join('\n');

    expect(spotify.map(product => product.product_key).sort()).toEqual(['spotify-premium-13-months', 'spotify-premium-family-6-months']);
    expect(serialized).not.toContain('Spotify Premium Individual');
    expect(serialized).not.toContain('Spotify Premium Add Family');
    expect(serialized).toContain('Spotify Premium 6 Tháng');
    expect(serialized).toContain('Spotify Premium 13 Tháng');
    expect(serialized).not.toContain('5 Slot Spotify');
    expect(serialized).not.toContain('Sản Phẩm Khác');
    expect(publicProducts.map((product) => product.name)).not.toContain('Sản Phẩm Chưa Phân Loại');
  });

  it('publishes the four new store-development services from one shared catalog', () => {
    const products = getActiveProducts(GUILD_ID);
    const servicePanel = groupPriceProducts(products)
      .find((panel) => panel.group.key === 'services');
    const serviceKeys = servicePanel?.items.map((product) => product.product_key) || [];
    const serialized = buildPriceBoardPayloads(GUILD_ID, {}, products).map(serialize).join('\n');

    expect(serviceKeys).toEqual([
      'discord-store-launch-hosting-3-months',
      'discord-store-automation-pro',
      'discord-store-fullstack-website',
      'discord-bot-rescue-ui',
    ]);
    expect(serialized).toContain('Setup Discord Store + Bot Custom + Hosting 3 Tháng');
    expect(serialized).toContain('Bot Booking / Bảng Giá / Store Custom');
    expect(serialized).toContain('Discord Store + Bot Custom + Website Đồng Bộ');
    expect(serialized).toContain('Fix Bot Lỗi & Nâng Cấp Giao Diện');
    expect(serialized).toContain('500.000');
    expect(serialized).toContain('750.000');
    expect(serialized).toContain('1.000.000');
    expect(serialized).toContain('hosting bot 3 tháng đầu');
  });

  it('builds custom-emoji-only Components V2 panels with product selectors', () => {
    const products = getActiveProducts(GUILD_ID);
    const payloads = buildPriceBoardPayloads(GUILD_ID, {
      ticket_panel_channel_id: '1514607020098191393',
    }, products);
    const allJson = payloads.map(serialize).join('\n');

    expect(payloads.length).toBeGreaterThan(10);
    expect(payloads.every((payload) => payload.flags & MessageFlags.IsComponentsV2)).toBe(true);
    expect(allJson).toContain(PRICE_BOARD_VERSION);
    expect(allJson).toContain('cenar_price_chatgpt');
    expect(allJson).toContain('cenar_price_nitro');
    expect(allJson).toContain('cenar_ui27_');
    expect(allJson).not.toMatch(NATIVE_EMOJI);
    const visibleText = payloads
      .map(collectTextContent)
      .join('\n')
      .replace(/<a?:[A-Za-z0-9_]+:\d+>/g, '');
    expect(visibleText).not.toMatch(RAW_EMOJI_NAME);
    expect(allJson).toContain('https://cenarstore.xyz');
    expect(allJson).not.toContain('Cenar Studio');
    expect(allJson).not.toContain('PUBG Trend Sale');
    expect(allJson).not.toContain('<#1515008584549797979>');

    for (const payload of payloads.slice(1)) {
      const row = payload.components.at(-1).toJSON();
      if (row.components[0].custom_id?.startsWith('product:paused:')) {
        expect(row.components.every(button => button.disabled && liveInventory.has(button.emoji?.id))).toBe(true);
        continue;
      }
      expect(row.components[0].type).toBe(3);
      expect(row.components[0].options.length).toBeGreaterThan(0);
      expect(row.components[0].options.every((option) => option.emoji?.id)).toBe(true);
      expect(row.components[0].options.every((option) => liveInventory.has(option.emoji.id))).toBe(true);
    }
  });

  it('shows the seven-day CapCut product with its real duration', () => {
    const payloads = buildPriceBoardPayloads(GUILD_ID, {}, getActiveProducts(GUILD_ID));
    const creativePayload = payloads.map(serialize).find((json) => json.includes('CapCut Pro & Office 365'));
    expect(creativePayload).toContain('CapCut Pro 7 Ngày');
    expect(creativePayload).toContain('7 ngày');
  });

  it('publishes the 115k 2-month Nitro and the 100k returning-customer renewal', () => {
    const nitroSeedProducts = DEFAULT_PRODUCT_CATALOG
      .filter((product) => product.name.startsWith('Discord Nitro Boost 2 Tháng'));
    const main = nitroSeedProducts.find((product) => product.name.includes('20–30 Phút'));
    const renewal = nitroSeedProducts.find((product) => product.name.includes('Gia Hạn Khách Cũ'));
    expect(nitroSeedProducts).toHaveLength(2);
    expect(main?.price).toBe(115000);
    expect(renewal?.price).toBe(100000);
    expect(nitroSeedProducts.some((product) => product.name.includes('Mail Bao Sống'))).toBe(false);

    const products = [
      ...getActiveProducts(GUILD_ID).filter((product) => !product.name.startsWith('Discord Nitro Boost 2 Tháng')),
      ...nitroSeedProducts.map((product, index) => ({ ...product, id: `nitro-seed-${index + 1}` })),
    ];
    const nitroPayload = buildPriceBoardPayloads(GUILD_ID, {}, products)
      .map(serialize)
      .find((json) => json.includes('Discord Nitro'));
    expect(nitroPayload).toContain('20–30 Phút');
    expect(nitroPayload).toContain('Gia Hạn Khách Cũ');
    expect(nitroPayload).toContain('115.000');
    expect(nitroPayload).toContain('100.000');
    expect(nitroPayload).not.toContain('136.000');

    const nitroPanel = buildPriceBoardPayloads(GUILD_ID, {}, products)
      .map((payload) => payload.components[0].toJSON())
      .find((container) => JSON.stringify(container).includes('Discord Nitro'));
    const keepMailBlock = nitroPanel.components.find((component) => (
      component.type === 10 && component.content.includes('20–30 Phút')
    ));
    expect(keepMailBlock.content).toContain('**Thời hạn:** `2 tháng`');
    expect(keepMailBlock.content).not.toContain('**Thời hạn:** `7 ngày`');

    const announcement = buildPriceAnnouncementContent(GUILD_ID, nitroSeedProducts);
    expect(announcement).toContain('115.000');
    expect(announcement).toContain('100.000');
    expect(announcement).not.toContain('99k');
  });

  it('shows the complete eligibility for the first-offer Nitro Trial 3-month package', () => {
    const trial = getActiveProducts(GUILD_ID).find(p => p.product_key === 'discord-nitro-boost-trial-3-months-first-offer');
    expect(trial).toMatchObject({ price: 64000, duration_months: 3, is_active: 1 });
    expect(trial.description).toContain('chưa từng sử dụng Nitro');
    expect(trial.description).toContain('trên 1 tháng');

    const products = [
      ...getActiveProducts(GUILD_ID).filter((product) => !/nitro.*(?:trial|trail)/i.test(product.name)),
      { ...trial, id: 'nitro-trial-seed' },
    ];
    const nitroPayload = buildPriceBoardPayloads(GUILD_ID, {}, products)
      .map(serialize)
      .find((json) => json.includes('Discord Nitro'));
    expect(nitroPayload).toContain('Đối tượng áp dụng');
    expect(nitroPayload).toContain('Tài khoản được tạo trên 1 tháng và chưa từng sử dụng Nitro.');
    expect(nitroPayload).not.toContain('12 tháng liên tục');

    const announcement = buildPriceAnnouncementContent(GUILD_ID, products);
    expect(announcement).toContain('Nitro Trial 3 Tháng · Ưu Đãi Lần Đầu');
    expect(announcement).toContain('64.000');
    expect(announcement).not.toContain('12 tháng liên tục');
  });

  it('offers the 650k annual Nitro package with its two-month cycle and full annual duration', () => {
    const products = getActiveProducts(GUILD_ID);
    const renewal = products.find(product => product.product_key === 'discord-nitro-boost-12-months-auto-renew-2-months');
    expect(renewal).toMatchObject({ price: 650000, duration_months: 12, is_active: 1 });
    const nitro = buildPriceBoardPayloads(GUILD_ID, {}, products)
      .find(payload => collectTextContent(payload).includes(renewal.name));
    const block = nitro.components[0].toJSON().components.find(component => component.type === 10 && component.content.includes(renewal.name));
    expect(block.content).toContain('650.000');
    expect(block.content).toContain('**Thời hạn:** `12 tháng`');
    expect(block.content).toContain('Gia Hạn Tự Động 2 Tháng/Lần');
    expect(block.content).toContain(renewal.description);
    const selector = nitro.components.map(component => component.toJSON())
      .find(component => component.type === 1 && component.components[0]?.custom_id === 'product:select').components[0];
    expect(selector.options).toContainEqual(expect.objectContaining({ value: String(renewal.id) }));
    expect(products.find(product => product.product_key === 'discord-nitro-boost-1-nam-login').price).toBe(850000);
  });

  it('publishes the owner-priced 65k Netflix Premium 4K Private and retires the 35k product', () => {
    const netflixSlot = DEFAULT_PRODUCT_CATALOG.find((product) => (
      product.product_key === 'netflix-extra-1-month-renewable'
    ));
    expect(netflixSlot?.price).toBe(65000);
    expect(netflixSlot?.name).toContain('Netflix Premium 4K');
    expect(netflixSlot?.name).toContain('Profile Private');
    expect(netflixSlot?.description).toContain('Có hàng liền');
    expect(netflixSlot?.description).toContain('hỗ trợ gia hạn tiếp');
    expect(DEFAULT_PRODUCT_CATALOG.some((product) => (
      product.product_key === 'netflix-premium-1-month-non-renewable'
    ))).toBe(false);

    const products = getActiveProducts(GUILD_ID);
    const activeNetflix = products.filter((product) => /netflix/i.test(product.name));
    expect(activeNetflix).toHaveLength(1);
    expect(activeNetflix[0].price).toBe(65000);

    const netflixPanel = buildPriceBoardPayloads(GUILD_ID, {}, products)
      .map((payload) => serialize(payload))
      .find((json) => json.includes('Netflix Premium · 4K Private'));
    expect(netflixPanel).toContain('Netflix Premium 4K');
    expect(netflixPanel).toContain('65.000');
    expect(netflixPanel).not.toContain('35.000');
    expect(netflixPanel).toContain('Hỗ trợ gia hạn tiếp');

    const announcement = buildPriceAnnouncementContent(GUILD_ID, products);
    expect(announcement).toContain('Netflix Premium 4K · Profile Private (1 Tháng)');
    expect(announcement).toContain('65.000');
    expect(announcement).not.toContain('35.000');
    expect(announcement).toContain('Hỗ trợ gia hạn tiếp');
  });

  it('synchronizes only the three-month 14-Boost offer', () => {
    const products = getActiveProducts(GUILD_ID);
    const boostProducts = products.filter((product) => /server boost/i.test(product.name));
    expect(boostProducts.map((product) => [product.product_key, product.price])).toEqual([
      ['discord-server-boost-14-3-months', 320000],
    ]);

    const panel = buildPriceBoardPayloads(GUILD_ID, {}, products)
      .map(serialize)
      .find((json) => json.includes('Discord Server Boost') && json.includes('product:select'));
    expect(panel).not.toContain('1 Tháng');
    expect(panel).not.toContain('120.000');
    expect(panel).toContain('3 Tháng');
    expect(panel).toContain('320.000');
    expect(panel).toContain('Admin có thể cập nhật theo thị trường');
    expect(panel).not.toContain('Level 2');
  });

  it('keeps each YouTube support tier and duration tied to its own live product and price', () => {
    const products = getActiveProducts(GUILD_ID);
    const youtube = products.filter(product => /youtube premium/i.test(product.name));
    expect(youtube).toHaveLength(10);
    const entries = buildPriceForumEntries(GUILD_ID, {}, [...products, {
      ...youtube[0], id: 9999, product_key: 'youtube-premium-continuous-6-months',
    }]);
    const entry = entries.find(item => item.key === 'youtube_stable');
    expect(entry.name).toContain('YouTube Premium · Tiết kiệm & Ưu tiên');
    expect(entry.payloads).toHaveLength(1);
    const [panel] = entry.payloads;
    expect(panel.allowedMentions).toEqual({ parse: [] });
    const text = collectTextContent(panel);
    expect(text).toContain('chưa từng xử lý lỗi');
    expect(text).toContain('hỗ trợ thêm lại trong ngày');
    expect(text).toContain('cùng địa chỉ');
    expect(text).toContain('Gmail phải chưa từng vào nhóm gia đình nào, trừ nhóm của shop');
    expect(text).toContain('gia hạn trong vòng 3 ngày');
    expect(new Set(panel.components.at(-1).toJSON().components[0].options.map(option => option.emoji?.id ?? option.value)).size).toBe(10);
    expect(text).not.toContain('Ổn Định Cao');
    const menu = panel.components.at(-1).toJSON().components[0];
    expect(menu.custom_id).toBe('product:select');
    const plans = [
      ['standard', 3, 100000], ['standard', 6, 200000], ['standard', 12, 390000],
      ['priority', 3, 190000], ['priority', 6, 350000], ['priority', 12, 740000],
      ['renewal', 1, 35000], ['renewal', 3, 130000], ['renewal', 6, 250000], ['renewal', 12, 390000],
    ];
    expect(menu.options).toHaveLength(plans.length);
    menu.options.forEach((option, i) => {
      const [tier, months, amount] = plans[i];
      const price = amount.toLocaleString('vi-VN') + 'đ';
      const item = youtube.find(product => product.id === Number(option.value));
      expect(item).toMatchObject({ product_key: `youtube-premium-${tier}-${months}-month${months > 1 ? 's' : ''}`,
        price: amount, duration_months: months, name: option.label });
      expect(option.description).toContain(price);
      expect(text).toContain(price);
    });
    expect(JSON.stringify(entries)).not.toContain('"value":"9999"');
  });

  it('publishes the four ChatGPT and five Adobe offers at current prices', () => {
    const products = getActiveProducts(GUILD_ID);
    const chatgptProducts = products.filter((product) => /chat\s*gpt/i.test(product.name));
    const adobeProducts = products.filter((product) => /adobe/i.test(product.name));

    expect(chatgptProducts).toHaveLength(4);
    expect(chatgptProducts.map((product) => product.price).sort((a, b) => a - b))
      .toEqual([530000, 2650000, 4500000, 12800000]);
    expect(adobeProducts).toHaveLength(5);
    expect(adobeProducts.map((product) => [
      product.product_key,
      product.price,
      product.duration_months,
    ])).toEqual(expect.arrayContaining([
      [AI_CREATIVE_PRICING_UPDATE.productKeys.adobeNoCredits1Month, 140000, 1],
      [AI_CREATIVE_PRICING_UPDATE.productKeys.adobe1000Credits1Month, 170000, 1],
      [AI_CREATIVE_PRICING_UPDATE.productKeys.adobeNoCredits12Months, 950000, 12],
      [AI_CREATIVE_PRICING_UPDATE.productKeys.adobe4000Credits4Months, 1400000, 4],
      [AI_CREATIVE_PRICING_UPDATE.productKeys.adobe4000Credits12Months, 3800000, 12],
    ]));
    expect(adobeProducts.every((product) => product.activation_method === 'ACCOUNT')).toBe(true);
    expect(adobeProducts.every((product) => String(product.warranty_policy).startsWith('Full '))).toBe(true);
    const adobe4000CreditProducts = adobeProducts.filter((product) => product.quota_value === 4000);
    expect(adobe4000CreditProducts).toHaveLength(2);
    expect(adobe4000CreditProducts.every((product) => product.quota_unit === 'AI_CREDITS_MONTHLY')).toBe(true);
    expect(adobe4000CreditProducts.every((product) => /reset mỗi tháng/i.test(product.description))).toBe(true);

    const payloadJson = buildPriceBoardPayloads(GUILD_ID, {}, products).map(serialize).join('\n');
    expect(payloadJson).toContain('ChatGPT Plus & Pro');
    expect(payloadJson).toContain('530.000');
    for (const price of ['140.000', '170.000', '950.000', '1.400.000', '3.800.000']) {
      expect(payloadJson).toContain(price);
    }
    expect(payloadJson).toContain('5 lựa chọn');
    expect(payloadJson).toContain('4.000 AI Credits/Tháng');
    expect(payloadJson).toContain('reset credits mỗi tháng');
    expect(payloadJson).toContain('cấp sẵn tài khoản');
    expect(payloadJson).toContain('Full trong suốt thời gian sử dụng');
    expect(payloadJson).not.toContain('Adobe Creative Cloud Trial');
    expect(payloadJson).not.toContain('Adobe Creative Cloud All Apps (2 Tháng');

    expect(() => buildAiCreativePricingAnnouncement(GUILD_ID, products)).toThrow('Thiếu sản phẩm đang mở bán');
  });

  it('preserves Gemini terms for existing orders and disables both sales buttons', () => {
    const products = getActiveProducts(GUILD_ID);
    const claudePro = products.find((product) => (
      product.product_key === AI_CREATIVE_PRICING_UPDATE.productKeys.claudePro
    ));
    const geminiProducts = products.filter((product) => /gemini/i.test(product.name));

    expect(claudePro?.price).toBe(550000);
    expect(claudePro?.original_price).toBe(0);
    expect(geminiProducts.map((product) => [product.product_key, product.price, product.warranty_policy])).toEqual([
      ['gemini-pro-antigravity-3-months-full-warranty', 150000, 'Full 3 tháng'],
      ['gemini-pro-antigravity-6-months-full-warranty', 280000, 'Full 6 tháng'],
    ]);

    const payloadJson = buildPriceBoardPayloads(GUILD_ID, {}, products).map(serialize).join('\n');
    expect(payloadJson).toContain('530.000');
    const panels = buildPriceBoardPayloads(GUILD_ID, {}, geminiProducts);
    const board = serialize(panels.at(-1));
    expect(board).not.toMatch(/150\.000|280\.000|product:select/);
    expect(board).toContain('Tạm ngưng nhận đơn mới');
    const buttons = panels.at(-1).components.at(-1).toJSON().components;
    expect(buttons).toHaveLength(2);
    for (const product of geminiProducts) {
      expect(buttons).toContainEqual(expect.objectContaining({
        custom_id: 'product:paused:' + product.id, disabled: true,
        label: product.duration_months + ' tháng · Tạm ngưng bán',
      }));
    }
    expect(payloadJson).not.toContain('69.000');
    expect(payloadJson).not.toContain('Bảo hành 4 tháng đầu');

    expect(() => buildAiCreativePricingAnnouncement(GUILD_ID, products)).toThrow('Thiếu sản phẩm đang mở bán');
  });

  it('renders consistently spaced Markdown blocks per product or YouTube tier', () => {
    const payloads = buildPriceBoardPayloads(GUILD_ID, {}, getActiveProducts(GUILD_ID));
    for (const payload of payloads.slice(1)) {
      const container = payload.components[0].toJSON();
      if (container.components[0].content.includes('Tạm ngưng nhận đơn mới')) {
        expect(container.components[0].content).toContain('Gemini Pro');
        continue;
      }
      const productBlocks = container.components
        .filter((component) => component.type === 10 && component.content.startsWith('### '));

      expect(productBlocks.length).toBeGreaterThan(0);
      for (const block of productBlocks) {
        expect(block.content).toContain('\n> ');
        if (container.components[0].content.includes('Decor & Nameplate')) {
          expect(productBlocks).toHaveLength(1);
          expect(block.content.match(/VND  →  \*\*[\d.]+ VND\*\*/g)).toHaveLength(11);
          continue;
        }
        if (container.components[0].content.includes('YouTube Premium')) {
          expect(productBlocks).toHaveLength(3);
          expect(block.content.match(/tháng  ·  \*\*[\d.]+đ\*\*/g)).toHaveLength(block.content.includes('Loại 3') ? 4 : 3);
          continue;
        }
        expect(block.content).toContain('**Giá bán:**');
        expect(block.content).toContain('\n> ');
        expect(block.content).toContain('**Thời hạn:**');
        expect(block.content).not.toContain('\n\n### ');
      }
    }
  });
});
