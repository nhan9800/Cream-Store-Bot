import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const databasePath = vi.hoisted(() => {
  const value = `./data/test-telegram-shop-${process.pid}-${Date.now()}.sqlite`;
  Object.assign(process.env, { ENV_FILE: '.env.telegram-shop-absent', DATABASE_PATH: value,
    ENCRYPTION_KEY: 'synthetic-telegram-encryption-key-never-used-in-production' });
  return value;
});
const username = vi.hoisted(() => vi.fn(() => null));
vi.mock('../src/telegram/index.js', async original => ({ ...await original(), getTelegramShopUsername: username }));
vi.mock('../src/services/ctvOrderLogService.js', () => ({ syncCtvOrderLog: vi.fn().mockResolvedValue(null) }));
vi.mock('../src/services/adminOrderCenterService.js', () => ({
  markAdminOrderReminderLifecycleChanged: vi.fn(), scheduleAdminOrderCenterRefresh: vi.fn(),
}));

import { db, initDatabase } from '../src/database/db.js';
import { cancelOrder, createOrder, getOrderByCode, markOrderCompleted, recordOrderPayment, reviewOrderWarranty, saveDelivery, savePaymentLinkData, updatePaidOrderRefund } from '../src/services/orderService.js';
import { closeTicketIfOpen, createTicket, getTicketById } from '../src/services/ticketService.js';
import { encrypt, decrypt } from '../src/utils/crypto.js';
import { createSupplierAutobuyCatalog } from '../src/services/supplierAutobuyCatalogService.js';
import { createSupplierAutobuyOrderService } from '../src/services/supplierAutobuyOrderService.js';
import { createSupplierAutobuyCheckout } from '../src/services/supplierAutobuyCheckoutService.js';
import { createSupplierPaymentNoticeService } from '../src/services/supplierAutobuyPaymentNoticeService.js';
import { readSupplierBacklog } from '../src/services/supplierAutobuyAlertService.js';
import { createDopermindClient } from '../src/services/dopermindClient.js';
import { listShopProducts, readPublishedProducts } from '../src/services/shopCatalogService.js';
import { getLeaderboardRows } from '../src/services/leaderboardService.js';
import { queueCustomerRoleSync } from '../src/services/customerRoleSyncService.js';
import { buildOrderLogV2Update } from '../src/utils/embeds.js';
import { STORE_ONE_GUILD_ID } from '../src/utils/locale.js';
import { finalizePaidOrder } from '../src/services/paymentService.js';
import { getRefundCase, readRefundBank } from '../src/services/geminiRefundService.js';
import { openStandardRefundCase } from '../src/services/refundCaseService.js';
import { createTelegramLinks } from '../src/services/telegramLinkService.js';
import { attachReferral } from '../src/services/commissionService.js';
import { setCustomerCtvStatus } from '../src/services/ctvService.js';
import { getOrCreateReferralCode } from '../src/services/referralService.js';
import { noelSale } from '../src/services/noelOffers.js';
import { linkedOrdersView } from '../src/telegram/views.js';
import { saleItemView, saleProductView, saleView } from '../src/telegram/noel.js';
import { createPackOrders, createWarrantyOrders, routeTelegramOrders, telegramShopServices } from '../src/telegram/index.js';
import { askView, claimView, confirmView, listView as claimListView, resultView } from '../src/telegram/warranties.js';
import { openWarrantyTicket } from '../src/services/warrantyService.js';
import { upsertGuildConfig } from '../src/services/guildConfigService.js';
import { isTelegramCustomer, telegramCustomerId, telegramIdFrom } from '../src/utils/telegramCustomer.js';
import { createTelegramApi, TelegramError } from '../src/telegram/api.js';
import { channelTarget, groupLink } from '../src/telegram/channel.js';
import { createEmojiPack, createUi, EMOJI } from '../src/telegram/emoji.js';
import { newsText } from '../src/telegram/news.js';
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

