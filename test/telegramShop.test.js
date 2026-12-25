import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const databasePath = vi.hoisted(() => {
  const value = `./data/test-telegram-shop-${process.pid}-${Date.now()}.sqlite`;
  Object.assign(process.env, { ENV_FILE: '.env.telegram-shop-absent', DATABASE_PATH: value,
    ENCRYPTION_KEY: 'synthetic-telegram-encryption-key-never-used-in-production' });
  return value;
});
vi.mock('../src/services/ctvOrderLogService.js', () => ({ syncCtvOrderLog: vi.fn().mockResolvedValue(null) }));
vi.mock('../src/services/adminOrderCenterService.js', () => ({
  markAdminOrderReminderLifecycleChanged: vi.fn(), scheduleAdminOrderCenterRefresh: vi.fn(),
}));

import { db, initDatabase } from '../src/database/db.js';
import { cancelOrder, createOrder, getOrderByCode, markOrderCompleted, recordOrderPayment, saveDelivery, savePaymentLinkData } from '../src/services/orderService.js';
import { closeTicketIfOpen, getTicketById } from '../src/services/ticketService.js';
import { encrypt, decrypt } from '../src/utils/crypto.js';
import { createSupplierAutobuyCatalog } from '../src/services/supplierAutobuyCatalogService.js';
import { createSupplierAutobuyOrderService } from '../src/services/supplierAutobuyOrderService.js';
import { createSupplierAutobuyCheckout } from '../src/services/supplierAutobuyCheckoutService.js';
import { createSupplierPaymentNoticeService } from '../src/services/supplierAutobuyPaymentNoticeService.js';
import { createDopermindClient } from '../src/services/dopermindClient.js';
import { getLeaderboardRows } from '../src/services/leaderboardService.js';
import { queueCustomerRoleSync } from '../src/services/customerRoleSyncService.js';
import { buildOrderLogV2Update } from '../src/utils/embeds.js';
import { STORE_ONE_GUILD_ID } from '../src/utils/locale.js';
import { isTelegramCustomer, telegramCustomerId, telegramIdFrom } from '../src/utils/telegramCustomer.js';
import { createTelegramApi, TelegramError } from '../src/telegram/api.js';
import { createEmojiPack, EMOJI } from '../src/telegram/emoji.js';
import { createTelegramShop, renderQr } from '../src/telegram/shop.js';
import * as views from '../src/telegram/views.js';

const NOW = Date.parse('2026-11-10T16:30:00Z');
const PRODUCT = 'desc_telegram-product';
const NAME = 'Capcut Pro 30 Ngày (BHF)';
const COST = 36000;
const GOODS = 'buyer@example.invalid|p<a>&ss-telegram';
const QR = `000201010212${'1234567890'.repeat(6)}`;
let sequence = 0;

const json = data => new Response(JSON.stringify({ success: true, data }), { status: 200, headers: { 'content-type': 'application/json' } });
const visible = html => html.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

function fixture({ supplierFunds = 500000, telegram = () => undefined, ownerId = 777 } = {}) {
  const n = ++sequence, userId = 5000 + n, customerId = telegramCustomerId(userId);
  let clock = NOW, funds = supplierFunds, messageId = 100;
  const posts = [];
  const provider = createDopermindClient({ apiKey: 'synthetic-telegram-provider-key', enforceRateLimits: false, fetchImpl: async (url, options) => {
    const { pathname } = new URL(url);
    if (pathname === '/v1/stock') return json({ products: [{ product_key: PRODUCT, name: NAME, name_en: 'CapCut Pro 30 Days', type: 'description', price: COST, base_price: COST, unlimited: false, stock: 20 }] });
    if (pathname === '/v1/balance') return json({ balance: funds, currency: 'VND', updated_at: new Date(clock).toISOString() });
    const body = JSON.parse(options.body);
    posts.push(body);
    return json({ request_id: body.request_id, product_key: body.product_key, quantity: body.quantity, order_code: `SUPPLIER_TG_${n}`, unit_price: COST,
      total_amount: COST * body.quantity, balance_after: funds, created_at: new Date(clock).toISOString(), idempotent: false, items: Array(body.quantity).fill(GOODS) });
  } });
  const catalog = createSupplierAutobuyCatalog({ database: db, enabled: () => true, now: () => clock, clientFactory: () => provider, policy: {
    version: 'telegram-v1', referenceMaxAgeDays: 30, pricingDefaults: { feeReserveBps: 300, minProfitVnd: 20000, roundToVnd: 1000 },
    references: { official: { kind: 'BENCHMARK', url: 'https://www.capcut.com/pricing', checkedAt: new Date(NOW).toISOString() } },
    products: [{ productKey: PRODUCT, expectedName: NAME, enabled: true, category: 'Sáng tạo', markupVnd: 20000, reserveVnd: 3000, referenceId: 'official',
      referenceCapVnd: 500000, termLabel: '30 ngày', warrantyLabel: 'Bảo hành đủ thời hạn gói', accountForm: 'Tài khoản cấp sẵn', comparisonDisclosure: 'Gói tham chiếu khác hình thức tài khoản.' }],
  } });
  const discordSend = vi.fn();
  const client = { user: { id: '1000000000000000001' }, isReady: () => true,
    guilds: { fetch: vi.fn(async () => ({ id: STORE_ONE_GUILD_ID, channels: { fetch: async () => null, create: discordSend }, members: { fetch: discordSend } })) }, users: { fetch: discordSend } };
  const engine = createSupplierAutobuyOrderService({ db, getQuote: catalog.getQuote, createOrder, markOrderCompleted, saveDelivery, encrypt, decrypt,
    providerFactory: () => provider, enabled: () => true, customerBlocked: () => false, now: () => clock });
  engine.init();
  const payosLink = vi.fn(async order => savePaymentLinkData(order.order_code, { paymentLinkId: `link-${order.order_code}`,
    checkoutUrl: 'https://pay.payos.vn/web/synthetic', qrCode: QR, qrText: QR, expiredAt: new Date(NOW + 86400000).toISOString() }));
  const checkout = createSupplierAutobuyCheckout({ database: db, enabled: () => true, engine, payosLink, syncPayos: async () => null, verifyCancellation: async () => true, cancelUnpaid: cancelOrder,
    guildConfig: () => ({ order_log_channel_id: '1514607026247045121' }), customerFlag: () => ({}), ticketMute: () => ({}), publishOrder: async () => null });
  const at = args => ({ client, guildId: STORE_ONE_GUILD_ID, ...args });
  const services = {
    offers: async () => (await catalog.getOffers()).offers, quote: args => engine.prepareSupplierCheckout(at(args)), confirm: args => checkout.confirm(at(args)),
    pay: args => checkout.payment(at({ ...args, method: 'PAYOS' })), status: args => checkout.status(at(args)), order: async args => engine.getSupplierOrderForCustomer(at(args)),
    orders: async args => engine.listSupplierOrdersForCustomer(at(args)), goods: async args => engine.getSupplierDeliveryForCustomer(at(args)),
    delivered: vi.fn(async args => engine.acknowledgeSupplierDeliveryRetrieval(at(args))),
    cancel: args => checkout.cancel(at({ ...args, provider: 'dopermind' })), closeTicket: id => closeTicketIfOpen(id, client.user.id),
  };
  const calls = [];
  const call = vi.fn(async (method, params = {}, options = {}) => {
    calls.push({ method, params, files: options.files });
    const custom = telegram(method, params, options);
    if (custom instanceof Error) throw custom;
    if (custom !== undefined) return custom;
    const text = params.caption ?? params.media?.caption ?? params.text ?? '';
    const entities = text.includes('<tg-emoji') ? [{ type: 'custom_emoji' }] : [];
    if (/^send/.test(method)) return { message_id: ++messageId, caption_entities: entities, ...(method === 'sendAnimation' ? { animation: { file_id: 'cached-file' } } : {}) };
    if (/^editMessage/.test(method)) return { message_id: params.message_id, caption_entities: entities, ...(params.media?.type === 'animation' ? { animation: { file_id: 'cached-file' } } : {}) };
    return true;
  });
  const shop = createTelegramShop({ db, call, services, ownerId, websiteUrl: 'https://cenarstore.xyz', supportUrl: 'https://t.me/shop_owner', now: () => clock, log: { log() {}, warn() {} } });
  const from = { id: userId, first_name: 'Bình <An>', username: 'binh_an', is_bot: false }, chat = { id: userId, type: 'private' };
  const last = () => calls.findLast(entry => /^(send(Photo|Animation|Document|Message)|editMessage)/.test(entry.method));
  const shown = () => { const { params } = last(); return params.caption ?? params.media?.caption ?? params.text; };
  const buttons = () => last().params.reply_markup.inline_keyboard.flat();
  const screenId = () => db.prepare('SELECT screen_message_id AS id FROM telegram_shop_users WHERE telegram_id=?').get(String(userId))?.id;
  const tap = (data, message = screenId() ?? messageId) => shop.handleUpdate({ callback_query: { id: 'q', data, from, message: { message_id: message, chat } } });
  const press = async text => { const button = buttons().find(item => item.text.includes(text)); expect(button, `${text} in ${buttons().map(b => b.text)}`).toBeTruthy(); await tap(button.callback_data); };
  return { userId, customerId, shop, calls, client, engine, services, posts, payosLink, discordSend, last, shown, buttons, tap, press,
    say: text => shop.handleUpdate({ message: { message_id: 1, text, from, chat } }),
    raw: update => shop.handleUpdate(update), from, chat,
    code: () => db.prepare('SELECT order_code AS code FROM orders WHERE customer_id=? ORDER BY id DESC').get(customerId)?.code,
    setFunds: value => { funds = value; }, advance: ms => { clock += ms; } };
}
const pay = code => { const order = getOrderByCode(code); return recordOrderPayment({ orderCode: code, provider: 'PAYOS', amount: order.total_amount, transactionId: `tx-${code}`, paymentLinkId: order.payment_link_id }); };
async function buyToQr(t) {
  t.advance(11_000); // Real buyers do not press twenty buttons within ten seconds.
  await t.say('/start'); await t.press('Mua hàng'); await t.press('CapCut'); await t.press(NAME); await t.press('Mua ngay'); await t.press('Đồng ý');
  return t.code();
}