function fixture({ telegram = () => undefined, ownerId = 777, channelId = null, groupUrl = null, products = () => [], supplierPacks = true, start = NOW } = {}) {
  const n = ++sequence, userId = 5000 + n, customerId = telegramCustomerId(userId);
  let clock = start, messageId = 100;
  const posts = [];
  const provider = createDopermindClient({ apiKey: 'synthetic-telegram-provider-key', enforceRateLimits: false, fetchImpl: async (url, options) => {
    const { pathname } = new URL(url);
    if (pathname === '/v1/stock') return json({ products: [{ product_key: PRODUCT, name: NAME, name_en: 'CapCut Pro 30 Days', type: 'description', price: COST, base_price: COST, unlimited: false, stock: 20 }] });
    if (pathname === '/v1/balance') return json({ balance: 500000, currency: 'VND', updated_at: new Date(clock).toISOString() });
    const body = JSON.parse(options.body);
    posts.push(body);
    return json({ request_id: body.request_id, product_key: body.product_key, quantity: body.quantity, order_code: `SUPPLIER_TG_${n}`, unit_price: COST,
      total_amount: COST * body.quantity, balance_after: 500000, created_at: new Date(clock).toISOString(), idempotent: false, items: Array(body.quantity).fill(GOODS) });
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
  const outside = { verifyCancellation: vi.fn(async () => {}), syncPayos: vi.fn(async () => null), publishOrder: vi.fn(async () => {}), refreshOrder: vi.fn(async () => {}), ticketMute: vi.fn(() => ({})), staffLog: vi.fn(async () => {}) };
  const routed = routeTelegramOrders(createPackOrders({ products, now: () => clock, payosLink, guildConfig: () => ({ order_log_channel_id: '1514607026247045121' }), customerFlag: () => ({}), ...outside }), {
    quote: args => engine.prepareSupplierCheckout(args), confirm: args => checkout.confirm(args), pay: args => checkout.payment({ ...args, method: 'PAYOS' }), status: args => checkout.status(args),
    order: async args => engine.getSupplierOrderForCustomer(args), goods: async args => engine.getSupplierDeliveryForCustomer(args),
    delivered: async args => engine.acknowledgeSupplierDeliveryRetrieval(args), handOver: async args => engine.handOverTelegramOrder(args), cancel: args => checkout.cancel({ ...args, provider: 'dopermind' }),
  });
  const services = {
    ...Object.fromEntries(Object.entries({ ...routed, ...createWarrantyOrders(outside) }).map(([name, operation]) => [name, name === 'readQuote' ? operation : vi.fn(async args => operation(at(args)))])),
    products, offers: supplierPacks ? async () => (await catalog.getOffers()).offers : undefined, closeTicket: id => closeTicketIfOpen(id, client.user.id),
    refundConfirmed: vi.fn(async () => {}),
  };
  const calls = [];
  const call = vi.fn(async (method, params = {}, options = {}) => {
    calls.push({ method, params, files: options.files });
    const custom = telegram(method, params, options);
    if (custom instanceof Error) throw custom;
    if (custom !== undefined) return custom;
    const text = params.caption ?? params.media?.caption ?? params.text ?? '';
    const entities = text.includes('<tg-emoji') ? [{ type: 'custom_emoji' }] : [];
    if (method === 'copyMessages') return params.message_ids.map(() => ({ message_id: ++messageId }));
    if (method === 'copyMessage') return { message_id: ++messageId };
    if (/^send/.test(method)) return { message_id: ++messageId, caption_entities: entities, ...(method === 'sendAnimation' ? { animation: { file_id: 'cached-file' } } : {}) };
    if (/^editMessage/.test(method)) return { message_id: params.message_id, caption_entities: entities, ...(params.media?.type === 'animation' ? { animation: { file_id: 'cached-file' } } : {}) };
    return true;
  });
  const open = () => createTelegramShop({ db, call, services, ownerId, channelId, groupUrl, websiteUrl: 'https://cenarstore.xyz', now: () => clock, log: { log() {}, warn() {} } });
  const shop = open();
  const from = { id: userId, first_name: 'Bình <An>', username: 'binh_an', is_bot: false }, chat = { id: userId, type: 'private' };
  const lastTo = id => calls.findLast(entry => /^(send(Photo|Animation|Document|Message)|editMessage)/.test(entry.method) && String(entry.params.chat_id) === String(id));
  const last = () => lastTo(userId);
  const shown = () => { const { params } = last(); return params.caption ?? params.media?.caption ?? params.text; };
  const buttons = () => last().params.reply_markup.inline_keyboard.flat();
  const screenId = () => db.prepare('SELECT screen_message_id AS id FROM telegram_shop_users WHERE telegram_id=?').get(String(userId))?.id;
  const tap = (data, message = screenId() ?? messageId) => shop.handleUpdate({ callback_query: { id: 'q', data, from, message: { message_id: message, chat } } });
  const press = async text => { const button = buttons().find(item => item.text.includes(text)); expect(button, `${text} in ${buttons().map(b => b.text)}`).toBeTruthy(); await tap(button.callback_data); };
  // The owner's private chat. Replies carry the bot message they answer, as Telegram sends them.
  const ownerFrom = { id: ownerId, first_name: 'Chủ shop', is_bot: false }, ownerChat = { id: ownerId, type: 'private' };
  const owner = {
    last: () => lastTo(ownerId), shown: () => lastTo(ownerId).params.text,
    messages: () => calls.filter(entry => entry.method === 'sendMessage' && entry.params.chat_id === ownerId),
    say: (text, extra = {}) => shop.handleUpdate({ message: { message_id: ++messageId, text, from: ownerFrom, chat: ownerChat, ...extra } }),
    reply: (text, extra = {}) => owner.say(text, { reply_to_message: { message_id: 1, from: { is_bot: true }, text: visible(owner.shown()) }, ...extra }),
    tap: (data, message = messageId) => shop.handleUpdate({ callback_query: { id: 'o', data, from: ownerFrom, message: { message_id: message, chat: ownerChat } } }),
    async press(text) {
      const button = owner.last().params.reply_markup.inline_keyboard.flat().find(item => item.text.includes(text));
      expect(button, text).toBeTruthy();
      await owner.tap(button.callback_data);
    },
    async give(text) { await owner.reply(text); await owner.press('Gửi cho khách'); },
  };
  return { outside, userId, customerId, shop, restart: open, owner, calls, client, engine, services, posts, payosLink, discordSend, last, shown, buttons, tap, press,
    say: (text, extra = {}) => shop.handleUpdate({ message: { message_id: 1, text, from, chat, ...extra } }),
    raw: update => shop.handleUpdate(update), from, chat,
    code: () => db.prepare('SELECT order_code AS code FROM orders WHERE customer_id=? ORDER BY id DESC').get(customerId)?.code,
    advance: ms => { clock += ms; } };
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

describe('Telegram home banner', () => {
  it('wears Tết from 01/01/2027 to the first full moon, then changes back', async () => {
    const banner = async start => { const t = fixture({ start: Date.parse(start) }); await t.say('/start'); return t.calls.find(c => c.method === 'sendAnimation'); };
    const art = name => fs.readFileSync(path.resolve('assets/telegram', name));
    for (const [start, name] of [['2026-12-31T23:59:00+07:00', 'home.mp4'], ['2027-01-01T00:00:00+07:00', 'home-tet.mp4'], ['2027-02-20T23:59:00+07:00', 'home-tet.mp4'], ['2027-02-21T00:00:00+07:00', 'home.mp4']]) {
      const sent = await banner(start);
      // Telegram keeps one copy, so the file goes up again only when the picture changes.
      if (sent.files?.home) expect(sent.files.home.data.equals(art(name)), start).toBe(true);
      else expect(sent.params.animation, start).toBe('cached-file');
      expect(sent.params).toMatchObject({ width: 960, height: 540, duration: 10 });
    }
    const uploads = [];
    for (const start of ['2026-12-31T12:00:00+07:00', '2027-01-10T12:00:00+07:00', '2027-03-01T12:00:00+07:00']) uploads.push((await banner(start)).files?.home?.data.length ?? 0);
    expect(uploads.slice(1)).toEqual([art('home-tet.mp4').length, art('home.mp4').length]);
  });
});

describe('Telegram order screen', () => {
  it('shows the promised date only while the shop is preparing the goods', () => {
    const order = { orderCode: 'CN_123456', productName: NAME, quantity: 1, totalAmount: 50000, dueAt: Date.parse('2027-01-02T21:00:00+07:00') };
    const shown = (state, extra) => views.orderView(createUi(null, false), { ...order, ...extra }, state).caption;
    expect(shown('working')).toContain('Hẹn giao: <b>trước 21:00 ngày 02/01</b>');
    for (const caption of [shown('working', { dueAt: null }), shown('done'), shown('unpaid'), shown('review')]) expect(caption).not.toContain('Hẹn giao');
  });
});

describe('Telegram shop with the real order engine', () => {
  it('is automatic up to payment, then waits for the owner to hand the goods over', async () => {
    const t = fixture();
    const code = await buyToQr(t);
    const order = getOrderByCode(code);
    expect(order).toMatchObject({ customer_id: t.customerId, status: 'PENDING_PAYMENT', payment_status: 'UNPAID', fulfillment_mode: 'SUPPLIER' });
    expect(order.ticket_channel_id).toMatch(/^telegram-[a-f0-9-]{36}$/);
    expect(getTicketById(order.ticket_id)).toMatchObject({ support_source: 'TELEGRAM_AUTOBUY', ticket_subject: 'Telegram @binh_an', status: 'OPEN' });
    expect(t.last()).toMatchObject({ method: 'sendPhoto' });
    expect(t.last().files.qr.data.subarray(1, 4).toString()).toBe('PNG');
    expect(t.buttons().find(b => b.url)).toMatchObject({ url: 'https://pay.payos.vn/web/synthetic', style: 'primary' });
    expect(t.owner.messages()).toHaveLength(0);

    pay(code);
    await t.engine.fulfillSupplierOrder(t.client, code);
    await t.engine.processPendingSupplierOrders(t.client);
    await t.shop.tick();
    // Paid, but nothing is bought and nothing is promised as automatic.
    expect(t.posts).toHaveLength(0);
    expect(getOrderByCode(code).status).toBe('PROCESSING');
    expect(db.prepare('SELECT status,attempts FROM supplier_autobuy_intents WHERE order_code=?').get(code)).toEqual({ status: 'PENDING', attempts: 0 });
    expect(t.last().method).toBe('sendAnimation');
    expect(t.shown()).toContain('Shop đã nhận tiền, đang chuẩn bị hàng');
    expect(t.calls.some(c => c.method === 'deleteMessage')).toBe(true);
    expect(t.owner.shown()).toContain('chờ bạn giao');
    // Nothing here opens a chat from the owner's own account.
    expect(t.owner.shown()).toContain('<b>Bình &lt;An&gt;</b> <code>@binh_an</code>');
    expect(JSON.stringify(t.owner.last().params)).not.toMatch(/tg:\/\/|t\.me\//);
    const waiting = readSupplierBacklog(db, Date.now() + 3600_000).oldest.find(row => row.code === code);
    expect(waiting?.status).toBe('TELEGRAM_MANUAL');
    const quiet = t.calls.length;
    await t.shop.tick(); await t.shop.tick();
    expect(t.calls).toHaveLength(quiet);

    await t.owner.press('Giao hàng');
    expect(t.owner.last().params.reply_markup).toMatchObject({ force_reply: true });
    await t.owner.reply(GOODS);
    expect(t.owner.shown()).toContain('<tg-spoiler>buyer@example.invalid|p&lt;a&gt;&amp;ss-telegram</tg-spoiler>');
    expect(JSON.stringify(t.calls.filter(c => String(c.params.chat_id) === String(t.userId)))).not.toContain('buyer@example.invalid');
    expect(getOrderByCode(code).status).toBe('PROCESSING');
    await t.owner.press('Gửi cho khách');

    const goods = t.calls.filter(c => c.method === 'sendDocument');
    expect(goods).toHaveLength(1);
    expect(goods[0].params).toMatchObject({ chat_id: String(t.userId), message_effect_id: expect.any(String) });
    expect(goods[0].files.goods.data.toString('utf8')).toContain(GOODS);
    expect(goods[0].params.caption).not.toContain('telegram');
    expect(getOrderByCode(code).status).toBe('COMPLETED');
    expect(db.prepare('SELECT status,delivery_kind,encrypted_payload FROM supplier_autobuy_intents WHERE order_code=?').get(code))
      .toMatchObject({ status: 'DELIVERED', delivery_kind: 'TELEGRAM', encrypted_payload: expect.stringMatching(/^enc:v1:/) });
    expect(getTicketById(order.ticket_id).status).toBe('CLOSED');
    expect(t.shown()).toContain('Đơn đã giao xong');
    expect(t.owner.shown()).toContain('Khách đã nhận hàng');
    expect(t.calls.some(c => c.method === 'editMessageText' && c.params.text.includes('Đơn đã giao xong'))).toBe(true);
    await t.shop.tick();
    expect(t.calls.filter(c => c.method === 'sendDocument')).toHaveLength(1);
    expect(t.posts).toHaveLength(0);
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

  it('closes an order the owner delivered outside the bot, and tells the buyer', async () => {
    const t = fixture();
    const code = await buyToQr(t);
    pay(code);
    await t.shop.tick();
    const card = db.prepare('SELECT owner_message_id AS id FROM telegram_shop_orders WHERE order_code=?').get(code).id;
    await t.owner.tap(`dask:${code}`, card);
    expect(t.owner.shown()).toContain('Bạn đã giao riêng đơn này?');
    expect(getOrderByCode(code).status).toBe('PROCESSING');
    await t.owner.tap(`ddone:${code}`, card);
    expect(getOrderByCode(code).status).toBe('COMPLETED');
    expect(db.prepare('SELECT status,delivery_kind,encrypted_payload FROM supplier_autobuy_intents WHERE order_code=?').get(code))
      .toEqual({ status: 'DELIVERED', delivery_kind: 'TELEGRAM_DIRECT', encrypted_payload: null });
    // A new message, because an edited card gives the buyer no notification.
    expect(t.last().method).toBe('sendAnimation');
    expect(t.shown()).toContain('Shop đã giao hàng cho bạn');
    expect(t.buttons().some(b => /^(file|show):/.test(b.callback_data ?? ''))).toBe(false);
    expect(t.owner.shown()).toContain('Đơn đã giao xong');
    const before = t.calls.filter(c => c.method === 'sendAnimation').length;
    await t.owner.tap(`ddone:${code}`, card);
    expect(t.owner.shown()).toContain('đã được giao rồi');
    expect(t.calls.filter(c => c.method === 'sendAnimation')).toHaveLength(before);
  });

  it('forwards an album once, even when the order update has to be repeated', async () => {
    const t = fixture();
    const code = await buyToQr(t);
    pay(code);
    await t.shop.tick();
    await t.owner.reply(undefined, { message_id: 9001, media_group_id: 'g1', photo: [{}] });
    const previews = t.owner.messages().length;
    await t.owner.say(undefined, { message_id: 9002, media_group_id: 'g1', photo: [{}] });
    expect(t.owner.messages()).toHaveLength(previews);
    t.services.handOver.mockRejectedValueOnce(new Error('database busy'));
    const send = t.owner.last().params.reply_markup.inline_keyboard.flat().find(b => b.text.includes('Gửi cho khách')).callback_data;
    await t.owner.tap(send);
    expect(getOrderByCode(code).status).toBe('PROCESSING');
    await t.owner.tap(send);
    expect(t.calls.filter(c => c.method === 'copyMessages').map(c => c.params)).toEqual([{ chat_id: String(t.userId), from_chat_id: 777, message_ids: [9001, 9002] }]);
    expect(getOrderByCode(code).status).toBe('COMPLETED');
  });

  it('sends only the preview the owner is looking at, and only for the owner', async () => {
    const t = fixture();
    const code = await buyToQr(t);
    // Not paid yet: the owner cannot hand it over by mistake.
    await t.owner.tap(`dgive:${code}`);
    expect(t.owner.shown()).toContain('không còn chờ giao');
    await t.owner.tap(`ddone:${code}`);
    expect(getOrderByCode(code).status).toBe('PENDING_PAYMENT');
    pay(code);
    await t.shop.tick();
    await t.owner.reply('bản nháp sai');
    const stale = t.owner.last().params.reply_markup.inline_keyboard[0][0].callback_data;
    await t.owner.reply('bản đúng');
    await t.owner.tap(stale);
    expect(t.owner.shown()).toContain('đã cũ');
    expect(t.calls.filter(c => c.method === 'sendDocument')).toHaveLength(0);

    for (const data of [`dgive:${code}`, `dask:${code}`, `ddone:${code}`, stale, 'dlist']) await t.tap(data);
    await t.say('hàng giả', { reply_to_message: { from: { is_bot: true }, text: code } });
    expect(getOrderByCode(code).status).toBe('PROCESSING');
    expect(t.services.handOver).not.toHaveBeenCalled();
    await t.say('/don');
    expect(t.shown()).toContain('Chào Bình');
  });

  it('lists waiting orders for the owner and keeps one card per order', async () => {
    const t = fixture();
    const code = await buyToQr(t);
    pay(code);
    await t.shop.tick();
    await t.owner.say('/don');
    expect(t.owner.last().params.reply_markup.inline_keyboard.flat().some(b => b.callback_data === `dopen:${code}`)).toBe(true);
    const old = db.prepare('SELECT owner_message_id AS id FROM telegram_shop_orders WHERE order_code=?').get(code).id;
    await t.owner.press(code);
    expect(t.calls.some(c => c.method === 'deleteMessage' && c.params.message_id === old)).toBe(true);
    await t.owner.say(code);
    expect(t.owner.shown()).toContain(code);
    await t.owner.say('/start');
    expect(t.owner.last().params.reply_markup.inline_keyboard[0][0].text).toMatch(/Đơn chờ bạn giao · [1-9]/);
    expect(t.shop.health()).toMatchObject({ handOver: 'READY', waitingHandOver: expect.any(Number) });
  });

  it('reminds the owner about late orders in one message, and cleans up after the hand-over', async () => {
    const a = fixture({ start: Date.parse('2026-11-11T05:00:00Z') }), one = await buyToQr(a), two = await buyToQr(a);
    const paidAt = (code, minutes) => db.prepare('UPDATE orders SET paid_at=? WHERE order_code=?').run(new Date(Date.parse('2026-11-11T05:00:00Z') + minutes * 60_000).toISOString(), code);
    const reminders = () => a.owner.messages().filter(entry => entry.params.text.includes('mà chưa giao'));
    pay(one); paidAt(one, 0);
    await a.shop.tick();
    a.advance(28 * 60_000); await a.shop.tick();
    expect(reminders()).toHaveLength(0);
    a.advance(2 * 60_000); await a.shop.tick(); await a.shop.tick();
    expect(reminders()).toHaveLength(1);
    expect(visible(reminders()[0].params.text)).toContain('1 đơn đã trả tiền');
    expect(reminders()[0].params).toMatchObject({ disable_notification: false });
    // A reply to the list must not become goods for an order.
    expect(reminders()[0].params.text).not.toMatch(/CN_/);
    expect(a.calls.filter(entry => String(entry.params.chat_id) === String(a.userId)).some(entry => JSON.stringify(entry.params).includes('chưa giao'))).toBe(false);

    // A second late order joins in; a restart alone sends nothing.
    const first = db.prepare('SELECT message_id AS id FROM telegram_shop_reminders').get().id;
    await a.restart().tick();
    expect(reminders()).toHaveLength(1);
    pay(two); paidAt(two, 0.1);
    await a.shop.tick();
    expect(reminders()).toHaveLength(2);
    expect(reminders()[1].params.reply_markup.inline_keyboard.flat().map(button => button.callback_data)).toEqual([`dopen:${one}`, `dopen:${two}`]);
    expect(a.calls.some(entry => entry.method === 'deleteMessage' && entry.params.message_id === first)).toBe(true);
    a.advance(3 * 3600_000 + 60_000); await a.shop.tick();
    expect(reminders()).toHaveLength(3);
    a.advance(9 * 3600_000); await a.shop.tick();
    expect(reminders()[3].params.disable_notification).toBe(true);

    const last = db.prepare('SELECT message_id AS id FROM telegram_shop_reminders').get().id;
    for (const code of [one, two]) await a.owner.tap(`ddone:${code}`);
    await a.shop.tick();
    expect(a.calls.some(entry => entry.method === 'deleteMessage' && entry.params.message_id === last)).toBe(true);
    expect(db.prepare('SELECT COUNT(*) AS n FROM telegram_shop_reminders').get().n).toBe(0);
    expect(reminders()).toHaveLength(4);
  });

  it('keeps telling the owner until the notice arrives, without holding up the buyer', async () => {
    let closedChat = true;
    const t = fixture({ telegram: (method, params) => (closedChat && method === 'sendMessage' && params.chat_id === 777 ? new TelegramError(403) : undefined) });
    const code = await buyToQr(t);
    pay(code);
    await t.shop.tick();
    expect(t.shown()).toContain('Shop đã nhận tiền');
    expect(t.shop.health().handOver).toBe('OWNER_MUST_OPEN_BOT');
    closedChat = false;
    t.advance(61_000);
    await t.shop.tick();
    expect(t.owner.shown()).toContain(code);
  });

  it('takes no money while nobody is set up to hand goods over', async () => {
    const t = fixture({ ownerId: null });
    await t.say('/start'); await t.press('Mua hàng'); await t.press('CapCut'); await t.press(NAME); await t.press('Mua ngay');
    expect(t.shown()).toContain('chưa mở bán trên Telegram');
    expect(t.code()).toBeUndefined();
  });

  it('retries only the acknowledgement when goods were already sent, and backs off when the bot is blocked', async () => {
    const blocked = { on: false };
    const t = fixture({ telegram: method => (blocked.on && method === 'sendDocument' ? new TelegramError(403) : undefined) });
    const code = await buyToQr(t);
    pay(code);
    await t.shop.tick();
    blocked.on = true;
    await t.owner.give(GOODS);
    expect(t.owner.shown()).toContain('hàng sẽ tự gửi khi khách mở lại bot');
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

  it('reports a paid order even behind many abandoned unpaid ones', async () => {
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
    await t.shop.tick();
    expect(t.owner.shown()).toContain(code);
    await t.owner.give(GOODS);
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

  it('shows and runs the owner tools for the owner only', async () => {
    const t = fixture(), tools = /chờ bạn giao|Đăng thông báo/, texts = () => t.buttons().map(button => button.text).join('|');
    await t.owner.say('/start');
    expect(t.owner.last().params.reply_markup.inline_keyboard.flat().filter(button => tools.test(button.text))).toHaveLength(2);
    await t.say('/start');
    expect(texts()).not.toMatch(tools);
    const before = t.calls.length;
    const actions = ['dlist', 'news', 'npost:1:kenh', 'ndrop:1', 'nkind:1:sale', ...['dopen', 'dgive', 'dtalk', 'dask', 'ddone', 'dsend', 'ddrop'].map(name => `${name}:CN_123456:1`)];
    for (const data of actions) await t.tap(data);
    expect(t.calls.slice(before).map(entry => entry.method)).toEqual(actions.map(() => 'answerCallbackQuery'));
    t.advance(11_000);
    for (const command of ['/don', '/thongbao']) { await t.say(command); expect(t.shown()).toContain('mua hàng chỉ 3 bước'); expect(texts()).not.toMatch(tools); }
    expect(t.services.handOver).not.toHaveBeenCalled();
  });

  it('reads the website and Discord price list live, and takes the price again before an order is made', async () => {
    const products = () => listShopProducts({ websiteUrl: 'https://cenarstore.xyz' }), t = fixture({ products });
    const published = new Map(readPublishedProducts().map(product => [`shop:${product.id}`, product.price]));
    expect(products().length).toBeGreaterThan(30);
    expect(products().every(product => published.get(product.productKey) === product.unitPriceVnd)).toBe(true);
    expect(products().some(product => /decor/i.test(product.name))).toBe(false);
    expect(products().filter(product => /spotify/i.test(product.name)).sort((a, b) => a.unitPriceVnd - b.unitPriceVnd)).toMatchObject([
      { name: 'Spotify Premium 6 Tháng (Family riêng theo quốc gia)', unitPriceVnd: 270000 },
      { name: 'Spotify Premium 13 Tháng (Family riêng theo quốc gia)', unitPriceVnd: 380000 },
    ]);

    const { productKey, name } = products().find(product => /netflix/i.test(product.name)), id = Number(productKey.slice(5));
    const saved = db.prepare('SELECT price FROM product_catalog WHERE id=?').get(id).price;
    try {
      db.prepare('UPDATE product_catalog SET price=71234 WHERE id=?').run(id);
      await t.say('netflix');
      const ref = t.buttons().find(button => button.text.includes('71.234đ')).callback_data.split(':')[1];
      await t.press('71.234đ');
      expect(visible(t.shown())).toContain(name);
      expect(t.shown()).toContain('<b>71.234đ</b>');
      expect(t.buttons().find(button => button.text.includes('Xem trên website')).url).toBe(`https://cenarstore.xyz/products/${id}`);
      await t.tap(`buy:${ref}:3`);
      expect(t.shown()).toContain('<b>213.702đ</b>');
      db.prepare('UPDATE product_catalog SET price=81234 WHERE id=?').run(id);
      await t.press('Đồng ý');
      expect(t.shown()).toContain('Giá hoặc điều kiện vừa đổi');
      expect(t.code()).toBeUndefined();
      db.prepare('UPDATE product_catalog SET is_active=0 WHERE id=?').run(id);
      await t.tap(`item:${ref}:1`);
      expect(t.shown()).toContain('vừa hết hàng');
    } finally { db.prepare('UPDATE product_catalog SET price=?,is_active=1 WHERE id=?').run(saved, id); }
  });

  it('lists only the shop\'s own packs in the live bot, never a supplier pack', async () => {
    expect(telegramShopServices({ user: { id: '1' } }, '1').offers).toBeUndefined();
    const t = fixture({ products: () => listShopProducts({ websiteUrl: 'https://cenarstore.xyz' }), supplierPacks: false });
    await t.say('/start'); await t.press('Mua hàng');
    expect(visible(t.shown())).toContain(`${listShopProducts().length} gói đang bán`);
    expect(t.buttons().map(button => button.text).join()).not.toMatch(/VPN|Grok|Perplexity/);
    // The examples on the search screen lead somewhere.
    for (const words of ['chatgpt 1 tháng', 'capcut 12 tháng', 'youtube']) {
      await t.say(words);
      expect(t.buttons().filter(button => button.callback_data?.startsWith('item:')).length, words).toBeGreaterThan(0);
    }
    await t.say(NAME);
    expect(t.buttons().some(button => button.text.includes(NAME))).toBe(false);
  });

  it('keeps packs with website-only checks on the website', async () => {
    const products = () => listShopProducts({ websiteUrl: 'https://cenarstore.xyz' }), only = products().filter(product => !product.buyInChat);
    expect(only.map(product => product.name).join()).toMatch(/Claude Pro/);
    expect(only.length).toBeLessThanOrEqual(2);
    const t = fixture({ products, supplierPacks: false });
    await t.say('claude pro');
    const ref = t.buttons().find(button => button.callback_data?.startsWith('item:')).callback_data.split(':')[1];
    for (const data of [`item:${ref}:1`, `buy:${ref}:1`]) {
      await t.tap(data);
      expect(t.buttons().find(button => button.text.includes('Mua trên website')).url).toContain('/products/');
      expect(t.buttons().some(button => /^(buy|ok):/.test(button.callback_data ?? ''))).toBe(false);
    }
    await expect(t.services.quote({ customerId: t.customerId, productKey: only[0].productKey, quantity: 1 })).rejects.toMatchObject({ code: 'PRODUCT_UNAVAILABLE' });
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

describe('shop packs paid inside the chat', () => {
  const products = () => listShopProducts({ websiteUrl: 'https://cenarstore.xyz' });
  const make = (options = {}) => fixture({ products, supplierPacks: false, ...options });
  const receipt = code => ({ amount: getOrderByCode(code).total_amount, orderCode: getOrderByCode(code).payos_order_code, paymentLinkId: `link-${code}` });
  async function buy(t, words = 'netflix') {
    t.advance(11_000);
    await t.say(words);
    await t.tap(t.buttons().find(button => button.callback_data?.startsWith('item:')).callback_data);
    await t.press('Mua ngay'); await t.press('Đồng ý');
    return t.code();
  }

  it('goes from the price list to delivered goods without a supplier, a wallet or Discord messages', async () => {
    const t = make(), code = await buy(t), order = getOrderByCode(code), pack = products().find(product => /netflix/i.test(product.name));
    expect(order).toMatchObject({ customer_id: t.customerId, status: 'PENDING_PAYMENT', payment_status: 'UNPAID', fulfillment_mode: 'MANUAL',
      product_id: pack.productId, product_name: pack.name, total_amount: pack.unitPriceVnd, duration_months: pack.durationMonths });
    expect(getTicketById(order.ticket_id)).toMatchObject({ support_source: 'TELEGRAM_SHOP', ticket_subject: 'Telegram @binh_an', status: 'OPEN' });
    expect(t.outside.publishOrder).toHaveBeenCalledTimes(1);
    expect(t.last().method).toBe('sendPhoto');
    expect(t.buttons().find(button => button.url).url).toBe('https://pay.payos.vn/web/synthetic');
    expect(t.owner.messages()).toHaveLength(0);

    const paid = await finalizePaidOrder(t.client, order, receipt(code), `tx-${code}`, 'bank');
    expect(paid).toMatchObject({ duplicate: false, updated: { status: 'PROCESSING', payment_status: 'PAID' } });
    await finalizePaidOrder(t.client, getOrderByCode(code), receipt(code), `tx-${code}`, 'bank');
    expect(db.prepare("SELECT COUNT(*) AS n FROM staff_logs WHERE related_order_code=? AND action='PAYMENT_CONFIRMED_PENDING_DELIVERY'").get(code).n).toBe(1);
    expect(db.prepare('SELECT 1 FROM customer_role_sync_jobs WHERE customer_id=?').get(t.customerId)).toBeUndefined();

    await t.shop.tick();
    expect(t.shown()).toContain('Shop đã nhận tiền');
    expect(t.owner.shown()).toContain(code);
    expect(t.shop.health().waitingHandOver).toBeGreaterThan(0);
    await t.owner.give(GOODS);
    const goods = t.calls.filter(call => call.method === 'sendDocument');
    expect(goods).toHaveLength(1);
    expect(goods[0].files.goods.data.toString('utf8')).toContain(GOODS);
    expect(goods[0].files.goods.data.toString('utf8')).not.toMatch(/null|undefined/);
    expect(getOrderByCode(code).status).toBe('COMPLETED');
    expect(db.prepare('SELECT status,encrypted_payload AS payload FROM telegram_pack_orders WHERE order_code=?').get(code)).toMatchObject({ status: 'DELIVERED', payload: expect.stringMatching(/^enc:v1:/) });
    expect(getTicketById(order.ticket_id).status).toBe('CLOSED');
    await t.tap(`show:${code}`);
    expect(t.buttons()[0].copy_text.text).toBe(GOODS);
    await t.shop.tick();
    expect(t.calls.filter(call => call.method === 'sendDocument')).toHaveLength(1);
    expect(t.posts).toHaveLength(0);
    expect(t.discordSend).not.toHaveBeenCalled();
  });

  describe('warranty claims', () => {
    const DAY = 86400_000, link = (side, t) => db.prepare('SELECT message_id AS id FROM telegram_shop_talk_links WHERE side=? AND telegram_id=? ORDER BY message_id DESC').get(side, String(t.userId)).id;
    const sentTo = (t, id, method) => t.calls.filter(call => call.method === method && String(call.params.chat_id) === String(id));
    const told = (t, words) => sentTo(t, t.userId, 'sendMessage').filter(call => call.params.text.includes(words));
    const claims = t => t.owner.messages().filter(call => call.params.text.includes('Khách báo lỗi, cần bảo hành'));
    async function delivered(t, words) {
      const code = await buy(t, words);
      pay(code); await t.shop.tick(); await t.owner.give(GOODS);
      expect(getOrderByCode(code).status).toBe('COMPLETED');
      return code;
    }
    async function claim(t, code, words = 'Báo sai mật khẩu <từ sáng nay>', extra = {}) {
      await t.tap(`view:${code}`); await t.press('Báo lỗi, bảo hành');
      expect(t.shown()).toContain('Gói của bạn bị lỗi gì?');
      await t.say(words, { message_id: 71, ...extra });
    }

    it('goes from the order to the owner, back to the buyer, and closes like a Discord warranty', async () => {
      const t = make(), code = await delivered(t);
      expect(t.buttons().some(button => button.callback_data === `wask:${code}`)).toBe(true);
      await claim(t, code);
      expect(getOrderByCode(code).status).toBe('WARRANTY_OPEN');
      expect(t.shown()).toContain('Shop đang xử lý bảo hành');
      expect(t.outside.refreshOrder).toHaveBeenLastCalledWith(t.client, expect.objectContaining({ order_code: code, status: 'WARRANTY_OPEN' }));
      expect(t.outside.staffLog).toHaveBeenLastCalledWith(t.client, expect.objectContaining({ action: 'WARRANTY_OPEN', relatedOrderCode: code }));
      expect(JSON.stringify(t.outside.staffLog.mock.calls)).not.toContain('sai mật khẩu');
      expect(claims(t)).toHaveLength(1);
      expect(claims(t)[0].params.text).toContain('Báo sai mật khẩu &lt;từ sáng nay&gt;');
      expect(claims(t)[0].params.text).toContain(code);
      expect(JSON.stringify(claims(t)[0].params)).not.toMatch(/tg:\/\/|t\.me\//);
      expect(sentTo(t, t.userId, 'setMessageReaction').at(-1).params.message_id).toBe(71);
      expect(t.shop.health().waitingWarranty).toBeGreaterThan(0);
      // What the buyer wrote is only ever in the chat.
      for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND (name LIKE 'telegram_%' OR name IN ('orders','order_status_history','staff_logs'))").all())
        expect(JSON.stringify(db.prepare(`SELECT * FROM ${name}`).all()), name).not.toContain('sai mật khẩu');

      // More details and the owner's answer use the ordinary chat. The new account is not goods for the order.
      await t.say('Lỗi trên điện thoại', { message_id: 72 });
      expect(t.owner.shown()).toContain('Lỗi trên điện thoại');
      const card = db.prepare('SELECT owner_message_id AS id FROM telegram_shop_warranties WHERE order_code=?').get(code).id;
      await t.owner.say('mới@example.invalid|123', { message_id: 801, reply_to_message: { message_id: card, from: { is_bot: true }, text: `Mã đơn: ${code}` } });
      expect(sentTo(t, t.userId, 'copyMessage').at(-1).params).toMatchObject({ message_id: 801, from_chat_id: 777 });
      expect(t.services.handOver).toHaveBeenCalledTimes(1);

      await t.tap(`wask:${code}`);
      expect(t.shown()).toContain('đang xử lý bảo hành đơn này rồi');
      await t.owner.tap(`wdone:${code}`, card);
      expect(getOrderByCode(code).status).toBe('WARRANTY_OPEN');
      await t.owner.press('Đúng, đã xong');
      expect(getOrderByCode(code)).toMatchObject({ status: 'COMPLETED', warranty_count: 1, warranty_completed_by_id: 'TELEGRAM_SHOP' });
      expect(told(t, 'Shop đã bảo hành xong')).toHaveLength(1);
      expect(t.owner.shown()).toContain('Bot đã báo cho khách');
      expect(t.calls.some(call => call.method === 'editMessageText' && call.params.message_id === card && call.params.text.includes('Yêu cầu bảo hành đã đóng'))).toBe(true);
      await t.shop.tick(); await t.restart().tick();
      expect(told(t, 'Shop đã bảo hành xong')).toHaveLength(1);
      // An old button decides nothing twice.
      await t.owner.tap(`wyes:${code}:r`);
      expect(t.owner.shown()).toContain('đã được xử lý');
      expect(getOrderByCode(code).warranty_count).toBe(1);

      await t.press('Vẫn còn lỗi');
      await t.say('Vẫn bị', { message_id: 73 });
      expect(getOrderByCode(code).status).toBe('WARRANTY_OPEN');
      expect(claims(t).at(-1).params.text).toContain('Đã bảo hành 1 lần');
      await t.owner.press('Không bảo hành'); await t.owner.press('Đúng, không nhận');
      expect(getOrderByCode(code)).toMatchObject({ status: 'COMPLETED', warranty_count: 1 });
      expect(told(t, 'không nhận bảo hành')).toHaveLength(1);
      await t.tap(`view:${code}`);
      expect(t.shown()).toContain('không dùng file cũ');
      expect(t.discordSend).not.toHaveBeenCalled();
    });

    it('says why a pack cannot be claimed, and never touches another buyer\'s order', async () => {
      const t = make(), stranger = make(), code = await delivered(t);
      for (const action of ['wask', 'wdone', 'wno', 'wyes', 'wopen']) await stranger.tap(action === 'wyes' ? `wyes:${code}:a` : `${action}:${code}`);
      expect(stranger.shown()).toContain('không tìm thấy đơn này');
      await stranger.say('lỗi rồi');
      expect(getOrderByCode(code).status).toBe('COMPLETED');
      const set = (text, completed, expiry) => db.prepare('UPDATE orders SET warranty_text=?,completed_at=?,expiry_at=? WHERE order_code=?').run(text, completed, expiry, code);
      const at = days => new Date(NOW + days * DAY).toISOString();
      set('Không bảo hành', at(-1), at(30)); await t.tap(`view:${code}`);
      expect(t.buttons().some(button => button.callback_data === `wask:${code}`)).toBe(false);
      await t.tap(`wask:${code}`);
      expect(t.shown()).toContain('không kèm bảo hành');
      set('Bảo hành 7 ngày', at(-8), at(30)); await t.tap(`wask:${code}`);
      expect(t.shown()).toContain('hết bảo hành từ ngày');
      // Nothing saved, or words this code cannot date: the shop decides.
      for (const text of [null, 'Hỗ trợ theo chính sách gói']) { set(text, at(-40), at(-10)); await t.tap(`wask:${code}`); expect(t.shown()).toContain('bị lỗi gì'); }
      set('Bảo hành 7 ngày', at(-1), at(30)); await t.tap(`wask:${code}`);
      expect(t.shown()).toContain('Bảo hành đến 16/11/2026');
      expect(claims(t)).toHaveLength(0);
    });

    it('only takes the next message, and forgets the question when the buyer goes elsewhere', async () => {
      const t = make(), code = await delivered(t), start = async () => { t.advance(11_000); await t.tap(`wask:${code}`); };
      await start(); await t.press('Trang chủ'); await t.say('capcut');
      expect(t.shown()).toContain('gói khớp');
      await start(); await t.say('/donhang'); await t.say('capcut');
      await start(); t.advance(31 * 60_000); await t.say('capcut');
      expect(claims(t)).toHaveLength(0);
      expect(getOrderByCode(code).status).toBe('COMPLETED');
      // An answer to the shop stays an answer.
      await t.owner.tap(`dtalk:${code}`); await t.owner.say('Bạn dùng ổn không?', { message_id: 900, reply_to_message: { message_id: link('shop', t), from: { is_bot: true }, text: code } });
      await start(); await t.say('Ổn shop', { reply_to_message: { message_id: link('buyer', t) } });
      expect(claims(t)).toHaveLength(0);
      for (const id of [81, 82]) await t.say(undefined, { message_id: id, media_group_id: 'loi', photo: [{}] });
      expect(claims(t)).toHaveLength(1);
      expect(sentTo(t, 777, 'copyMessage').map(call => call.params.message_id)).toEqual([81, 82]);
      expect(getOrderByCode(code).status).toBe('WARRANTY_OPEN');
    });

    it('opens nothing until the owner has the claim', async () => {
      let failure = null;
      const t = make({ telegram: (method, params) => (failure && method === 'sendMessage' && params.chat_id === 777 ? failure : undefined) }), code = await delivered(t);
      failure = new TelegramError('NETWORK');
      await claim(t, code);
      expect(t.shown()).toContain('có thể chưa tới shop');
      expect(getOrderByCode(code).status).toBe('COMPLETED');
      failure = null;
      await t.say('Gửi lại: sai mật khẩu', { message_id: 74 });
      expect(getOrderByCode(code).status).toBe('WARRANTY_OPEN');
      expect(claims(t)).toHaveLength(2);
    });

    it('tells the buyer once about a decision made elsewhere, and leaves refunds to their own messages', async () => {
      const t = make(), first = await delivered(t), second = await delivered(t, 'capcut');
      await claim(t, first); await claim(t, second);
      reviewOrderWarranty(db, { orderCode: first, reviewerId: 'staff', decision: 'approve', guildId: STORE_ONE_GUILD_ID });
      await t.shop.tick(); await t.shop.tick();
      expect(told(t, 'Shop đã bảo hành xong')).toHaveLength(1);
      const order = getOrderByCode(second);
      updatePaidOrderRefund({ orderCode: second, guildId: STORE_ONE_GUILD_ID, actorId: 'manager', reason: 'Hoàn thay bảo hành', action: 'REFUND_PENDING', confirmation: second, expectedUpdatedAt: order.updated_at });
      await t.shop.tick();
      expect(told(t, second)).toHaveLength(0);
      await t.tap(`view:${second}`);
      expect(t.shown()).toContain('đang được hoàn tiền');
      expect(t.buttons().some(button => /^(?:wask|file):/.test(button.callback_data ?? ''))).toBe(false);
      await t.say('/donhang');
      expect(t.shown()).toContain('Đang hoàn tiền');
      await t.owner.tap(`wdone:${second}`);
      expect(getOrderByCode(second).status).toBe('REFUND_PENDING');
    });

    it('is honest with the owner when the buyer blocked the bot, and retries only a refused message', async () => {
      let failure = null;
      const t = make({ telegram: (method, params) => (failure && method === 'sendMessage' && params.chat_id !== 777 ? failure : undefined) }), code = await delivered(t);
      await claim(t, code);
      failure = new TelegramError(403);
      await t.owner.press('Đã bảo hành xong'); await t.owner.press('Đúng, đã xong');
      expect(t.owner.shown()).toContain('chặn bot');
      failure = null; await t.shop.tick();
      expect(told(t, 'Shop đã bảo hành xong').length).toBe(1);

      await claim(t, code, 'lại lỗi');
      failure = new TelegramError(429, { parameters: { retry_after: 5 } });
      await t.owner.press('Đã bảo hành xong'); await t.owner.press('Đúng, đã xong');
      expect(t.owner.shown()).toContain('Chưa rõ tin báo');
      failure = null; await t.shop.tick();
      expect(told(t, 'Shop đã bảo hành xong')).toHaveLength(2);
      t.advance(61_000); await t.shop.tick(); await t.shop.tick();
      expect(told(t, 'Shop đã bảo hành xong')).toHaveLength(3);
    });

    it('lists open claims for the owner, and shows the button only while there are some', async () => {
      const t = make(), code = await delivered(t);
      await claim(t, code);
      await t.owner.say('/start');
      const home = t.owner.last().params.reply_markup.inline_keyboard.flat();
      expect(home.find(button => button.callback_data === 'wlist').text).toMatch(/Bảo hành · \d+/);
      const old = db.prepare('SELECT owner_message_id AS id FROM telegram_shop_warranties WHERE order_code=?').get(code).id;
      await t.owner.say('/baohanh');
      expect(t.owner.shown()).toContain('đang chờ bảo hành');
      expect(t.owner.shown()).not.toMatch(/CN_/);
      await t.owner.tap(`wopen:${code}`);
      expect(claims(t)).toHaveLength(2);
      expect(t.calls.some(call => call.method === 'deleteMessage' && call.params.message_id === old)).toBe(true);
      await t.owner.press('Đã bảo hành xong'); await t.owner.press('Chưa');
      expect(getOrderByCode(code).status).toBe('WARRANTY_OPEN');
      await t.say('/baohanh');
      expect(t.shown()).toContain('Đơn của bạn');
      expect(t.shown()).toContain('Đang bảo hành');
    });

    it('never opens a Discord channel for a buyer who is not on Discord', async () => {
      const t = make(), code = await delivered(t), create = vi.fn(), reply = vi.fn();
      upsertGuildConfig({ guild_id: STORE_ONE_GUILD_ID, ticket_category_id: '1', order_log_channel_id: '1', feedback_channel_id: '1', support_role_id: '9' });
      const guild = { id: STORE_ONE_GUILD_ID, channels: { create }, client: t.client, members: { fetch: async () => ({ roles: { cache: new Map([['9', {}]]) }, permissions: { has: () => true } }) } };
      await expect(openWarrantyTicket({ guild, customerId: t.customerId, actorId: '1', orderCode: code })).rejects.toThrow('Telegram');
      const { execute } = await import('../src/commands/baohanh.js');
      await execute({ guildId: STORE_ONE_GUILD_ID, guild, user: { id: '1' }, options: { getString: name => (name === 'ma_don' ? code : null) }, reply });
      expect(reply.mock.calls[0][0]).toMatchObject({ content: expect.stringContaining('mua trong bot Telegram'), ephemeral: true });
      expect(create).not.toHaveBeenCalled();
      expect(getOrderByCode(code).status).toBe('COMPLETED');
    });
  });

  describe('renewal reminders', () => {
    const START = Date.parse('2026-11-11T05:00:00Z'), DAY = 86400_000; // 12:00 in Vietnam
    const iso = days => new Date(START + days * DAY).toISOString();
    /** A delivered pack that began on day `from` and ends on day `to`. */
    async function delivered(t, from, to, words) {
      const code = await buy(t, words);
      pay(code); await t.shop.tick(); await t.owner.give(GOODS);
      expect(getOrderByCode(code).status).toBe('COMPLETED');
      db.prepare('UPDATE orders SET created_at=?,completed_at=?,expiry_at=? WHERE order_code=?').run(iso(from), iso(from), iso(to), code);
      return code;
    }
    const reminders = t => t.calls.filter(call => /^send/.test(call.method) && String(call.params.chat_id) === String(t.userId) && /hết hạn/.test(call.params.caption ?? ''));

    it('tells the buyer twice, in the daytime, and leads back to the normal purchase', async () => {
      const t = make({ start: START }), code = await delivered(t, -26, 3.5);
      await t.shop.tick();
      expect(reminders(t)).toHaveLength(0);
      t.advance(0.5 * DAY); await t.shop.tick(); // Midnight in Vietnam: wait for the morning.
      expect(reminders(t)).toHaveLength(0);
      t.advance(0.4 * DAY); await t.shop.tick(); await t.shop.tick(); await t.restart().tick();
      expect(reminders(t)).toHaveLength(1);
      expect(reminders(t)[0].params.caption).toContain('sắp hết hạn');
      expect(reminders(t)[0].params.caption).toContain(code);
      expect(reminders(t)[0].params.caption).not.toContain(GOODS);
      t.advance(2 * DAY); await t.shop.tick(); await t.shop.tick();
      expect(reminders(t)).toHaveLength(2);
      expect(reminders(t)[1].params.caption).toContain('24 giờ tới');

      await t.press('Mua lại');
      expect(t.shown()).toContain('Kiểm tra lại đơn nhé');
      expect(t.code()).toBe(code);
      await t.press('Đồng ý');
      const next = t.code();
      expect(next).not.toBe(code);
      db.prepare('UPDATE orders SET created_at=? WHERE order_code=?').run(iso(2.9), next);
      pay(next); await t.shop.tick();
      // The owner sees which account to extend, and a reply still belongs to the new order.
      expect(visible(t.owner.shown())).toMatch(new RegExp(`${next}[^]*mua lại gói của đơn ${code}`));
      await t.owner.give(GOODS);
      expect(getOrderByCode(next).status).toBe('COMPLETED');
      t.advance(3 * DAY); await t.shop.tick();
      expect(reminders(t)).toHaveLength(2);
    });

    it('stays silent for short, endless, renewed, refunded and muted packs', async () => {
      const t = make({ start: START });
      const week = await delivered(t, -4, 2), endless = await delivered(t, -27, 2.1), refunded = await delivered(t, -27, 2.2);
      db.prepare("UPDATE telegram_pack_orders SET term_text='Trọn gói' WHERE order_code=?").run(endless);
      db.prepare("UPDATE orders SET status='REFUNDED' WHERE order_code=?").run(refunded);
      await t.shop.tick();
      expect(reminders(t)).toHaveLength(0);
      t.advance(1.1 * DAY); await t.shop.tick();
      expect(reminders(t).map(call => /CN_\d+/.exec(call.params.caption)[0])).toEqual([week]);

      const u = make({ start: START }), old = await delivered(u, -27, 2);
      const again = await delivered(u, -1, 29);
      await u.shop.tick();
      expect(reminders(u)).toHaveLength(0);
      db.prepare('DELETE FROM telegram_pack_orders WHERE order_code=?').run(again);
      await u.shop.tick();
      expect(reminders(u)).toHaveLength(1);
      const stranger = make({ start: START });
      await stranger.tap(`quiet:${old}`);
      expect(db.prepare('SELECT stage FROM telegram_shop_renewals WHERE order_code=?').get(old).stage).toBe(3);
      await u.press('Đừng nhắc gói này');
      expect(u.shown()).toContain('Đã tắt nhắc');
      u.advance(1.2 * DAY); await u.shop.tick();
      expect(reminders(u)).toHaveLength(1);
    });

    it('follows a new end date, and never repeats a message after a lost answer', async () => {
      let failure = null;
      const t = make({ start: START, telegram: (method, params) => (failure && /hết hạn/.test(params.caption ?? '') ? failure : undefined) }), code = await delivered(t, -27, 2);
      failure = new TelegramError(500);
      await t.shop.tick(); await t.shop.tick();
      expect(reminders(t)).toHaveLength(1);
      failure = new TelegramError('NETWORK');
      t.advance(61_000); await t.shop.tick(); // Definitely refused before, so it is tried again.
      expect(reminders(t)).toHaveLength(2);
      failure = null;
      t.advance(61_000); await t.shop.tick();
      expect(reminders(t)).toHaveLength(2);
      db.prepare('UPDATE orders SET expiry_at=? WHERE order_code=?').run(iso(2.5), code);
      await t.shop.tick();
      expect(reminders(t)).toHaveLength(3);
    });

    it('offers other packs when this one is no longer sold, and keeps day packs at their real length', async () => {
      const t = make({ start: START }), code = await delivered(t, -27, 2);
      db.prepare("UPDATE telegram_pack_orders SET pack_key='shop:999999' WHERE order_code=?").run(code);
      await t.shop.tick();
      expect(t.buttons().map(button => button.text).join()).toMatch(/Xem các gói/);
      const days = products().filter(product => /ngày$/.test(product.termLabel));
      expect(days.length).toBeGreaterThan(0);
      for (const pack of days) expect(pack.durationDays, pack.name).toBe(Number.parseInt(pack.termLabel, 10));
    });
  });

  it('never gives one buyer another buyer\'s order, quote or goods', async () => {
    const a = make(), b = make(), code = await buy(a);
    await a.say('netflix'); await a.tap(a.buttons().find(button => button.callback_data?.startsWith('item:')).callback_data); await a.press('Mua ngay');
    const quote = a.buttons().find(button => button.callback_data?.startsWith('ok:')).callback_data;
    await b.tap(quote);
    expect(b.shown()).toContain('Báo giá đã hết hạn');
    expect(b.code()).toBeUndefined();
    for (const action of ['view', 'pay', 'paid', 'stop', 'stopok', 'file', 'show']) { await b.tap(`${action}:${code}`); expect(b.shown()).not.toContain('Netflix'); }
    expect(getOrderByCode(code).status).toBe('PENDING_PAYMENT');
    // A second press returns the same order.
    await a.tap(quote); await a.tap(quote);
    expect(db.prepare('SELECT COUNT(*) AS n FROM orders WHERE customer_id=?').get(a.customerId).n).toBe(2);
  });

  it('cancels only after PayOS confirms that no money arrived', async () => {
    const t = make(), code = await buy(t);
    t.outside.verifyCancellation.mockRejectedValueOnce(new Error('unclear'));
    await t.tap(`stopok:${code}`);
    expect(t.shown()).toContain('đang đối soát');
    expect(getOrderByCode(code).status).toBe('PENDING_PAYMENT');
    await t.tap(`stopok:${code}`);
    expect(getOrderByCode(code).status).toBe('CANCELLED');
    expect(t.shown()).toContain('Đã đóng');
    await t.tap(`pay:${code}`);
    expect(t.shown()).toContain('không còn chờ thanh toán');
  });

  it('says plainly that an expired QR is over', async () => {
    const t = make(), code = await buy(t);
    t.payosLink.mockImplementationOnce(async order => { cancelOrder(order.order_code, 'expired'); throw Object.assign(new Error('expired'), { code: 'PAYMENT_RECONCILIATION_REQUIRED' }); });
    await t.tap(`pay:${code}`);
    expect(t.shown()).toContain('không còn chờ thanh toán');
  });

  it('refuses restricted buyers and more than two unpaid orders', async () => {
    const t = make();
    await buy(t); await buy(t, 'capcut');
    await buy(t, 'youtube');
    expect(t.shown()).toContain('2 đơn chờ thanh toán');
    expect(db.prepare('SELECT COUNT(*) AS n FROM orders WHERE customer_id=?').get(t.customerId).n).toBe(2);
    t.outside.ticketMute.mockReturnValue({ is_ticket_muted: true });
    t.advance(61_000);
    await t.say('netflix'); await t.tap(t.buttons().find(button => button.callback_data?.startsWith('item:')).callback_data); await t.press('Mua ngay');
    expect(t.shown()).toContain('chưa thể đặt hàng');
  });

  it('updates the card and frees the buyer when the worker closes expired orders', async () => {
    const t = make(), codes = [await buy(t), await buy(t, 'capcut')];
    for (const code of codes) cancelOrder(code, 'Thanh toán PayOS đã hết hạn');
    await t.shop.tick();
    for (const code of codes) {
      expect(db.prepare('SELECT shown_state AS state,finished FROM telegram_shop_orders WHERE order_code=?').get(code)).toEqual({ state: 'closed', finished: 1 });
      expect(getTicketById(getOrderByCode(code).ticket_id).status).toBe('CLOSED');
    }
    expect(t.shown()).toContain('Mã QR cũ không còn dùng được');
    expect(codes).not.toContain(await buy(t, 'youtube'));
    expect(t.shown()).not.toContain('2 đơn chờ thanh toán');
    expect(db.prepare('SELECT COUNT(*) AS n FROM orders WHERE customer_id=?').get(t.customerId).n).toBe(3);
  });

  it('closes when staff complete the order on Discord, and when the owner delivered it elsewhere', async () => {
    for (const finish of [code => markOrderCompleted(code, 'staff'), null]) {
      const t = make(), code = await buy(t);
      pay(code);
      await t.shop.tick();
      if (finish) finish(code); else await t.owner.tap(`ddone:${code}`);
      await t.shop.tick();
      expect(getOrderByCode(code).status).toBe('COMPLETED');
      expect(t.shown()).toContain('Shop đã giao hàng cho bạn');
      expect(t.owner.shown()).toContain('Đơn đã giao xong');
    }
  });

  describe('refunds in the chat', () => {
    const ACCOUNT = '0071000123456', HOLDER = 'NGUYEN VAN A';
    const card = (t, text) => t.calls.findLast(call => call.method === 'sendMessage' && call.params.chat_id === t.userId && call.params.text.includes(text));
    const button = (call, text) => call.params.reply_markup.inline_keyboard.flat().find(item => item.text.includes(text))?.callback_data;
    const open = (code, extra = {}) => openStandardRefundCase(db, { orderCode: code, guildId: STORE_ONE_GUILD_ID, actorId: 'manager', reasonCode: 'CHANGE_OF_MIND', ...extra });
    const publish = (t, row) => t.shop.sendRefund(row.id);
    const deleted = t => t.calls.filter(call => call.method === 'deleteMessage').map(call => call.params.message_id);
    const type = (t, text, id) => t.say(text, { message_id: id });
    async function refunding(t, extra) {
      const code = await buy(t);
      pay(code); await t.shop.tick();
      const row = open(code, extra);
      expect(await publish(t, row)).toEqual({ ok: true, message: 'Đã gửi bảng tính vào chat Telegram của khách.' });
      return { code, row };
    }
    async function toPreview(t, row, { account = ACCOUNT } = {}) {
      t.advance(11_000);
      await t.tap(button(card(t, 'Bảng tính'), 'Đồng ý nhận'));
      await t.press('Vietcombank'); await type(t, account, 9001); await type(t, 'Nguyễn Văn Á'.replace('Á', 'A'), 9002);
      return t.last();
    }
    const record = (code, amount, extra = {}) => updatePaidOrderRefund({ orderCode: code, guildId: STORE_ONE_GUILD_ID, actorId: 'manager', action: 'REFUNDED', amount, ...extra });

    it('shows the sheet, takes the account, previews the QR and reports the transfer', async () => {
      const t = make(), { code, row } = await refunding(t), total = getOrderByCode(code).total_amount, refund = total - Math.floor(total / 2);
      const sheet = visible(t.shown());
      expect(sheet).toContain(code); expect(sheet).toContain('Phí xử lý 50%'); expect(sheet).toContain('Đơn chưa giao, không trừ thời gian sử dụng');
      expect(sheet).toContain(`Shop hoàn lại: ${views.money(refund)}`);
      expect(t.buttons().find(item => item.url).url).toBe('https://cenarstore.xyz/terms');
      // The order card says the same thing and leads back to the sheet, without a second message.
      const messages = () => t.calls.filter(call => /^send/.test(call.method) && call.params.chat_id === t.userId).length, before = messages();
      await t.shop.tick();
      expect(messages()).toBe(before);
      expect(t.shown()).toContain('Đơn đang được hoàn tiền');
      // The preparing banner promises goods in the chat, so it may not stand above a refund.
      expect(views.orderView(createUi(null, false), { orderCode: code, status: 'REFUND_PENDING', quantity: 1, totalAmount: total }).media).toBe('home');
      await t.press('Xem bảng tính');
      expect(visible(t.shown())).toContain('Bảng tính hoàn tiền');

      const preview = await toPreview(t, row);
      expect(preview.method).toBe('sendPhoto');
      expect(preview.files.qr.data.subarray(1, 4).toString()).toBe('PNG');
      expect(visible(preview.params.caption)).toContain('0071 0001 2345 6');
      expect(visible(preview.params.caption)).toContain(HOLDER);
      expect(visible(preview.params.caption)).toContain(views.money(refund));
      expect(deleted(t)).toEqual(expect.arrayContaining([9001, 9002]));
      expect(getRefundCase(db, row.id)).toMatchObject({ stage: 'AWAITING_DETAILS', bank_encrypted: null });
      expect(getRefundCase(db, row.id).draft_bank_encrypted).toMatch(/^enc:v1:/);

      const previewId = 700_001;
      await t.tap(button(preview, 'Đúng thông tin'), previewId);
      const saved = getRefundCase(db, row.id);
      expect(saved).toMatchObject({ stage: 'READY_TO_PAY', draft_bank_encrypted: null });
      expect(readRefundBank(saved)).toEqual({ bankBin: '970436', bankName: 'Vietcombank', account: ACCOUNT, name: HOLDER });
      expect(deleted(t)).toContain(previewId);
      expect(visible(t.shown())).toContain('Shop đã nhận tài khoản của bạn');
      expect(t.buttons().some(item => /Đồng ý/.test(item.text))).toBe(false);
      // The owner learns the amount, never the account.
      expect(t.owner.shown()).toContain('Khách đã gửi tài khoản nhận hoàn');
      expect(t.owner.shown()).toContain(views.money(refund));
      expect(t.services.refundConfirmed).toHaveBeenCalledExactlyOnceWith({ orderCode: code, guildId: STORE_ONE_GUILD_ID, amount: refund });
      for (const text of t.owner.messages().map(call => call.params.text)) expect(text).not.toMatch(/0071|NGUYEN/);

      record(code, refund, { transferReference: 'FT<1>' });
      await t.shop.tick(); await t.shop.tick();
      const paid = t.calls.filter(call => call.params.chat_id === t.userId && /Shop đã chuyển tiền hoàn/.test(call.params.text ?? ''));
      expect(paid).toHaveLength(1);
      expect(visible(paid[0].params.text)).toContain('Mã giao dịch: FT<1>');
      expect(visible(paid[0].params.text)).toContain(views.money(refund));
    });

    it('explains a wrong answer, never searches or forwards it, and refuses a card number', async () => {
      const t = make(), { row } = await refunding(t);
      t.advance(11_000);
      await t.tap('help'); // Support is open, so ordinary messages would go to the owner.
      await t.tap(button(card(t, 'Bảng tính'), 'Đồng ý nhận'));
      const owner = t.owner.messages().length;
      await type(t, 'ngân hàng nào đó', 9101); expect(visible(t.shown())).toContain('Chưa nhận ra ngân hàng');
      await type(t, 'techcombank', 9102); expect(visible(t.shown())).toContain('Bước 2/3');
      await type(t, '9704 3612 3456 7890', 9103); expect(visible(t.shown())).toContain('giống số thẻ');
      await type(t, '12', 9104); expect(visible(t.shown())).toContain('6–19 ký tự');
      await t.say('', { message_id: 9105, text: undefined, photo: [{ file_id: 'x' }] }); expect(visible(t.shown())).toContain('gõ chữ');
      await type(t, '1903 4567 8901', 9106); expect(visible(t.shown())).toContain('…8901');
      expect(visible(t.shown())).not.toContain('19034567');
      await type(t, '12345', 9107); expect(visible(t.shown())).toContain('Tên chủ tài khoản chỉ gồm chữ cái');
      expect(t.owner.messages()).toHaveLength(owner);
      expect(deleted(t)).toEqual(expect.arrayContaining([9101, 9102, 9103, 9104, 9105, 9106, 9107]));
      expect(getRefundCase(db, row.id).draft_bank_encrypted).toBeNull();
      // Leaving the questions ends them: the next words are a search again.
      await t.tap('home'); await type(t, 'netflix', 9108);
      expect(deleted(t)).not.toContain(9108);
      expect(visible(t.shown())).toContain('khớp “netflix”');
    });

    it('drops the questions for a command, for support and after half an hour', async () => {
      const t = make(), { row } = await refunding(t), start = () => t.tap(`rbank:${row.id}:1`);
      t.advance(11_000); await start(); await type(t, '/start', 9201); await type(t, '0071000123456', 9202);
      expect(deleted(t)).not.toContain(9202);
      t.advance(11_000); await start(); await t.tap('help'); await type(t, 'Shop ơi', 9203);
      expect(deleted(t)).not.toContain(9203);
      expect(t.owner.shown()).toContain('Shop ơi');
      t.advance(11_000); await start(); t.advance(31 * 60_000); await type(t, 'netflix', 9204);
      expect(deleted(t)).not.toContain(9204);
    });

    it('only accepts the newest preview of the newest sheet', async () => {
      const t = make(), { code, row } = await refunding(t);
      const first = await toPreview(t, row), firstOk = button(first, 'Đúng thông tin');
      t.advance(11_000);
      await t.tap(button(first, 'Sửa lại'), 700_002);
      expect(deleted(t)).toContain(700_002);
      await t.press('MBBank'); await type(t, '888877776666', 9301); await new Promise(resolve => { setTimeout(resolve, 3); }); await type(t, HOLDER, 9302);
      const second = button(t.last(), 'Đúng thông tin');
      expect(second).not.toBe(firstOk);
      await t.tap(firstOk);
      expect(visible(t.shown())).toContain('Bản xem trước này đã cũ');
      expect(getRefundCase(db, row.id).stage).toBe('AWAITING_DETAILS');
      // The shop changes the amount while the buyer is looking at the preview.
      t.advance(11_000);
      await publish(t, open(code, { feePercent: 10 }));
      await t.tap(second);
      expect(getRefundCase(db, row.id)).toMatchObject({ stage: 'AWAITING_DETAILS', bank_encrypted: null });
      expect(visible(t.shown())).toContain('Phí xử lý 10%');
      const third = await toPreview(t, row);
      await t.tap(button(third, 'Đúng thông tin'));
      expect(getRefundCase(db, row.id)).toMatchObject({ stage: 'READY_TO_PAY', accepted_quote_revision: 2 });
      // A second press on the same button changes nothing.
      await t.tap(button(third, 'Đúng thông tin'));
      expect(visible(t.shown())).toContain('Shop đã nhận tài khoản');
      expect(t.services.refundConfirmed).toHaveBeenCalledTimes(1);

      await publish(t, open(code, { feePercent: 20, reoffer: { note: 'Đối soát lại <chi phí>', notPaid: true } }));
      expect(visible(t.shown())).toContain('Shop đã sửa bảng tính hoàn tiền');
      expect(visible(t.shown())).toContain('Lý do: Đối soát lại <chi phí>');
      expect(getRefundCase(db, row.id).bank_encrypted).toBeNull();
    });

    it('shows the changed sheet to a buyer who is still typing, and starts over after a restart', async () => {
      const t = make(), { code, row } = await refunding(t);
      t.advance(11_000);
      await t.tap(`rbank:${row.id}:1`); await t.press('Vietcombank'); await type(t, ACCOUNT, 9401);
      open(code, { feePercent: 10 }); // The sheet itself did not arrive yet.
      await type(t, HOLDER, 9402);
      expect(deleted(t)).toEqual(expect.arrayContaining([9401, 9402]));
      expect(visible(t.shown())).toContain('Phí xử lý 10%');
      expect(getRefundCase(db, row.id)).toMatchObject({ stage: 'AWAITING_DETAILS', draft_bank_encrypted: null });

      t.advance(11_000);
      await t.tap(`rbank:${row.id}:2`);
      const bank = t.buttons().find(item => item.text.includes('MBBank')).callback_data, from = { id: t.userId, first_name: 'An', is_bot: false };
      await t.restart().handleUpdate({ callback_query: { id: 'after-restart', from, data: bank, message: { message_id: 700_003, chat: { id: t.userId, type: 'private' } } } });
      const next = t.calls.findLast(call => /^(sendMessage|editMessageText)$/.test(call.method) && call.params.chat_id === t.userId);
      expect(visible(next.params.text)).toContain('Bước 2/3');
      expect(visible(next.params.text)).toContain('MBBank');
    });

    it('refuses another buyer and forged buttons', async () => {
      const a = make(), b = make(), { row } = await refunding(a);
      await a.tap(`rbank:${row.id}:1`);
      await b.say('/start');
      for (const data of [`rview:${row.id}`, `rbank:${row.id}:1`, `rset:${row.id}:1:970436`, `rok:${row.id}:1:abcdefgh`]) {
        await b.tap(data);
        expect(visible(b.shown())).toContain('Không tìm thấy hồ sơ hoàn tiền của bạn');
      }
      const before = b.calls.length;
      for (const data of ['rbank:x:1', `rbank:${row.id}`, `rbank:${row.id}:x`, `rset:${row.id}:1`, `rok:${row.id}:1`]) await b.tap(data);
      expect(b.calls.slice(before).every(call => call.method === 'answerCallbackQuery')).toBe(true);
      expect(getRefundCase(db, row.id).stage).toBe('AWAITING_DETAILS');
    });

    it('tells staff when the buyer blocked the bot, and says when a case is withdrawn', async () => {
      let blocked = false;
      const t = make({ telegram: (method, params) => (blocked && /^send/.test(method) && params.chat_id !== 777 ? new TelegramError(403) : undefined) });
      const code = await buy(t); pay(code); await t.shop.tick();
      const row = open(code);
      blocked = true;
      expect(await publish(t, row)).toMatchObject({ ok: false, message: expect.stringContaining('chặn bot') });
      blocked = false;
      t.advance(11_000);
      await t.tap(`view:${code}`); await t.press('Xem bảng tính');
      expect(visible(t.shown())).toContain('Bảng tính hoàn tiền');
      updatePaidOrderRefund({ orderCode: code, guildId: STORE_ONE_GUILD_ID, actorId: 'manager', action: 'WITHDRAW_REFUND' });
      await t.shop.tick(); await t.shop.tick();
      expect(t.calls.filter(call => /Bảng tính hoàn tiền này đã đóng/.test(call.params.text ?? ''))).toHaveLength(1);
      await t.tap(`rbank:${row.id}:1`);
      expect(visible(t.shown())).toContain('đã đóng');
    });

    it('reports a transfer again only when Telegram certainly refused the first message', async () => {
      let failure = null;
      const t = make({ telegram: (method, params) => (failure && /Shop đã chuyển tiền hoàn/.test(params.text ?? '') ? failure : undefined) });
      const tries = () => t.calls.filter(call => /Shop đã chuyển tiền hoàn/.test(call.params.text ?? '')).length;
      const { code, row } = await refunding(t), preview = await toPreview(t, row);
      await t.tap(button(preview, 'Đúng thông tin'));
      record(code, getRefundCase(db, row.id).quote.refund);
      failure = new TelegramError(429, { retryAfter: 5 });
      await t.shop.tick(); await t.shop.tick();
      expect(tries()).toBe(1);
      failure = new TelegramError('NETWORK');
      t.advance(61_000); await t.shop.tick();
      expect(tries()).toBe(2);
      failure = null;
      t.advance(61_000); await t.shop.tick();
      expect(tries()).toBe(2);
    });
  });
});

const NOEL = Date.parse('2026-12-10T05:00:00Z');
const noelScreens = ui => { const sale = noelSale(NOEL); return [saleView(ui, sale), ...sale.products.map((product, i) => saleProductView(ui, product, i)),
  saleItemView(ui, sale, { name: 'x'.repeat(200), unitPriceVnd: 1, termLabel: 'y'.repeat(300) }, 10, 3)]; };
describe('Noel prices', () => {
  const ask = async t => { await t.say('/start'); await t.press('Giá Noel'); await t.press('Nitro Boost'); await t.press('Trial 3 tháng'); await t.press('Đặt giá này'); };

  it('creates the order only when the owner confirms, at the published price', async () => {
    const t = fixture({ start: NOEL });
    await ask(t);
    expect(t.shown()).toContain('Shop đã nhận yêu cầu');
    expect(t.code()).toBeUndefined();
    expect(t.owner.shown()).toContain('chưa từng sử dụng Nitro');
    const approve = t.owner.last().params.reply_markup.inline_keyboard[0][0].callback_data, card = t.owner.last().params;
    // The buyer cannot confirm for themselves, with either button.
    await t.tap(approve); await t.tap(approve.replace('nok', 'ok'));
    expect(t.code()).toBeUndefined();
    expect(card.text).not.toContain('t.me');

    await t.owner.tap(approve);
    const order = getOrderByCode(t.code());
    expect(order).toMatchObject({ total_amount: 50000, product_name: 'Nitro Boost Trial 3 tháng · Giá Noel', fulfillment_mode: 'MANUAL', status: 'PENDING_PAYMENT', duration_months: 3 });
    expect(t.last()).toMatchObject({ method: 'sendPhoto', params: { chat_id: t.userId } });
    expect(t.owner.shown()).toContain(`Đã gửi QR cho khách · ${order.order_code}`);
    await t.owner.tap(approve);
    expect(db.prepare('SELECT COUNT(*) AS n FROM orders WHERE customer_id=?').get(t.customerId).n).toBe(1);
  });

  it('carries the conversation about a request both ways', async () => {
    const t = fixture({ start: NOEL });
    await ask(t);
    const request = t.owner.messages().at(-1), id = t.calls.findLastIndex(call => call === request) >= 0 && db.prepare("SELECT message_id AS id FROM telegram_shop_talk_links WHERE side='shop' AND telegram_id=?").get(String(t.userId)).id;
    await t.owner.say('Acc bạn tạo bao lâu rồi?', { reply_to_message: { message_id: id, from: { is_bot: true }, text: 'x' } });
    expect(t.calls.findLast(call => call.method === 'copyMessage').params.chat_id).toBe(t.userId);
    await t.say('Hơn 1 năm');
    expect(t.owner.shown()).toContain('Hơn 1 năm');
  });

  it('is only there while the sale runs, and an old screen or request cannot outlive it', async () => {
    const early = fixture();
    await early.say('/start');
    expect(early.buttons().some(button => button.text.includes('Noel'))).toBe(false);
    await early.tap('nask:0:0');
    expect(early.shown()).toContain('đã kết thúc');
    expect(early.owner.messages()).toHaveLength(0);

    const t = fixture({ start: Date.parse('2027-01-01T16:00:00Z') });
    await ask(t);
    const approve = t.owner.last().params.reply_markup.inline_keyboard[0][0].callback_data;
    t.advance(2 * 3600_000);
    await t.owner.tap(approve);
    expect(t.owner.shown()).toContain('đã kết thúc');
    expect(t.code()).toBeUndefined();
  });

  it('tells the buyer the truth when the request did not reach the owner', async () => {
    const t = fixture({ start: NOEL, telegram: (method, params) => (method === 'sendMessage' && params.chat_id === 777 ? new TelegramError(500) : undefined) });
    await ask(t);
    expect(t.shown()).toContain('Chưa làm được bước này');
  });
});

describe('Discord and website orders in Telegram', () => {
  const links = now => createTelegramLinks(db, { now });
  const discordOrder = (customerId, productName) => createOrder({ guildId: STORE_ONE_GUILD_ID, ticketId: createTicket({ guildId: STORE_ONE_GUILD_ID, channelId: `12345678901234567${customerId.slice(-1)}`, customerId, openedById: customerId }).id, ticketChannelId: '123456789012345678', customerId, productName, quantity: 1, totalAmount: 45000, orderLogChannelId: '1', createdById: customerId });

  it('opens after the one-time button from Discord, and closes from either side', async () => {
    const discord = '1138315103821889501', mine = discordOrder(discord, '<:cenar_ai:1535690659954958446> Gói của tôi \\(BHF\\)'), other = discordOrder('1138315103821889502', 'Gói người khác');
    const t = fixture(), stranger = fixture(), store = links(() => NOW);
    saveDelivery(mine.order_code, 'staff', 'mail@example.invalid', 'secret-pass', null, null, null, null, null, null);
    await t.say('/donhang'); await t.press('Đơn Discord, website');
    expect(t.shown()).toContain('/telegram');
    const token = store.issue(discord, 'binh.an');
    expect(JSON.stringify(db.prepare('SELECT * FROM telegram_link_codes').all())).not.toContain(token);
    await t.say(`/start l_${token}`);
    expect(t.shown()).toContain(mine.order_code);
    expect(t.shown()).toContain('Gói của tôi (BHF)');
    expect(t.shown()).not.toContain('cenar_ai');
    expect(t.shown()).toContain('binh.an');
    expect(t.shown()).toContain('Chờ thanh toán');
    expect(t.shown()).not.toContain(other.order_code);
    expect(JSON.stringify(t.calls)).not.toMatch(/secret-pass|mail@example\.invalid/);
    expect(t.buttons().find(button => button.url).url).toBe('https://cenarstore.xyz/orders');

    await stranger.say(`/start l_${token}`);
    expect(stranger.shown()).toContain('đã hết hạn hoặc đã dùng');
    await stranger.tap('web:0'); await stranger.tap(`view:${mine.order_code}`);
    expect(stranger.shown()).not.toContain('Gói của tôi');

    await t.press('Ngắt nối');
    expect(t.shown()).toContain('/telegram');
    await t.say(`/start l_${store.issue(discord, 'binh.an')}`);
    expect(store.removeDiscord(discord)).toBe(true);
    await t.tap('web:0');
    expect(t.shown()).not.toContain(mine.order_code);
  });

  it('refuses an old button and moves the link to the newest Telegram account', () => {
    let clock = NOW;
    const store = links(() => clock), old = store.issue('1138315103821889503', 'a');
    clock += 11 * 60_000;
    expect(store.redeem(old, 1)).toBeNull();
    for (const bad of ['', undefined, 'x'.repeat(32), "' OR 1=1 --"]) expect(store.redeem(bad, 1)).toBeNull();
    store.redeem(store.issue('1138315103821889503', 'a'), 1);
    store.redeem(store.issue('1138315103821889503', 'a'), 2);
    expect(store.of(1)).toBeNull();
    expect(store.of(2)).toMatchObject({ discordId: '1138315103821889503' });
    store.redeem(store.issue('1138315103821889504', 'b'), 2);
    expect(store.of(2)).toMatchObject({ discordId: '1138315103821889504' });
  });
});

describe('collaborators in Telegram', () => {
  const CTV = '1138315103821889601';
  const linkCtv = async t => { await t.say(`/start l_${createTelegramLinks(db, { now: () => NOW }).issue(CTV, 'ctv.lan')}`); };
  it('shows the CTV page only to a linked account with the role, page by page', async () => {
    const t = fixture();
    await t.say('/ctv');
    expect(t.shown()).toContain('dành cho CTV'); expect(t.shown()).toContain('/telegram');
    expect(t.buttons().find(button => button.url).url).toBe('https://cenarstore.xyz/ctv');
    await linkCtv(t); await t.say('/ctv');
    expect(t.shown()).toContain('dành cho CTV');
    setCustomerCtvStatus(STORE_ONE_GUILD_ID, CTV, true);
    const { code } = getOrCreateReferralCode(STORE_ONE_GUILD_ID, CTV);
    for (let i = 0; i < 6; i += 1) {
      const buyer = `11383151038218897${String(i).padStart(2, '0')}`, channelId = `ctv-tele-${i}`;
      const order = createOrder({ guildId: STORE_ONE_GUILD_ID, ticketId: createTicket({ guildId: STORE_ONE_GUILD_ID, channelId, customerId: buyer, openedById: buyer }).id, ticketChannelId: channelId, customerId: buyer, productName: `Gói <số> ${i}`, quantity: 1, totalAmount: 100000, orderLogChannelId: '1', createdById: buyer });
      expect(attachReferral(order, { code })).toMatchObject({ ok: true, kind: 'CTV' });
    }
    await t.say('/start'); await t.press('Hoa hồng CTV');
    expect(t.shown()).toContain(code); expect(t.shown()).toContain('Đang chờ: 30.000đ'); expect(t.shown()).toContain('Gói &lt;số&gt;');
    expect(t.buttons().find(button => button.text.includes('Rút tiền')).url).toBe('https://cenarstore.xyz/account/ctv');
    await t.press('Cũ hơn'); await t.press('Mới hơn');
    setCustomerCtvStatus(STORE_ONE_GUILD_ID, CTV, false);
    await t.tap('ctv:0');
    expect(t.shown()).not.toContain(code);
  });
  it('remembers the link a buyer came from and records it on their order', async () => {
    setCustomerCtvStatus(STORE_ONE_GUILD_ID, CTV, true);
    const { code } = getOrCreateReferralCode(STORE_ONE_GUILD_ID, CTV), t = fixture({ products: () => listShopProducts({ websiteUrl: 'https://cenarstore.xyz' }), supplierPacks: false });
    await t.say('/start ctv_REF_ZZZZZZ');
    expect(t.shown()).toContain('không đúng');
    await t.say(`/start ctv_${code}`);
    expect(db.prepare('SELECT referrer_id AS id,source FROM referral_bindings WHERE customer_id=?').get(t.customerId)).toEqual({ id: CTV, source: 'TELEGRAM' });
    t.advance(11_000); await t.say('netflix');
    await t.tap(t.buttons().find(button => button.callback_data?.startsWith('item:')).callback_data);
    await t.press('Mua ngay'); await t.press('Đồng ý');
    expect(db.prepare('SELECT referrer_id AS id,kind,rate_bp AS bp,source FROM order_referrals WHERE order_code=?').get(t.code())).toEqual({ id: CTV, kind: 'CTV', bp: 500, source: 'TELEGRAM' });
  });
});

describe('order states', () => {
  it('reads refunds and warranty before the delivery, like the website', () => {
    const state = (status, deliveryStatus = null, hasGoods = false) => views.orderState({ status, deliveryStatus, hasGoods });
    expect(state('REFUND_PENDING', 'DELIVERED')).toBe('review');
    for (const status of ['WARRANTY_OPEN', 'WARRANTY']) { expect(state(status, 'DELIVERED')).toBe('warranty'); expect(state(status)).toBe('warranty'); }
    expect(state('PENDING')).toBe('unpaid');
    expect([state('COMPLETED'), state('PROCESSING', 'DELIVERED'), state('PROCESSING', 'PURCHASED', true), state('PROCESSING'), state('REFUNDED', 'DELIVERED'), state('PROCESSING', 'REVIEW')])
      .toEqual(['done', 'done', 'ready', 'working', 'closed', 'review']);
    const order = { orderCode: 'CN_123456', productName: 'Gói', totalAmount: 1000, createdAt: new Date(NOW).toISOString() }, ui = createUi(null, false);
    const text = linkedOrdersView(ui, { discordName: 'a' }, [{ ...order, status: 'WARRANTY_OPEN' }, { ...order, status: 'REFUND_PENDING' }, { ...order, status: 'PENDING' }], 0, false).caption;
    for (const words of ['Đang bảo hành', 'Đang hoàn tiền', 'Chờ thanh toán']) expect(text).toContain(words);
    expect(text).not.toContain('Đang chuẩn bị hàng');
  });
});

describe('/telegram on Discord', () => {
  it('answers privately with a one-time button, and only while the bot is on', async () => {
    const { data, execute } = await import('../src/commands/telegram.js'), { config } = await import('../src/config.js');
    const reply = vi.fn(async payload => payload), saved = config.guildId;
    const run = (guildId = STORE_ONE_GUILD_ID, unlink = false) => execute({ guildId, user: { id: '1138315103821889505', username: 'an' }, options: { getBoolean: () => unlink }, reply });
    const text = () => JSON.stringify(reply.mock.lastCall[0].components.map(part => part.toJSON()));
    expect(data.toJSON()).toMatchObject({ name: 'telegram', options: [{ name: 'huy_noi', required: false }] });
    try {
      config.guildId = STORE_ONE_GUILD_ID;
      await run('1'); expect(text()).toContain('chỉ dùng cho server');
      await run(); expect(text()).toContain('tạm nghỉ');
      await run(STORE_ONE_GUILD_ID, true); expect(text()).toContain('Chưa có tài khoản Telegram');
      username.mockReturnValue('CenarStoreBot');
      await run();
      const token = /https:\/\/t\.me\/CenarStoreBot\?start=l_([\w-]{32})"/.exec(text())[1];
      expect(createTelegramLinks(db).redeem(token, 42)).toMatchObject({ discordId: '1138315103821889505' });
      await run(STORE_ONE_GUILD_ID, true); expect(text()).toContain('Đã ngắt');
      // Every answer is only visible to the person who asked.
      for (const [payload] of reply.mock.calls) expect(payload.flags & 64).toBe(64);
    } finally { config.guildId = saved; username.mockReturnValue(null); }
  });
});

describe('announcement channel', () => {
  const CHANNEL = -1001234567890;
  function newsroom() {
    const state = { type: 'channel', admin: true, members: new Set(), fail: null, post: null };
    return { ...state, telegram(method, params) {
      if (method === 'getMe') return { id: 42, username: 'CenarStoreBot' };
      if (method === 'getChat') return { id: CHANNEL, type: this.type, username: 'CenarNews' };
      if (method === 'getChatMember' && params.user_id === 42) return this.admin ? { status: 'administrator', can_post_messages: true } : { status: 'left' };
      if (method === 'getChatMember') return this.fail ?? (this.admin ? { status: this.members.has(params.user_id) ? 'member' : 'left' } : new TelegramError(400, { description: 'Bad Request: member list is inaccessible' }));
      if (method === 'sendAnimation' && params.chat_id === CHANNEL && this.post) return this.post();
      return undefined;
    } };
  }
  const open = () => { const news = newsroom(); return { news, t: fixture({ channelId: '@CenarNews', telegram: (...args) => news.telegram(...args) }) }; };
  const answer = t => t.calls.findLast(entry => entry.method === 'answerCallbackQuery').params;
  const posts = t => t.calls.filter(entry => entry.method === 'sendAnimation' && entry.params.chat_id === CHANNEL).map(entry => entry.params);

  it('reads the channel name in every usual form', () => {
    for (const value of ['@CenarNews', 'CenarNews', 't.me/CenarNews', 'https://t.me/CenarNews']) expect(channelTarget(value)).toBe('@CenarNews');
    expect(channelTarget('-1001234567890')).toBe('-1001234567890');
    for (const value of ['', undefined, 'https://t.me/+secret', '-123', 'a b']) expect(channelTarget(value)).toBeNull();
  });

  it('links the customers’ chat group from the home and support screens only when it is set', async () => {
    for (const value of ['@CenarChat', 'CenarChat', 't.me/CenarChat', 'https://t.me/CenarChat']) expect(groupLink(value)).toBe('https://t.me/CenarChat');
    expect(groupLink('https://t.me/+AbCdEfGh1234_-x')).toBe('https://t.me/+AbCdEfGh1234_-x');
    for (const value of ['', undefined, '-1001234567890', 'https://evil.example/CenarChat', 'a b']) expect(groupLink(value)).toBeNull();
    const ui = createUi(null, false), urls = view => view.keyboard.flat().map(button => button.url).filter(Boolean), groupUrl = 'https://t.me/CenarChat';
    for (const view of [views.homeView, views.helpView]) {
      expect(urls(view(ui, { groupUrl }))).toEqual([groupUrl]);
      expect(urls(view(ui, {}))).toEqual([]);
    }
    const t = fixture({ groupUrl });
    await t.say('/start');
    expect(JSON.stringify(t.calls)).toContain(groupUrl);
  });

  it('shows prices only to members, then continues where the buyer stopped', async () => {
    const { t, news } = open();
    await t.say('/start');
    expect(t.shown()).not.toContain('kênh thông báo');
    await t.say('capcut');
    expect(t.shown()).toContain('Vào kênh Cenar để xem bảng giá');
    expect(JSON.stringify(t.last().params)).not.toContain(NAME);
    expect(t.buttons().slice(0, 2)).toMatchObject([{ text: expect.stringContaining('Tham gia kênh'), url: 'https://t.me/CenarNews' }, { text: expect.stringContaining('Tôi đã tham gia'), callback_data: 'joined' }]);
    // The button is checked with Telegram, not trusted.
    await t.press('Tôi đã tham gia');
    expect(answer(t)).toMatchObject({ show_alert: true, text: expect.stringContaining('chưa vào kênh') });
    expect(t.shown()).toContain('Vào kênh Cenar');
    news.members.add(t.userId);
    await t.press('Tôi đã tham gia');
    expect(t.shown()).toContain('1 gói khớp “capcut”');
    await t.press(NAME); await t.press('Mua ngay');
    // Leaving before the order is created is noticed even though the last check is recent.
    news.members.clear();
    await t.press('Đồng ý');
    expect(t.shown()).toContain('Vào kênh Cenar');
    expect(t.code()).toBeUndefined();
    news.members.add(t.userId);
    await t.press('Tôi đã tham gia');
    expect(t.code()).toMatch(/^CN_/);
    // A buyer who left can still reach an existing order.
    news.members.clear(); t.advance(11 * 60_000);
    await t.tap(`view:${t.code()}`);
    expect(t.shown()).toContain(t.code());
    await t.tap('shop');
    expect(t.shown()).toContain('Vào kênh Cenar');
  });

  it('refuses a group, and tells only the owner what to fix', async () => {
    const { t, news } = open();
    news.type = 'supergroup';
    await t.say('/muahang');
    expect(t.shown()).toContain('chưa kiểm tra được kênh');
    await t.owner.say('/start');
    const ownerHome = () => t.calls.findLast(entry => entry.params.chat_id === 777 && entry.params.caption).params.caption;
    expect(ownerHome()).toContain('đang là nhóm');
    news.type = 'channel'; news.admin = false;
    await t.owner.say('/start');
    expect(ownerHome()).toContain('chưa là quản trị viên');
    expect(t.shop.health().channel).toBe('BOT_NOT_ADMIN');
    await t.say('/start');
    expect(t.shown()).not.toContain('quản trị viên');
    news.admin = true; news.members.add(t.userId); t.advance(31_000);
    await t.say('/muahang');
    expect(t.shown()).toContain('Bạn muốn mua gì?');
    // Losing the admin right later closes the price list again, and it recovers by itself.
    news.admin = false; t.advance(6 * 60_000);
    await t.say('/muahang');
    expect(t.shown()).toContain('chưa kiểm tra được kênh');
    news.admin = true; t.advance(31_000);
    await t.shop.tick();
    expect(t.shop.health().channel).toBe('READY');
  });

  it('keeps a known member in during a network failure, but nobody new', async () => {
    const { t, news } = open();
    news.members.add(t.userId);
    await t.say('/muahang');
    news.fail = new TelegramError('NETWORK'); t.advance(6 * 60_000);
    await t.say('/muahang');
    expect(t.shown()).toContain('Bạn muốn mua gì?');
    const other = open();
    other.news.fail = new TelegramError('NETWORK');
    await other.t.say('/muahang');
    expect(other.t.shown()).toContain('chưa kiểm tra được kênh');
  });

  it('announces paid orders from the website, Discord and Telegram without naming anyone', async () => {
    const { t, news } = open();
    news.members.add(t.userId);
    const paid = (source, productName, customerId = '900000000000000001') => {
      const channelId = `${source}-${++sequence}-${Date.now()}`;
      const ticket = createTicket({ guildId: STORE_ONE_GUILD_ID, channelId, customerId, openedById: customerId, ticketType: 'ORDER', supportSource: source });
      const order = createOrder({ guildId: STORE_ONE_GUILD_ID, ticketId: ticket.id, ticketChannelId: channelId, customerId, productName, quantity: 1, totalAmount: 73000, orderLogChannelId: '1514607026247045121', createdById: customerId });
      return order.order_code;
    };
    const settle = code => recordOrderPayment({ orderCode: code, provider: 'PAYOS', amount: 73000, transactionId: `tx-${code}`, paymentLinkId: null });
    const old = paid('WEBSITE_ORDER', 'Đơn cũ');
    settle(old);
    db.prepare("INSERT OR IGNORE INTO telegram_shop_notices SELECT order_code,NULL,'2026-01-01' FROM orders WHERE order_code<>?").run(old);
    db.prepare("UPDATE orders SET paid_at='2026-11-01T00:00:00.000Z' WHERE order_code=?").run(old);
    await t.shop.tick(); await t.shop.tick();
    expect(posts(t)).toHaveLength(0);

    const web = paid('WEBSITE_ORDER', '<:cenar_ai:1535690659954958446> Gói <web> 1 năm'), discord = paid('DISCORD_ORDER', 'Spotify cho khach@example.com'), unpaid = paid('DISCORD_ORDER', 'Chưa trả tiền');
    settle(web);
    await t.shop.tick(); await t.shop.tick();
    settle(discord);
    await t.shop.tick(); await t.shop.tick();
    const telegram = await buyToQr(t);
    pay(telegram);
    await t.shop.tick(); await t.shop.tick();
    const [first, second, third, ...rest] = posts(t);
    expect(rest).toHaveLength(0);
    expect(first).toMatchObject({ disable_notification: true, height: 420, caption: expect.stringContaining('Mua trên website') });
    expect(first.caption).toContain('Gói &lt;web&gt; 1 năm'); expect(first.caption).not.toContain('cenar_ai');
    expect(first.reply_markup.inline_keyboard[0][0].url).toBe('https://t.me/CenarStoreBot?start=shop');
    expect(second.caption).toContain('Mua trên Discord');
    expect(second.caption).toContain('Dịch vụ tại Cenar Store');
    expect(third.caption).toContain('Mua trên Telegram');
    expect(third.caption).toContain('Capcut Pro 30 Ngày');
    for (const post of [first, second, third]) {
      expect(post.caption).not.toMatch(/tg-emoji|@|73\.000|9000000|Bình|binh_an/);
      for (const code of [web, discord, telegram, unpaid]) expect(JSON.stringify(post)).not.toContain(code);
    }
  });

  it('retries a refused notice, and never repeats one whose reply was lost', async () => {
    const { t, news } = open();
    news.members.add(t.userId);
    const code = await buyToQr(t);
    pay(code);
    db.prepare("INSERT OR IGNORE INTO telegram_shop_notices SELECT order_code,NULL,'2026-01-01' FROM orders WHERE order_code<>?").run(code);
    news.post = () => new TelegramError(429, { retryAfter: 90 });
    await t.shop.tick(); await t.shop.tick();
    expect(posts(t)).toHaveLength(1);
    news.post = () => new TelegramError('NETWORK'); t.advance(91_000);
    await t.shop.tick();
    expect(posts(t)).toHaveLength(2);
    news.post = null; t.advance(10 * 60_000);
    await t.shop.tick();
    expect(posts(t)).toHaveLength(2);
  });
});

describe('the bot as the only voice of the shop', () => {
  const reply = messageId => ({ reply_to_message: { message_id: messageId, from: { is_bot: true }, text: 'CN_1234567890' } });
  const sentTo = (t, id, method) => t.calls.filter(c => c.method === method && String(c.params.chat_id) === String(id));

  it('carries a question to the owner and the answer back, also after a restart', async () => {
    const t = fixture();
    await t.say('/hotro');
    expect(t.shown()).toContain('bạn nhắn ngay tại chat này');
    await t.say('Đơn CN_1234567890 <lỗi> rồi shop', { message_id: 71 });
    const card = t.owner.last();
    expect(card.params.text).toContain('Đơn CN_1234567890 &lt;lỗi&gt; rồi shop');
    expect(card.params.text).toContain('<b>Bình &lt;An&gt;</b> <code>@binh_an</code>');
    expect(sentTo(t, t.userId, 'setMessageReaction')[0].params.message_id).toBe(71);
    const link = db.prepare("SELECT message_id AS id FROM telegram_shop_talk_links WHERE side='shop' AND telegram_id=?").get(String(t.userId));

    // Links live in the database. The quoted order code must not turn the answer into goods.
    const answer = { message_id: 801, text: 'Shop đang xem nhé', ...reply(link.id) };
    await t.restart().handleUpdate({ message: { ...answer, from: { id: 777, first_name: 'Tên Thật', username: 'ten_that', is_bot: false }, chat: { id: 777, type: 'private' } } });
    const [copy] = sentTo(t, t.userId, 'copyMessage');
    expect(copy.params).toMatchObject({ from_chat_id: 777, message_id: 801, reply_parameters: { message_id: 71 } });
    expect(copy.params.reply_markup.inline_keyboard.flat()[0].callback_data).toBe('help');
    const toBuyer = JSON.stringify(t.calls.filter(c => String(c.params.chat_id) === String(t.userId)));
    expect(toBuyer).not.toMatch(/Tên Thật|ten_that|tg:\/\/user|forwardMessage/);

    // Replying to the answer reaches the owner even when support was closed in between.
    await t.say('/start');
    const answerId = db.prepare("SELECT message_id AS id FROM telegram_shop_talk_links WHERE side='buyer' AND telegram_id=?").get(String(t.userId)).id;
    await t.say('Cảm ơn shop', { message_id: 72, ...reply(answerId) });
    expect(t.owner.last().params).toMatchObject({ text: expect.stringContaining('Cảm ơn shop'), reply_parameters: { message_id: 801 } });
  });

  it('returns to searching when the buyer leaves support, and takes photos at any time', async () => {
    const t = fixture();
    await t.say('/hotro'); await t.press('Trang chủ');
    await t.say('capcut 30 ngày');
    expect(t.buttons().some(b => b.text.includes(NAME))).toBe(true);
    expect(t.owner.messages()).toHaveLength(0);
    for (const id of [81, 82, 83]) await t.say(undefined, { message_id: id, media_group_id: 'bill', photo: [{}] });
    expect(t.owner.messages()).toHaveLength(1);
    expect(sentTo(t, 777, 'copyMessage').map(c => c.params.message_id)).toEqual([81, 82, 83]);
    expect(sentTo(t, 777, 'copyMessage').every(c => c.params.from_chat_id === t.userId)).toBe(true);
  });

  it('says so when a message did not arrive, and limits a flood', async () => {
    let failure = new TelegramError('NETWORK');
    const t = fixture({ telegram: (method, params) => (failure && ((method === 'sendMessage' && params.chat_id === 777) || (method === 'copyMessage' && params.chat_id !== 777)) ? failure : undefined) });
    await t.say('/hotro');
    await t.say('alo', { message_id: 91 });
    expect(t.shown()).toContain('có thể chưa tới shop');
    expect(sentTo(t, t.userId, 'setMessageReaction')).toHaveLength(0);
    failure = null;
    for (let i = 0; i < 16; i++) { t.advance(5_000); await t.say(`tin ${i}`, { message_id: 100 + i }); }
    expect(t.owner.messages().filter(c => c.params.text.includes('Khách nhắn'))).toHaveLength(15);
    expect(t.shown()).toContain('chờ vài phút');
    const card = db.prepare("SELECT message_id AS id FROM telegram_shop_talk_links WHERE side='shop' AND telegram_id=? ORDER BY message_id DESC").get(String(t.userId)).id;
    failure = new TelegramError(403);
    await t.owner.say('trả lời', reply(card));
    failure = null;
    expect(t.owner.shown()).toContain('Khách đang chặn bot');
  });

  it('lets the owner write first from an order card', async () => {
    const t = fixture(), code = await buyToQr(t);
    pay(code);
    await t.shop.tick();
    await t.owner.press('Nhắn khách');
    expect(t.owner.last().params.reply_markup).toMatchObject({ force_reply: true });
    const prompt = db.prepare("SELECT message_id AS id FROM telegram_shop_talk_links WHERE side='shop' AND telegram_id=?").get(String(t.userId)).id;
    await t.owner.say('Bạn chờ shop 10 phút nhé', { message_id: 901, ...reply(prompt) });
    expect(sentTo(t, t.userId, 'copyMessage')[0].params.message_id).toBe(901);
    expect(getOrderByCode(code).status).toBe('PROCESSING');
    expect(t.services.handOver).not.toHaveBeenCalled();
  });

  const CHANNEL = -1001234567890, GROUP = '@CenarChat';
  const online = (extra = () => undefined) => ({ channelId: '@CenarNews', groupUrl: 'https://t.me/CenarChat', telegram: (method, params) => extra(method, params) ?? ({
    getMe: { id: 42, username: 'cenar_bot' }, getChat: { id: CHANNEL, type: 'channel', username: 'CenarNews' }, getChatMember: { status: 'administrator', can_post_messages: true } }[method]) });
  const posted = t => t.calls.filter(c => /^(copyMessages?|send\w+)$/.test(c.method) && [CHANNEL, GROUP].includes(c.params.chat_id));

  it('posts an announcement only after a preview and a press, and never twice', async () => {
    const t = fixture(online());
    await t.owner.say('/thongbao');
    expect(t.owner.last().params.reply_markup).toMatchObject({ force_reply: true });
    await t.owner.say('Giảm giá cuối tuần');
    const preview = t.calls.findLast(c => c.method === 'sendAnimation');
    expect(preview.params).toMatchObject({ chat_id: 777, height: 420, caption: '🎁 <b>Giảm giá cuối tuần</b>' });
    expect(posted(t)).toHaveLength(0);
    const keys = t.owner.last().params.reply_markup.inline_keyboard.flat().map(b => b.text);
    expect(keys.join()).toMatch(/Đăng kênh và nhóm.*Chỉ kênh.*Chỉ nhóm.*Thông báo.*Hàng mới.*Ưu đãi.*Lưu ý.*Giữ nguyên bài gốc.*Soạn lại.*Bỏ/);
    const press = t.owner.last().params.reply_markup.inline_keyboard[0][0].callback_data;
    await t.owner.tap(press); await t.owner.tap(press);
    expect(posted(t).map(c => c.params.chat_id)).toEqual([CHANNEL, GROUP]);
    expect(posted(t).every(c => c.method === 'sendAnimation' && c.params.caption === preview.params.caption && c.params.reply_markup.inline_keyboard.flat().some(b => b.url === 'https://cenarstore.xyz'))).toBe(true);
    expect(t.owner.shown()).toMatch(/https:\/\/t\.me\/CenarNews\/\d+/);
    expect(t.owner.shown()).toMatch(/https:\/\/t\.me\/CenarChat\/\d+/);
    // Nobody else can start or publish one.
    await t.say('/thongbao'); await t.tap('news'); await t.tap(press);
    expect(posted(t)).toHaveLength(2);
  });

  it('keeps the button for a refused place, and removes it when the result is unknown', async () => {
    let error = new TelegramError(403);
    const t = fixture(online((method, params) => (method === 'sendAnimation' && params.chat_id === GROUP ? error : undefined)));
    await t.owner.say('/thongbao'); await t.owner.say('Tin mới');
    await t.owner.press('Đăng kênh và nhóm');
    expect(t.owner.shown()).toContain('Đã đăng kênh');
    expect(t.owner.shown()).toContain('Chưa đăng được nhóm: bot chưa ở đó');
    error = new TelegramError('NETWORK');
    await t.owner.press('Đăng nhóm');
    expect(t.owner.shown()).toContain('Chưa rõ nhóm đã có tin chưa');
    expect(t.owner.last().params.reply_markup.inline_keyboard).toEqual([]);
    expect(posted(t).filter(c => c.params.chat_id === CHANNEL)).toHaveLength(1);
  });

  it('sets out the words as title, text, lists and prices without changing them', () => {
    const ui = createUi(null, false);
    expect(newsText(ui, 'sale', 'Ưu đãi <cuối tuần>\n\nChỉ 2 ngày\n- CapCut Pro 30 ngày: 99k -> 65k\n• Canva: 1.200.000đ\n\nHotline 0901.234.567, 100 đơn đầu\nhttps://cenarstore.xyz/a?b=99k'))
      .toBe('🎁 <b>Ưu đãi &lt;cuối tuần&gt;</b>\n\nChỉ 2 ngày\n<blockquote>✅ CapCut Pro 30 ngày: <s>99k</s> → <b>65k</b>\n✅ Canva: <b>1.200.000đ</b></blockquote>\nHotline 0901.234.567, 100 đơn đầu\nhttps://cenarstore.xyz/a?b=99k');
    expect(newsText(ui, 'tin', '🔥 Tin nóng')).toBe('<b>🔥 Tin nóng</b>');
    // A long first line is a paragraph, so the kind names the announcement.
    expect(newsText(ui, 'luuy', 'a'.repeat(91))).toContain(`<b>Lưu ý</b>\n\n${'a'.repeat(91)}`);
  });

  it('changes the look on request and posts exactly the look that was previewed', async () => {
    let failure;
    const t = fixture(online((method, params) => (method === 'sendAnimation' && params.chat_id === 777 ? failure : undefined)));
    await t.owner.say('/thongbao'); await t.owner.say('Về hàng rồi nhé', { message_id: 9201 });
    const mine = () => t.calls.filter(c => c.params.chat_id === 777 && /^(copyMessage|sendAnimation)$/.test(c.method)).at(-1);
    expect(mine().params.caption).toMatch(/^📦/);
    const old = t.owner.last().params.reply_markup.inline_keyboard.flat();
    await t.owner.press('Mẫu Thông báo');
    expect(mine().params.caption).toBe('🚀 <b>Về hàng rồi nhé</b>');
    expect(t.calls.filter(c => c.method === 'deleteMessage' && c.params.chat_id === 777)).toHaveLength(2);
    // A look that could not be shown is not the one that gets posted.
    const keys = t.owner.last().params.reply_markup.inline_keyboard.flat(), tap = name => t.owner.tap(keys.find(b => b.text.includes(name)).callback_data);
    failure = new TelegramError('NETWORK');
    await tap('Lưu ý');
    failure = undefined;
    await tap('Chỉ kênh');
    expect(posted(t).map(c => c.params.caption)).toEqual(['🚀 <b>Về hàng rồi nhé</b>']);
    // Half posted: the look stays the same everywhere.
    const before = t.calls.length;
    await t.owner.tap(old.find(b => b.text.includes('Lưu ý')).callback_data);
    expect(t.calls.slice(before).map(c => c.method)).toEqual(['answerCallbackQuery']);
  });

  it('keeps the owner\'s own photo, styling and long text', async () => {
    const t = fixture(online());
    const announce = async (text, extra) => { await t.owner.say('/thongbao'); await t.owner.say(text, extra); await t.owner.press('Chỉ kênh'); return posted(t).at(-1); };
    const photo = await announce(undefined, { message_id: 9301, photo: [{}], caption: 'Sale Tết\n- Canva 99k' });
    expect(photo).toMatchObject({ method: 'copyMessage', params: { from_chat_id: 777, caption: '🎁 <b>Sale Tết</b>\n\n<blockquote>✅ Canva <b>99k</b></blockquote>' } });
    const styled = await announce('Tin đậm', { message_id: 9302, entities: [{ type: 'bold', offset: 0, length: 3 }] });
    expect(styled.method).toBe('copyMessage');
    expect(styled.params.caption).toBeUndefined();
    const long = await announce(`Tin dài\n${'nội dung '.repeat(150)}`, { message_id: 9303 });
    expect(long).toMatchObject({ method: 'sendMessage', params: { text: expect.stringMatching(/^🚀 <b>Tin dài<\/b>/) } });
  });

  it('never mistakes goods for an announcement', async () => {
    const t = fixture(online());
    db.prepare('DELETE FROM telegram_shop_notices').run();
    const code = await buyToQr(t).catch(() => null) ?? t.code();
    pay(code);
    await t.shop.tick();
    await t.owner.say('/thongbao');
    await t.owner.tap(`dgive:${code}`);
    await t.owner.say(GOODS);
    expect(t.owner.shown()).toContain('Xem lại trước khi gửi');
    expect(JSON.stringify(posted(t))).not.toContain('buyer@example');
    expect(t.calls.filter(c => c.method === 'copyMessage')).toHaveLength(0);
    // An album is posted as one, from the owner's originals.
    await t.owner.say('/thongbao');
    for (const id of [9101, 9102]) await t.owner.say(undefined, { message_id: id, media_group_id: 'news', photo: [{}] });
    expect(t.owner.shown()).toContain('album');
    await t.owner.press('Chỉ nhóm');
    expect(t.calls.filter(c => c.method === 'copyMessages').map(c => c.params)).toEqual([{ chat_id: GROUP, from_chat_id: 777, message_ids: [9101, 9102] }]);
  });
});

describe('animated emoji and media', () => {
  const stickers = () => Object.values(EMOJI).map((item, i) => ({ emoji: item.emoji, custom_emoji_id: String(9000 + i) }));
  it('ships artwork that meets Telegram limits', () => {
    const emojis = Object.values(EMOJI).map(item => item.emoji.replace(/\uFE0F/g, ''));
    expect(new Set(emojis).size).toBe(emojis.length);
    expect(emojis.length).toBeLessThanOrEqual(200);
    for (const slot of Object.keys(EMOJI)) {
      const file = fs.readFileSync(`assets/telegram/emoji/${slot}.webm`);
      expect(file.subarray(0, 4).toString('hex')).toBe('1a45dfa3');
      // Video stickers may be 256 KB, but custom emoji only 64 KB; one larger file refuses the whole pack.
      expect(file.length, slot).toBeLessThanOrEqual(64 * 1024);
    }
  });

  it('creates the pack once, then shows animated icons and coloured buttons', async () => {
    let created = null;
    const added = [];
    const t = fixture({ telegram: (method, params) => {
      if (method === 'getStickerSet') return created ? { stickers: stickers().slice(0, 50 + added.length) } : new TelegramError(400);
      if (method === 'createNewStickerSet') { created = params; return true; }
      if (method === 'addStickerToSet') { added.push(params); return true; }
      return undefined;
    } });
    await t.shop.preparePack('CenarShopBot');
    expect(created).toMatchObject({ user_id: 777, sticker_type: 'custom_emoji', name: expect.stringMatching(/^cenar_[a-f0-9]{10}_by_CenarShopBot$/) });
    expect(created.stickers.every(s => s.format === 'video')).toBe(true);
    // Telegram takes 50 at once; the others follow into the same pack.
    expect(created.stickers).toHaveLength(50);
    expect(added.map(item => item.sticker.emoji_list[0])).toEqual(Object.values(EMOJI).slice(50).map(item => item.emoji));
    expect(added.every(item => item.name === created.name && item.user_id === 777)).toBe(true);
    await t.say('/start');
    // The shop name is spelled with its own ten letters, in order.
    const letter = n => 9000 + Object.keys(EMOJI).indexOf(`name_${n}`);
    expect([...t.shown().split('\n')[0].matchAll(/emoji-id="(\d+)"/g)].map(m => Number(m[1]))).toEqual(Array.from({ length: 10 }, (_, i) => letter(i + 1)));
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
    expect(t.shown()).toMatch(/^<b>CENAR STORE<\/b>\n/);
    expect(t.buttons()[0].text).toBe('🛒 Mua hàng');
    expect(t.shop.health().customEmoji).toBe(rejects ? 'REJECTED' : 'OWNER_NEEDS_PREMIUM');
  });

  it('tries again soon after a lost connection, and adds only what is missing', async () => {
    let clock = 0, online = false, count = 51;
    const added = [], call = vi.fn(async (method, params) => {
      if (!online) throw new TelegramError('NETWORK');
      if (method === 'addStickerToSet') { added.push(params.sticker.sticker); count++; return true; }
      return { stickers: stickers().slice(0, count) };
    });
    const pack = createEmojiPack({ call, ownerId: 5, now: () => clock, log: { log() {}, warn() {} }, readFile: () => Buffer.from('x') });
    await pack.prepare('Bot');
    expect(pack.status()).toBe('FAILED');
    clock = 19_000; await pack.prepare('Bot');
    expect(call).toHaveBeenCalledTimes(1);
    online = true; clock = 21_000; await pack.prepare('Bot');
    expect(added).toEqual([`attach://${Object.keys(EMOJI)[51]}`]);
    expect(pack.status()).toBe('READY');
  });

  it('says when Telegram refuses the artwork, with the reason in the log', async () => {
    let clock = 0;
    const warn = vi.fn(), call = vi.fn(async method => { throw new TelegramError(400, { description: method === 'createNewStickerSet' ? 'Bad Request: file is too big' : 'Bad Request: STICKERSET_INVALID' }); });
    const pack = createEmojiPack({ call, ownerId: 5, now: () => clock, log: { log() {}, warn }, readFile: () => Buffer.from('x') });
    await pack.prepare('Bot');
    expect(pack.status()).toBe('REFUSED');
    expect(warn.mock.calls[0].join(' ')).toContain('file is too big');
    clock = 60_000; await pack.prepare('Bot');
    expect(call).toHaveBeenCalledTimes(2);
  });

  it('leaves no ordinary emoji in the private chat once the pack is ready', () => {
    const ui = createUi({ id: slot => (EMOJI[slot] ? '1' : undefined) }, true), left = text => text.replace(/<tg-emoji.*?<\/tg-emoji>/g, '').match(/\p{Extended_Pictographic}/gu);
    const offer = { ref: 'a'.repeat(12), name: NAME, unitPriceVnd: 1000, stock: 9, category: 'Sáng tạo', termLabel: '30 ngày', warrantyLabel: 'BH', accountForm: 'x', comparisonDisclosure: 'y' };
    const order = { orderCode: 'CN_123456', productName: NAME, quantity: 1, totalAmount: 1000, status: 'PENDING_PAYMENT', paymentStatus: 'UNPAID', hasDelivery: true };
    const all = [views.homeView(ui, { waiting: 1, claims: 1, channel: 'NOT_SET', groupUrl: 'https://t.me/a', websiteUrl: 'https://a.vn' }), views.joinView(ui, { url: 'https://t.me/a' }), views.groupsView(ui, views.groupOffers([offer])), views.searchView(ui, 'x', []),
      views.itemView(ui, offer, 5), views.quoteView(ui, { ...offer, quoteId: 'a', productName: NAME, totalPriceVnd: 1, quantity: 1 }, offer), views.helpView(ui, { canTalk: true, websiteUrl: 'https://a.vn', groupUrl: 'https://t.me/a' }),
      ...['unpaid', 'working', 'ready', 'review', 'warranty', 'done', 'closed'].map(state => views.orderView(ui, { ...order, canClaim: true }, state)), views.cancelView(ui, order), askView(ui, { code: 'CN_123456', productName: NAME }, new Date(NOW)), views.ordersView(ui, [order], 1, true),
      ...noelScreens(ui), linkedOrdersView(ui, null, [], 0, false, { websiteUrl: 'https://a.vn' }), linkedOrdersView(ui, { discordName: 'a' }, [{ ...order, createdAt: new Date(NOW).toISOString() }], 1, true, { websiteUrl: 'https://a.vn' })];
    for (const view of all) {
      expect(left(view.caption)).toBeNull();
      for (const button of view.keyboard.flat()) expect(left(button.text)).toBeNull();
    }
    expect(views.itemView(ui, offer, 5).keyboard[0].map(button => Boolean(button.icon_custom_emoji_id))).toEqual([true, false, true]);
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
  const ui = { e: () => '🛒', name: () => '🍀'.repeat(10), button: (icon, text, action, style) => ({ text, ...action, style }) };
  it('keeps every screen inside caption and button limits with the longest copy', () => {
    const long = 'Rất dài & <đặc biệt> '.repeat(60);
    const offer = { ref: 'a'.repeat(12), name: long, unitPriceVnd: 99999999, stock: 999, category: 'AI', termLabel: long, warrantyLabel: long, accountForm: long, comparisonDisclosure: long };
    const order = { orderCode: 'CN_12345678901234567890', productName: long, quantity: 10, totalAmount: 99999999, termLabel: long, warrantyLabel: long, status: 'PENDING_PAYMENT', paymentStatus: 'UNPAID' };
    const claimed = { ...order, code: order.orderCode, warrantyCount: 99, firstName: long, username: 'a'.repeat(64) };
    const groups = views.groupOffers(Array.from({ length: 30 }, (_, i) => ({ ...offer, name: `ChatGPT ${i} ${long}` })));
    const all = [views.homeView(ui, { firstName: long, waiting: 999, claims: 999, channel: 'BOT_NOT_ADMIN', groupUrl: 'https://t.me/CenarChat', websiteUrl: 'https://a.vn' }), views.joinView(ui, { url: 'https://t.me/CenarNews' }),
      views.noticeView(ui, { productName: long, listed: 1, quantity: 10, source: 'web', paidAt: new Date(NOW).toISOString() }, { shopUrl: 'https://t.me/a', websiteUrl: 'https://a.vn' }), views.groupsView(ui, groups), views.listView(ui, groups[0], 1), views.searchView(ui, long, groups[0].offers, 2), views.itemView(ui, offer, 5), views.itemView(ui, { ...offer, onWebsite: true, originalPriceVnd: 99999999, description: long, url: 'https://a.vn' }),
      views.quoteView(ui, { ...offer, quoteId: 'a'.repeat(36), productName: long, totalPriceVnd: 1, quantity: 10 }, offer), views.cancelView(ui, order), views.helpView(ui, {}), views.helpView(ui, { canTalk: true, websiteUrl: 'https://a.vn', groupUrl: 'https://t.me/CenarChat' }),
      ...['unpaid', 'working', 'ready', 'review', 'warranty', 'done', 'closed'].map(state => views.orderView(ui, { ...order, hasDelivery: true, canClaim: true, renewed: true }, state)),
      askView(ui, claimed, new Date(NOW)),
      views.paymentView(ui, order, { orderCode: order.orderCode, totalAmount: 1, expiresAt: new Date(NOW).toISOString() }), views.ordersView(ui, Array(5).fill(order), 1, true),
      views.goodsView(ui, { ...order, items: ['x'] }), views.itemView(ui, { ...offer, onWebsite: true, buyInChat: true, originalPriceVnd: 99999999, description: long, url: 'https://a.vn' }, 5),
      ...noelScreens(ui), linkedOrdersView(ui, null, [], 0, false, { websiteUrl: 'https://a.vn' }), linkedOrdersView(ui, { discordName: long.slice(0, 64) }, Array(5).fill({ ...order, createdAt: new Date(NOW).toISOString() }), 1, true, { websiteUrl: 'https://a.vn' })];
    // The owner's screens are ordinary messages, which may hold 4,096 characters.
    const messages = [claimView(ui, claimed, { text: '&'.repeat(3000), until: new Date(NOW) }), confirmView(ui, claimed, true), confirmView(ui, claimed, false), resultView(ui, claimed, true), resultView(ui, claimed, false), claimListView(ui, Array(10).fill(claimed), 99)];
    for (const { text } of messages) expect(visible(text).length).toBeLessThanOrEqual(4096);
    for (const view of [...all, ...messages]) {
      if (view.caption) expect(visible(view.caption).length).toBeLessThanOrEqual(1024);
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
    expect(views.groupOffers([...products, ...listShopProducts()]).some(group => group.id === 'etc')).toBe(false);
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