beforeAll(() => {
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('External network forbidden'); }));
  initDatabase();
});
afterAll(() => {
  expect(globalThis.fetch).not.toHaveBeenCalled();
  db.close();
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(path.resolve(process.cwd(), databasePath) + suffix, { force: true });
  vi.unstubAllGlobals();
});

describe('Telegram customer identity', () => {
  it('never overlaps a Discord snowflake and converts back exactly', () => {
    const id = telegramCustomerId(8123456789);
    expect(id).toBe('99000000008123456789');
    expect(BigInt(id)).toBeGreaterThan(2n ** 64n);
    expect(telegramIdFrom(id)).toBe('8123456789');
    expect(isTelegramCustomer('1138315103821889500')).toBe(false);
    for (const bad of ['0', '-5', '12a', '', '99999999999999999']) expect(() => telegramCustomerId(bad)).toThrow();
  });
});

describe('Telegram shop with the real order engine', () => {
  it('sells one pack from /start to delivery without touching Discord members', async () => {
    const t = fixture();
    const code = await buyToQr(t);
    const order = getOrderByCode(code);
    expect(order).toMatchObject({ customer_id: t.customerId, status: 'PENDING_PAYMENT', payment_status: 'UNPAID', fulfillment_mode: 'SUPPLIER' });
    expect(order.ticket_channel_id).toMatch(/^telegram-[a-f0-9-]{36}$/);
    expect(getTicketById(order.ticket_id)).toMatchObject({ support_source: 'TELEGRAM_AUTOBUY', ticket_subject: 'Telegram @binh_an', status: 'OPEN' });
    expect(t.last()).toMatchObject({ method: 'sendPhoto' });
    expect(t.last().files.qr.data.subarray(1, 4).toString()).toBe('PNG');
    expect(t.buttons().find(b => b.url)).toMatchObject({ url: 'https://pay.payos.vn/web/synthetic', style: 'primary' });

    pay(code);
    await t.engine.fulfillSupplierOrder(t.client, code);
    expect(t.posts).toHaveLength(1);
    // The Discord worker stops at "ready"; it must not deliver or complete a Telegram order.
    expect(getOrderByCode(code).status).toBe('PROCESSING');
    await t.engine.processPendingSupplierOrders(t.client);
    await t.shop.tick();

    const goods = t.calls.filter(c => c.method === 'sendDocument');
    expect(goods).toHaveLength(1);
    expect(goods[0].params).toMatchObject({ chat_id: String(t.userId), message_effect_id: expect.any(String) });
    expect(goods[0].files.goods.data.toString('utf8')).toContain(GOODS);
    expect(goods[0].params.caption).not.toContain('telegram');
    expect(getOrderByCode(code).status).toBe('COMPLETED');
    expect(db.prepare('SELECT status,delivery_kind FROM supplier_autobuy_intents WHERE order_code=?').get(code)).toEqual({ status: 'DELIVERED', delivery_kind: 'TELEGRAM' });
    expect(getTicketById(order.ticket_id).status).toBe('CLOSED');
    expect(t.shown()).toContain('Đơn đã giao xong');
    await t.shop.tick();
    expect(t.calls.filter(c => c.method === 'sendDocument')).toHaveLength(1);
    expect(t.posts).toHaveLength(1);
    expect(t.discordSend).not.toHaveBeenCalled();

    await t.tap(`show:${code}`);
    expect(t.shown()).toContain('<tg-spoiler>buyer@example.invalid|p&lt;a&gt;&amp;ss-telegram</tg-spoiler>');
    expect(t.buttons()[0].copy_text.text).toBe(GOODS);
    expect(db.prepare('SELECT 1 FROM customer_role_sync_jobs WHERE customer_id=?').get(t.customerId)).toBeUndefined();
    expect(queueCustomerRoleSync(STORE_ONE_GUILD_ID, t.customerId)).toBe(false);
    expect(getLeaderboardRows(STORE_ONE_GUILD_ID, 'all').rows.some(row => row.customer_id === t.customerId)).toBe(false);
    const staffCard = JSON.stringify(buildOrderLogV2Update(getOrderByCode(code)).components.map(c => c.toJSON()));
    expect(staffCard).toContain(`Khách Telegram \`${t.userId}\``);
    expect(staffCard).not.toContain(`<@${t.customerId}>`);
    expect(staffCard).not.toContain('<#telegram-');
  });

  it('replaces the QR after payment and keeps a waiting order until the source is funded', async () => {
    const t = fixture({ supplierFunds: 0 });
    const code = await buyToQr(t);
    pay(code);
    await t.engine.fulfillSupplierOrder(t.client, code);
    await t.shop.tick();
    expect(t.last().method).toBe('sendAnimation');
    expect(t.shown()).toContain('đang chờ bổ sung nguồn');
    expect(t.calls.some(c => c.method === 'deleteMessage')).toBe(true);
    t.setFunds(500000); t.advance(6 * 60000);
    await t.engine.processPendingSupplierOrders(t.client);
    await t.shop.tick();
    expect(getOrderByCode(code).status).toBe('COMPLETED');
    expect(t.posts).toHaveLength(1);
  });

  it('retries only the acknowledgement when goods were already sent, and backs off when the bot is blocked', async () => {
    const blocked = { on: false };
    const t = fixture({ telegram: method => (blocked.on && method === 'sendDocument' ? new TelegramError(403) : undefined) });
    const code = await buyToQr(t);
    pay(code);
    await t.engine.fulfillSupplierOrder(t.client, code);
    blocked.on = true;
    await t.shop.tick(); await t.shop.tick();
    expect(t.calls.filter(c => c.method === 'sendDocument')).toHaveLength(1);
    expect(getOrderByCode(code).status).toBe('PROCESSING');
    blocked.on = false;
    t.services.delivered.mockRejectedValueOnce(new Error('database busy'));
    await t.say('/start');
    await t.shop.tick();
    expect(getOrderByCode(code).status).toBe('PROCESSING');
    t.advance(5 * 60000);
    await t.shop.tick();
    expect(getOrderByCode(code).status).toBe('COMPLETED');
    expect(t.calls.filter(c => c.method === 'sendDocument')).toHaveLength(2);
  });

  it('cancels an unpaid order, limits open orders and refuses another buyer', async () => {
    const t = fixture();
    const first = await buyToQr(t);
    await t.tap(`stop:${first}`);
    expect(t.shown()).toContain('Hủy đơn này?');
    await t.press('Hủy đơn');
    expect(getOrderByCode(first).status).toBe('CANCELLED');
    expect(t.calls.filter(c => c.method === 'editMessageMedia').some(c => c.params.media.caption.includes('Đơn đã hủy'))).toBe(true);
    await buyToQr(t); await buyToQr(t);
    const second = t.code();
    t.advance(11_000);
    await t.say('/start'); await t.press('Mua hàng'); await t.press('CapCut'); await t.press(NAME); await t.press('Mua ngay'); await t.press('Đồng ý');
    expect(t.shown()).toContain('2 đơn chờ thanh toán');
    expect(t.code()).toBe(second);

    const other = fixture();
    await other.say('/start');
    for (const action of ['view', 'pay', 'paid', 'stopok', 'file', 'show']) await other.tap(`${action}:${second}`);
    expect(JSON.stringify(other.calls)).not.toContain(NAME);
    expect(getOrderByCode(second).status).toBe('PENDING_PAYMENT');
  });

  it('delivers a paid order even behind many abandoned unpaid ones', async () => {
    const t = fixture();
    const code = await buyToQr(t);
    const { ticket_id: ticketId, ticket_channel_id: ticketChannelId } = getOrderByCode(code);
    const intent = db.prepare('SELECT * FROM supplier_autobuy_intents WHERE order_code=?').get(code);
    const columns = Object.keys(intent), older = db.prepare('UPDATE orders SET id=? WHERE order_code=?');
    db.pragma('foreign_keys = OFF');
    for (let i = 0; i < 60; i++) {
      const stale = createOrder({ guildId: STORE_ONE_GUILD_ID, customerId: telegramCustomerId(900000 + i), ticketId, ticketChannelId, orderLogChannelId: '1514607026247045121',
        productId: null, productName: 'stale', serviceType: 'other', quantity: 1, totalAmount: 1000, durationMonths: 1, createdById: t.customerId }).order_code;
      db.prepare("UPDATE orders SET fulfillment_mode='SUPPLIER' WHERE order_code=?").run(stale);
      older.run(-1000 - i, stale);
      const row = { ...intent, order_code: stale, quote_id: `stale-${i}`, request_id: `stale-${i}` };
      db.prepare(`INSERT INTO supplier_autobuy_intents(${columns}) VALUES(${columns.map(() => '?')})`).run(...columns.map(column => row[column]));
    }
    pay(code);
    await t.engine.fulfillSupplierOrder(t.client, code);
    await t.shop.tick();
    expect(getOrderByCode(code).status).toBe('COMPLETED');
    db.prepare("DELETE FROM supplier_autobuy_intents WHERE quote_id LIKE 'stale-%'").run();
    db.pragma('foreign_keys = ON');
  });

  it('answers "Tôi đã chuyển" truthfully while no money has arrived', async () => {
    const t = fixture();
    const code = await buyToQr(t);
    await t.tap(`paid:${code}`);
    expect(t.calls.findLast(c => c.method === 'answerCallbackQuery').params).toMatchObject({ show_alert: true, text: expect.stringContaining('Chưa thấy tiền về') });
    expect(getOrderByCode(code).payment_status).toBe('UNPAID');
  });

  it('ignores groups, bots, forged buttons and floods', async () => {
    const t = fixture();
    await t.raw({ message: { text: '/start', from: t.from, chat: { id: -100, type: 'supergroup' } } });
    await t.raw({ message: { text: '/start', from: { ...t.from, is_bot: true }, chat: t.chat } });
    expect(t.calls).toHaveLength(0);
    for (const data of ['constructor:x', 'view:CN_1;DROP', 'ok:not-a-quote', 'item:zz:1', '', 'pay']) await t.tap(data, 5);
    expect(t.calls.every(c => c.method === 'answerCallbackQuery')).toBe(true);
    for (let i = 0; i < 40; i++) await t.say('/start');
    expect(t.calls.filter(c => c.method === 'sendAnimation').length).toBeLessThan(21);
  });

  it('finds packs from typed text and escapes customer text', async () => {
    const t = fixture();
    await t.say('capcut 30 ngày');
    expect(t.buttons().some(b => b.text.includes(NAME))).toBe(true);
    await t.say('<b>khong co</b>');
    expect(t.shown()).toContain('&lt;b&gt;khong co&lt;/b&gt;');
    await t.say('/start');
    expect(t.shown()).toContain('Bình &lt;An&gt;');
  });

  it('records payment for staff without a Discord notice or role sync', async () => {
    const t = fixture();
    const code = await buyToQr(t);
    pay(code);
    const syncRoles = vi.fn(), sendNotice = vi.fn(), fulfill = vi.fn();
    const notices = createSupplierPaymentNoticeService({ database: db, scopeEnabled: () => true, syncRoles, sendNotice, fulfill });
    expect(notices.start({ client: t.client, order: getOrderByCode(code), freshReceipt: true })).toEqual({ status: 'TELEGRAM' });
    notices.start({ client: t.client, order: getOrderByCode(code), freshReceipt: true });
    notices.repair(t.client);
    await new Promise(resolve => { setTimeout(resolve, 10); });
    expect(fulfill).toHaveBeenCalledWith(t.client, code);
    expect(syncRoles).not.toHaveBeenCalled();
    expect(sendNotice).not.toHaveBeenCalled();
    expect(db.prepare("SELECT COUNT(*) AS n FROM staff_logs WHERE related_order_code=? AND action='PAYMENT_CONFIRMED_PENDING_DELIVERY'").get(code).n).toBe(1);
  });
});

describe('animated emoji and media', () => {
  const stickers = () => Object.values(EMOJI).map((item, i) => ({ emoji: item.emoji, custom_emoji_id: String(9000 + i) }));
  it('ships artwork that meets Telegram limits', () => {
    const emojis = Object.values(EMOJI).map(item => item.emoji.replace(/\uFE0F/g, ''));
    expect(new Set(emojis).size).toBe(emojis.length);
    expect(emojis.length).toBeLessThanOrEqual(50);
    for (const slot of Object.keys(EMOJI)) {
      const file = fs.readFileSync(`assets/telegram/emoji/${slot}.webm`);
      expect(file.subarray(0, 4).toString('hex')).toBe('1a45dfa3');
      expect(file.length).toBeLessThanOrEqual(256 * 1024);
    }
  });

  it('creates the pack once, then shows animated icons and coloured buttons', async () => {
    let created = null;
    const t = fixture({ telegram: (method, params) => {
      if (method === 'getStickerSet') return created ? { stickers: stickers() } : new TelegramError(400);
      if (method === 'createNewStickerSet') { created = params; return true; }
      return undefined;
    } });
    await t.shop.preparePack('CenarShopBot');
    expect(created).toMatchObject({ user_id: 777, sticker_type: 'custom_emoji', name: expect.stringMatching(/^cenar_[a-f0-9]{10}_by_CenarShopBot$/) });
    expect(created.stickers.every(s => s.format === 'video')).toBe(true);
    await t.say('/start');
    expect(t.shown()).toMatch(/<tg-emoji emoji-id="\d+">/);
    expect(t.buttons()[0]).toMatchObject({ text: 'Mua hàng', style: 'success', icon_custom_emoji_id: expect.stringMatching(/^\d+$/) });
    expect(t.shop.health().customEmoji).toBe('ACTIVE');
    // The second screen edits the caption, so the banner keeps playing.
    await t.press('Mua hàng');
    expect(t.last().method).toBe('editMessageCaption');
  });

  it.each([['rejects', true], ['silently removes', false]])('stays usable when Telegram %s custom emoji', async (_, rejects) => {
    const t = fixture({ telegram: (method, params) => {
      if (method === 'getStickerSet') return { stickers: stickers() };
      const custom = JSON.stringify(params).includes('tg-emoji') || JSON.stringify(params).includes('icon_custom_emoji_id');
      if (/^send/.test(method) && custom) return rejects ? new TelegramError(400, { description: 'Bad Request: DOCUMENT_INVALID' }) : { message_id: 1, caption_entities: [] };
      return undefined;
    } });
    await t.shop.preparePack('CenarShopBot');
    await t.say('/start'); await t.say('/start');
    expect(t.shown()).not.toContain('tg-emoji');
    expect(t.buttons()[0].text).toBe('🛒 Mua hàng');
    expect(t.shop.health().customEmoji).toBe(rejects ? 'REJECTED' : 'OWNER_NEEDS_PREMIUM');
  });

  it('retries the pack after the owner opens the bot', async () => {
    let open = false;
    const call = vi.fn(async method => {
      if (method === 'getStickerSet') { if (open) return { stickers: stickers() }; throw new TelegramError(400); }
      throw new TelegramError(400);
    });
    const pack = createEmojiPack({ call, ownerId: 5, now: () => 0, log: { log() {}, warn() {} }, readFile: () => Buffer.from('x') });
    await pack.prepare('Bot'); await pack.prepare('Bot');
    expect(call).toHaveBeenCalledTimes(2);
    open = true;
    await pack.prepare('Bot', { force: true });
    expect(pack.status()).toBe('READY');
  });

  it('composes a QR card locally', async () => {
    const image = await renderQr(QR);
    expect(image.subarray(1, 4).toString()).toBe('PNG');
  });
});

describe('Telegram message limits', () => {
  const ui = { e: () => '🛒', button: (icon, text, action, style) => ({ text, ...action, style }) };
  it('keeps every screen inside caption and button limits with the longest copy', () => {
    const long = 'Rất dài & <đặc biệt> '.repeat(60);
    const offer = { ref: 'a'.repeat(12), name: long, unitPriceVnd: 99999999, stock: 999, category: 'AI', termLabel: long, warrantyLabel: long, accountForm: long, comparisonDisclosure: long };
    const order = { orderCode: 'CN_12345678901234567890', productName: long, quantity: 10, totalAmount: 99999999, termLabel: long, warrantyLabel: long, status: 'PENDING_PAYMENT', paymentStatus: 'UNPAID' };
    const groups = views.groupOffers(Array.from({ length: 30 }, (_, i) => ({ ...offer, name: `ChatGPT ${i} ${long}` })));
    const all = [views.homeView(ui, { firstName: long }), views.groupsView(ui, groups), views.listView(ui, groups[0], 1), views.searchView(ui, long, groups[0].offers, 2), views.itemView(ui, offer, 5),
      views.quoteView(ui, { ...offer, quoteId: 'a'.repeat(36), productName: long, totalPriceVnd: 1, quantity: 10 }, offer), views.cancelView(ui, order), views.helpView(ui, {}),
      ...['unpaid', 'working', 'waiting', 'ready', 'review', 'done', 'closed'].map(state => views.orderView(ui, { ...order, hasDelivery: true }, state)),
      views.paymentView(ui, order, { orderCode: order.orderCode, totalAmount: 1, expiresAt: new Date(NOW).toISOString() }), views.ordersView(ui, Array(5).fill(order), 1, true),
      views.goodsView(ui, { ...order, items: ['x'] })];
    for (const view of all) {
      expect(visible(view.caption).length).toBeLessThanOrEqual(1024);
      for (const button of view.keyboard.flat()) {
        if (button.callback_data) expect(Buffer.byteLength(button.callback_data)).toBeLessThanOrEqual(64);
        expect(button.text.length).toBeLessThanOrEqual(64);
      }
    }
  });
  it('groups the real catalogue without an unknown bucket', () => {
    const products = ['cdkVietnamAutobuyPricingPolicy', 'supplierAutobuyPricingPolicy'].flatMap(file => JSON.parse(fs.readFileSync(`src/data/${file}.json`, 'utf8')).products)
      .filter(product => product.enabled).map(product => ({ name: product.expectedName, category: product.category, unitPriceVnd: 1 }));
    expect(products.length).toBeGreaterThan(40);
    expect(views.groupOffers(products).some(group => group.id === 'etc')).toBe(false);
  });
});

describe('Telegram API client', () => {
  const token = `123456:${'a'.repeat(35)}`;
  it('hides the token, waits once for 429 and uploads files', async () => {
    const replies = [{ ok: false, error_code: 429, parameters: { retry_after: 1 } }, { ok: true, result: 7 }, { ok: false, error_code: 400, description: `bad ${token}` }];
    const request = vi.fn(async () => ({ status: 200, json: async () => replies.shift() })), sleep = vi.fn();
    const call = createTelegramApi(token, { request, sleep });
    await expect(call('sendPhoto', { chat_id: 1, media: { a: 1 } }, { files: { qr: { data: Buffer.from('img'), name: 'q.png', type: 'image/png' } } })).resolves.toBe(7);
    expect(sleep).toHaveBeenCalledWith(1000);
    expect(request.mock.calls[0][1].headers['content-type']).toMatch(/^multipart\/form-data; boundary=/);
    expect(request.mock.calls[0][1].body.toString()).toContain('{"a":1}');
    const error = await call('getMe').catch(value => value);
    expect(error.code).toBe(400);
    expect(`${error.message}${error.stack}${JSON.stringify(error)}`).not.toContain(token);
    expect(() => createTelegramApi('short')).toThrow('TELEGRAM_INVALID_TOKEN');
  });
});
