import { createHash } from 'node:crypto';
import QRCode from 'qrcode';
import sharp from 'sharp';
import { filterSupplierOffers, parseSupplierSearch } from '../utils/supplierAutobuyFinder.js';
import { noelPack, noelSale } from '../services/noelOffers.js';
import { bindReferral, ctvPage } from '../services/commissionService.js';
import { hasLiveCtvRole } from '../services/ctvService.js';
import { createTelegramLinks } from '../services/telegramLinkService.js';
import { STORE_ONE_GUILD_ID } from '../utils/locale.js';
import { telegramCustomerId } from '../utils/telegramCustomer.js';
import { createShopChannel } from './channel.js';
import { createEmojiPack, createUi, mediaFile } from './emoji.js';
import { createGuides } from './guides.js';
import { createNews, KINDS } from './news.js';
import { createNoelDesk, noelLowest, saleItemView, saleProductView, saleView } from './noel.js';
import { createOwnerDesk } from './owner.js';
import { createRefunds } from './refunds.js';
import { createWarranties } from './warranties.js';
import { createRenewals } from './renewals.js';
import { createTelegramStore } from './store.js';
import { createTalk } from './talk.js';
import * as views from './views.js';

const PARTY_EFFECT = '5046509860389126442';
const ANIMATIONS = { home: { duration: 10 }, work: { duration: 4 }, done: { duration: 3 }, order: { duration: 3, height: 420 },
  ...Object.fromEntries(Object.values(KINDS).map(kind => [kind.media, { duration: 3, height: 420 }])) };
/** Tết Đinh Mùi: the same days as the website's look (src/lib/season.ts there). */
const TET = [Date.parse('2027-01-01T00:00:00+07:00'), Date.parse('2027-02-21T00:00:00+07:00')];
export const isTet = time => time >= TET[0] && time < TET[1];
const MAX_UNPAID = 2;
const TICK_MS = 4000;
const PROBE_MS = 90 * 60_000;
const ORDER_CODE = /^CN_\d{6,20}$/;
const QUOTE_ID = /^[a-f0-9-]{36}$/i;
/** Screens with prices, and everything that leads to a new order. Existing orders stay open to everyone. */
const MEMBERS_ONLY = new Set(['shop', 'list', 'found', 'item', 'buy', 'ok', 'noel', 'nprod', 'nitem', 'nask']);
const COMMANDS = [['start', 'Mở shop'], ['muahang', 'Chọn gói'], ['donhang', 'Đơn của tôi'], ['hotro', 'Nhắn với shop'], ['huongdan', 'Hướng dẫn bằng video'], ['ctv', 'Hoa hồng CTV, đăng ký CTV']]
  .map(([command, description]) => ({ command, description }));
const OWNER_COMMANDS = [...COMMANDS, { command: 'don', description: 'Đơn chờ bạn giao' }, { command: 'baohanh', description: 'Đơn chờ bảo hành' }, { command: 'thongbao', description: 'Đăng thông báo bằng bot' }];
const ABOUT = 'Discord, AI, thiết kế, giải trí, game, cùng giá với website Cenar Store. Chọn gói, quét QR và nhận hàng ngay trong chat. Cần giúp thì nhắn shop tại đây.\n\nBấm Bắt đầu để mở shop.';

export async function renderQr(qrCode) {
  const code = await QRCode.toBuffer(qrCode, { width: 620, margin: 1, errorCorrectionLevel: 'M' });
  const qr = await sharp(code).resize(620, 620, { kernel: 'nearest' }).png().toBuffer();
  return sharp(mediaFile('qr-frame.png')).composite([{ input: qr, left: 140, top: 226 }]).png().toBuffer();
}

const FRIENDLY = {
  QUOTE_EXPIRED: ['clock', 'Báo giá đã hết hạn', 'Bạn mở lại gói để lấy giá mới nhé. Chưa có đơn nào được tạo.'],
  QUOTE_CHANGED: ['price', 'Giá hoặc điều kiện vừa đổi', 'Bạn mở lại gói để xem thông tin mới trước khi mua.'],
  OUT_OF_STOCK: ['package', 'Gói này vừa hết hàng', 'Chưa có khoản tiền nào bị trừ. Bạn chọn gói khác giúp shop nhé.'],
  PRODUCT_UNAVAILABLE: ['package', 'Gói này vừa hết hàng', 'Chưa có khoản tiền nào bị trừ. Bạn chọn gói khác giúp shop nhé.'],
  NOT_ELIGIBLE: ['info', 'Gói này đặt trên website nhé', 'Shop cần kiểm tra điều kiện của tài khoản Discord trước khi nhận đơn.'],
  PRODUCT_PAUSED: ['tools', 'Gói này đang tạm ngưng', 'Chưa có đơn nào được tạo. Bạn chọn gói khác giúp shop nhé.'],
  AUTOBUY_DISABLED: ['tools', 'Shop đang tạm dừng nhận đơn', 'Đơn đã thanh toán vẫn được xử lý. Bạn quay lại sau ít phút nhé.'],
  CUSTOMER_RESTRICTED: ['shield', 'Tài khoản này chưa thể đặt hàng', 'Bạn bấm Hỗ trợ để shop kiểm tra giúp.'],
  CUSTOMER_BLOCKED: ['shield', 'Tài khoản này chưa thể đặt hàng', 'Bạn bấm Hỗ trợ để shop kiểm tra giúp.'],
  PAYMENT_RECONCILIATION_REQUIRED: ['tools', 'Shop đang đối soát khoản tiền này', 'Vui lòng không chuyển thêm. Cần gấp thì bấm Hỗ trợ và gửi mã đơn.'],
  ORDER_NOT_PAYABLE: ['receipt', 'Đơn này không còn chờ thanh toán', 'Bạn mở Đơn của tôi để xem trạng thái mới nhất.'],
  DELIVERY_UNAVAILABLE: ['clock', 'Hàng chưa sẵn sàng', 'Shop sẽ gửi vào chat này khi chuẩn bị xong.'],
};
const itemRef = offer => createHash('sha256').update(offer.productKey).digest('hex').slice(0, 12);

/**
 * One private-chat storefront. Its price list is the website's and Discord's own
 * catalogue. `services` owns prices, orders, payments and goods; this module only
 * talks to people. Orders are automatic up to payment, then the owner hands the
 * goods over (owner.js), answers buyers (talk.js), confirms Noel prices (noel.js)
 * posts news (news.js) and settles warranty claims (warranties.js), always as the bot.
 */
export function createTelegramShop({ db, call, services, ownerId = null, channelId = null, groupUrl = null, websiteUrl = null,
  now = Date.now, log = console, sleep = ms => new Promise(resolve => { setTimeout(resolve, ms); }), qrImage = renderQr, probe = async () => {} }) {
  const store = createTelegramStore(db, { now });
  const pack = createEmojiPack({ call, ownerId, now, log });
  const talk = createTalk({ ownerId, store, call, now, log, present: (...args) => present(...args) });
  const desk = createOwnerDesk({ ownerId, store, services, call, now, log, present: (...args) => present(...args), write: talk.write, settle: async () => { await ticking; await tick(); } });
  const channel = createShopChannel({ target: channelId, call, store, now, log, publish: (...args) => publishNotice(...args) });
  const groupName = /^https:\/\/t\.me\/(\w+)$/.exec(groupUrl || '')?.[1];
  const news = createNews({ ownerId, call, now, log, channel, present: (...args) => present(...args), group: groupName ? { id: `@${groupName}`, url: groupUrl } : null,
    animate: (name, params) => withAnimation(name, (animation, files) => call('sendAnimation', { ...params, animation, ...size(name) }, { files })),
    buttons: (ui = createUi(null, false)) => views.shopButtons(ui, shopLinks(username)) });
  const noelDesk = createNoelDesk({ ownerId, store, services, call, talk, log, maxUnpaid: MAX_UNPAID, present: (...args) => present(...args), showPayment: (...args) => showPayment(...args) });
  const links = createTelegramLinks(db, { now });
  const guides = createGuides({ store, ownerId, call, log, present, screen });
  const renewals = createRenewals({ store, now, log, offers: () => offers(), send: (...args) => sendNew(...args), edit: (...args) => editTo(...args) });
  const refunds = createRefunds({ db, ownerId, store, call, now, log, websiteUrl, present: (...args) => present(...args), confirmed: services.refundConfirmed });
  const warranties = createWarranties({ ownerId, store, services, call, talk, now, log, present: (...args) => present(...args), screen: (...args) => screen(...args), showOrder: (...args) => showOrder(...args) });
  const wanted = new Map(), turns = new Map(), recent = new Map(), quoteTimes = new Map(), searches = new Map(), media = new Map();
  let running = false, username = null, status = 'STOPPED', animatedFrom = 0, animatedState = 'UNKNOWN', ticking = null, timer = null;

  // ── Sending ─────────────────────────────────────────────────────────────
  function asset(name) {
    const file = name === 'home' && isTet(now()) ? 'home-tet' : name;
    if (!media.has(file)) {
      const data = mediaFile(`${file}.mp4`);
      media.set(file, { data, fingerprint: createHash('sha256').update(data).digest('hex') });
    }
    return media.get(file);
  }
  const markup = view => ({ inline_keyboard: view.keyboard ?? [] });
  const hasCustom = view => /<tg-emoji /.test(view.caption ?? view.text ?? '');

  /** Renders with animated emoji first. A buyer always gets the ordinary version if Telegram refuses them. */
  async function present(build, send) {
    const ui = createUi(pack, now() >= animatedFrom);
    const view = build(ui);
    let sent;
    try { sent = await send(view); }
    catch (error) {
      if (error.code !== 400 || !ui.animated || /not modified|not found|can't be edited/i.test(error.description)) throw error;
      sent = await send(build(createUi(pack, false)));
      animatedFrom = now() + 30 * 60_000; animatedState = 'REJECTED';
      log.warn('[TELEGRAM-SHOP] CUSTOM_EMOJI_REJECTED');
      return sent;
    }
    if (ui.animated && hasCustom(view) && sent?.message_id) {
      const kept = [...(sent.caption_entities ?? []), ...(sent.entities ?? [])].some(entity => entity.type === 'custom_emoji');
      if (!kept) { animatedFrom = now() + 6 * 3600_000; }
      const next = kept ? 'ACTIVE' : 'OWNER_NEEDS_PREMIUM';
      if (next !== animatedState) log.log('[TELEGRAM-SHOP] CUSTOM_EMOJI', next);
      animatedState = next;
    }
    return sent;
  }
  /** Uploads each animation once, then reuses Telegram's own copy. */
  async function withAnimation(name, send) {
    const { data, fingerprint } = asset(name);
    const fileId = store.media(name, fingerprint);
    const upload = async () => {
      const sent = await send(`attach://${name}`, { [name]: { data, name: `${name}.mp4`, type: 'video/mp4' } });
      if (sent?.animation?.file_id) store.saveMedia(name, fingerprint, sent.animation.file_id);
      return sent;
    };
    if (!fileId) return upload();
    try { return await send(fileId); }
    catch (error) {
      if (error.code !== 400 || !/file identifier|file_id|wrong remote file/i.test(error.description)) throw error;
      store.forgetMedia(name);
      return upload();
    }
  }
  const size = name => ({ width: 960, height: 540, ...ANIMATIONS[name] });
  async function sendNew(chatId, build, { qr, effect } = {}) {
    return present(build, view => {
      const common = { chat_id: chatId, caption: view.caption, parse_mode: 'HTML', reply_markup: markup(view), ...(effect ? { message_effect_id: effect } : {}) };
      if (view.media === 'qr') return call('sendPhoto', { ...common, photo: 'attach://qr' }, { files: { qr: { data: qr, name: 'cenar-qr.png', type: 'image/png' } } });
      return withAnimation(view.media, (animation, files) => call('sendAnimation', { ...common, animation, ...size(view.media) }, { files }));
    });
  }
  async function editTo(chatId, messageId, build, { qr, currentMedia } = {}) {
    return present(build, view => {
      const target = { chat_id: chatId, message_id: messageId, reply_markup: markup(view) };
      const text = { caption: view.caption, parse_mode: 'HTML' };
      if (view.media === 'qr') return call('editMessageMedia', { ...target, media: { type: 'photo', media: 'attach://qr', ...text } },
        { files: { qr: { data: qr, name: 'cenar-qr.png', type: 'image/png' } } });
      if (view.media === currentMedia) return call('editMessageCaption', { ...target, ...text });
      return withAnimation(view.media, (animation, files) => call('editMessageMedia',
        { ...target, media: { type: 'animation', media: animation, ...text, ...size(view.media) } }, { files }));
    });
  }
  /** Telegram does not allow a bot's animated emoji in channels, so the banner carries the motion there. */
  const shopLinks = botName => ({ shopUrl: botName ? `https://t.me/${botName}?start=shop` : null, websiteUrl });
  function publishNotice(chatId, order, botName) {
    const view = views.noticeView(createUi(null, false), order, shopLinks(botName));
    return withAnimation(view.media, (animation, files) => call('sendAnimation', { chat_id: chatId, animation, caption: view.caption, parse_mode: 'HTML',
      reply_markup: markup(view), disable_notification: true, ...size(view.media) }, { files }));
  }
  const remove = (chatId, messageId) => call('deleteMessage', { chat_id: chatId, message_id: messageId }).catch(() => {});

  /** Navigation lives in one message. Order cards and goods are never overwritten by it. */
  async function screen(ctx, build, options = {}) {
    const previous = store.screen(ctx.userId);
    const mediaName = build(createUi(null, false)).media;
    if (ctx.messageId && previous?.messageId === ctx.messageId) {
      try {
        await editTo(ctx.chatId, ctx.messageId, build, { ...options, currentMedia: previous.media });
        store.saveScreen(ctx.userId, ctx.messageId, mediaName);
        return ctx.messageId;
      } catch (error) {
        if (/not modified/i.test(error.description)) return ctx.messageId;
        if (error.code !== 400) throw error;
      }
    }
    const sent = await sendNew(ctx.chatId, build, options);
    store.saveScreen(ctx.userId, sent.message_id, mediaName);
    if (previous?.messageId && previous.messageId !== sent.message_id) void remove(ctx.chatId, previous.messageId);
    return sent.message_id;
  }

  // ── Catalog ─────────────────────────────────────────────────────────────
  async function offers() {
    // Supplier packs are optional; the live shop lists none.
    const packs = (await services.offers?.() ?? []).filter(offer => offer.available && offer.deliveryMode !== 'manual' && Number.isSafeInteger(offer.unitPriceVnd));
    return [...services.products(), ...packs].map(offer => ({ ...offer, ref: itemRef(offer) }));
  }
  const scope = ctx => ({ customerId: ctx.customerId });
  const showGone = ctx => screen(ctx, ui => views.messageView(ui, 'package', 'Gói này vừa hết hàng', 'Bạn chọn gói khác giúp shop nhé.', { icon: 'cart', text: 'Xem gói khác', data: 'shop' }));

  async function search(ctx, term, page = 0) {
    let found;
    try { found = filterSupplierOffers(await offers(), parseSupplierSearch(term)); }
    catch (error) { if (error.code !== 'INVALID_SEARCH') throw error; found = []; }
    if (searches.size > 2000) searches.clear();
    searches.set(ctx.userId, term);
    return screen(ctx, ui => views.searchView(ui, term, found, page));
  }

  // ── Orders ──────────────────────────────────────────────────────────────
  const rowState = row => views.orderState({ ...row, hasGoods: Boolean(row.hasGoods) });
  const forCard = order => ({ ...order, ...warranties.about(order.orderCode), ...(order.status === 'REFUND_PENDING' ? { refundCaseId: refunds.openCase(order.orderCode) } : {}) });
  const orderStateFrom = order => views.orderState({ ...order, hasGoods: order.hasDelivery });
  async function showOrder(ctx, code, order) {
    order = forCard(order ?? await services.order({ ...scope(ctx), orderCode: code }));
    const state = orderStateFrom(order), card = store.order(code);
    const build = ui => views.orderView(ui, order, state);
    if (ctx.messageId && card?.message_id === ctx.messageId) {
      try {
        await editTo(ctx.chatId, ctx.messageId, build, { currentMedia: card.shown_state === state && state !== 'unpaid' ? views.STATE_MEDIA[state] : null });
      } catch (error) { if (!/not modified/i.test(error.description)) throw error; }
      store.saveOrderCard(code, ctx.messageId, state);
      return;
    }
    await screen(ctx, build);
  }
  async function showPayment(ctx, code, payment) {
    payment ??= await services.pay({ ...scope(ctx), orderCode: code });
    const order = await services.order({ ...scope(ctx), orderCode: code });
    if (payment.paid || !payment.qrCode) return showOrder(ctx, code, order);
    const image = await qrImage(payment.qrCode), card = store.order(code);
    // Always post a fresh card: its QR stays put while the buyer keeps browsing.
    const sent = await sendNew(ctx.chatId, ui => views.paymentView(ui, order, payment), { qr: image });
    store.saveOrderCard(code, sent.message_id, 'unpaid');
    if (card?.message_id && card.message_id !== sent.message_id) void remove(ctx.chatId, card.message_id);
    const open = store.screen(ctx.userId);
    if (open?.messageId) { store.saveScreen(ctx.userId, null, null); void remove(ctx.chatId, open.messageId); }
  }
  function quoteAllowed(userId) {
    const recentQuotes = (quoteTimes.get(userId) ?? []).filter(time => time > now() - 60_000);
    if (quoteTimes.size > 5000) quoteTimes.clear();
    quoteTimes.set(userId, recentQuotes);
    if (recentQuotes.length >= 6) return false;
    recentQuotes.push(now());
    return true;
  }
  // Nobody could hand the goods over, so no money is taken either.
  const showNotOpen = ctx => screen(ctx, ui => views.messageView(ui, 'tools', 'Shop chưa mở bán trên Telegram', 'Bạn xem gói trước nhé. Khi mở bán, nút Mua sẽ dùng được.', { icon: 'cart', text: 'Xem các gói', data: 'shop' }));
  const showSlowDown = (ctx, data) => screen(ctx, ui => views.messageView(ui, 'clock', 'Bạn thao tác hơi nhanh', 'Chờ khoảng một phút rồi bấm Mua lại nhé.', { icon: 'back', text: 'Quay lại gói', data }));
  async function buy(ctx, ref, quantity) {
    if (!ownerId) return showNotOpen(ctx);
    const offer = (await offers()).find(item => item.ref === ref);
    if (!offer) return showGone(ctx);
    if (offer.onWebsite && !offer.buyInChat) return screen(ctx, ui => views.itemView(ui, offer));
    if (!quoteAllowed(ctx.userId)) return showSlowDown(ctx, `item:${ref}:${quantity}`);
    const quote = await services.quote({ ...scope(ctx), productKey: offer.productKey, quantity: views.clampQuantity(offer, quantity) });
    return screen(ctx, ui => views.quoteView(ui, quote, offer));
  }
  async function accept(ctx, quoteId) {
    if (!ownerId) return showNotOpen(ctx);
    const unpaid = store.openUnpaid(ctx.customerId);
    if (unpaid.length >= MAX_UNPAID) return screen(ctx, ui => views.messageView(ui, 'receipt', `Bạn đang có ${unpaid.length} đơn chờ thanh toán`,
      'Bạn thanh toán hoặc hủy bớt đơn cũ rồi mua tiếp nhé.', { icon: 'receipt', text: 'Xem đơn chờ', data: 'orders:0' }));
    const contact = ctx.username ? `Telegram @${ctx.username}` : `Telegram ${ctx.userId}`;
    const order = await services.confirm({ ...scope(ctx), quoteId, contact });
    return showPayment(ctx, order.orderCode);
  }
  async function checkPaid(ctx, code) {
    const order = await services.status({ ...scope(ctx), orderCode: code });
    if (orderStateFrom(order) === 'unpaid') return 'Chưa thấy tiền về. Ngân hàng có thể mất 1 đến 2 phút, bot sẽ tự báo khi nhận được.';
    await tick();
    return null;
  }
  async function sendGoods(chatId, delivery, effect) {
    const send = withEffect => present(ui => views.goodsView(ui, delivery), view => call('sendDocument', {
      chat_id: chatId, document: 'attach://goods', caption: view.caption, parse_mode: 'HTML', reply_markup: markup(view),
      disable_content_type_detection: true, ...(withEffect ? { message_effect_id: PARTY_EFFECT } : {}),
    }, { files: { goods: { data: views.goodsFile(delivery), name: `Cenar-${delivery.orderCode}.txt`, type: 'text/plain' } } }));
    try { return await send(effect); }
    catch (error) {
      if (!effect || error.code !== 400) throw error;
      return send(false);
    }
  }
  const showCodes = async (ctx, code) => {
    const delivery = await services.goods({ ...scope(ctx), orderCode: code });
    return present(ui => views.codesView(ui, delivery), view => call('sendMessage', { chat_id: ctx.chatId, text: view.text, parse_mode: 'HTML',
      link_preview_options: { is_disabled: true }, reply_markup: markup(view) }));
  };

  /** Moves one order's card to its current state and hands over goods that are ready. */
  async function syncOrder(row) {
    const chatId = row.telegramId, args = { customerId: row.customerId, orderCode: row.code };
    let state = rowState(row);
    // The owner hears about a paid order even if the buyer has blocked the bot.
    if (state === 'working') await desk.announce(row);
    let { goodsMessageId } = row;
    if (state === 'ready') {
      if (!goodsMessageId) {
        const sent = await sendGoods(chatId, await services.goods(args), true);
        goodsMessageId = sent.message_id;
        store.saveGoodsMessage(row.code, goodsMessageId);
      }
      await services.delivered({ ...args, messageId: String(goodsMessageId) });
      state = 'done';
    }
    if (state !== row.shownState) {
      const order = forCard(await services.order(args));
      const build = ui => views.orderView(ui, order, state);
      // Goods or a refund sheet in the chat already notify the buyer; the other two moments need a new message.
      const notify = !order.refundCaseId && (row.shownState === 'unpaid' && ['working', 'review'].includes(state) || (state === 'done' && !goodsMessageId));
      if (row.messageId && !notify) {
        const sameMedia = row.shownState !== 'unpaid' && views.STATE_MEDIA[row.shownState] === views.STATE_MEDIA[state];
        try { await editTo(chatId, row.messageId, build, { currentMedia: sameMedia ? views.STATE_MEDIA[state] : null }); }
        catch (error) {
          if (error.code !== 400) throw error;
          if (!/not modified/i.test(error.description)) {
            const sent = await sendNew(chatId, build);
            row.messageId = sent.message_id;
          }
        }
        store.saveOrderCard(row.code, row.messageId, state);
      } else {
        // Removing the old card also removes the QR, which prevents a second transfer.
        const sent = await sendNew(chatId, build);
        store.saveOrderCard(row.code, sent.message_id, state);
        if (row.messageId) void remove(chatId, row.messageId);
      }
    }
    if (['done', 'closed'].includes(state)) {
      store.finish(row.code);
      await desk.closed(row);
      services.closeTicket(row.ticketId);
    }
  }
  function tick() {
    ticking ||= (async () => {
      for (const row of store.activeOrders()) {
        try { await syncOrder(row); }
        catch (error) {
          const blocked = error.code === 403;
          const minutes = blocked ? Math.min(720, 30 * 2 ** row.attempts) : Math.min(60, 2 ** row.attempts);
          store.retryLater(row.code, blocked ? 'CHAT_BLOCKED' : error.code || error.name, minutes);
          log.warn('[TELEGRAM-SHOP] ORDER_UPDATE_PENDING', error.code || error.name);
        }
      }
      await refunds.sync();
      await warranties.sync();
      await desk.remind();
      await renewals.remind().catch(error => log.warn('[TELEGRAM-SHOP] RENEWALS_PENDING', error.code || error.name));
      await channel.announce();
    })().finally(() => { ticking = null; });
    return ticking;
  }

  // ── Routing ─────────────────────────────────────────────────────────────
  /** The collaborator page belongs to the Discord account this buyer linked. */
  const collaborator = async ctx => {
    const link = links.of(ctx.userId);
    return link && await hasLiveCtvRole(STORE_ONE_GUILD_ID, link.discordId) ? ctvPage(STORE_ONE_GUILD_ID, link.discordId, { hasRole: true, now: now() }) : null;
  };
  const ctv = async (ctx, index = 0) => {
    const page = await collaborator(ctx);
    return page ? screen(ctx, ui => views.ctvView(ui, page, { index: Math.min(999, Number(index) || 0), websiteUrl, shopUrl: username ? `https://t.me/${username}?start=ctv_${page.code}` : null }))
      : screen(ctx, ui => views.ctvJoinView(ui, { linked: Boolean(links.of(ctx.userId)), websiteUrl }));
  };
  /** A collaborator's link only remembers who referred the buyer; the price stays the same. */
  function referred(ctx, code) {
    const result = bindReferral({ guildId: STORE_ONE_GUILD_ID, customerId: ctx.customerId, code, source: 'TELEGRAM', now: now() });
    const text = result.ok || result.reason === 'ALREADY_BOUND' ? null : { SELF: 'Đây là link của chính bạn, nên đơn bạn tự mua không tính hoa hồng.', BUYER_CTV: 'Bạn đang là CTV nên không dùng mã của CTV khác.' }[result.reason]
      ?? 'Link giới thiệu này không đúng hoặc đã ngừng. Bạn vẫn mua hàng bình thường.';
    return text ? screen(ctx, ui => views.messageView(ui, 'info', 'Link giới thiệu', text, { icon: 'cart', text: 'Xem các gói', data: 'shop' })) : membersOnly(ctx, shop);
  }
  const home = async ctx => {
    const isCtv = Boolean(await collaborator(ctx)), hasGuides = guides.hasGuides();
    return screen(ctx, ui => views.homeView(ui, { firstName: ctx.firstName, websiteUrl, groupUrl, waiting: desk.is(ctx.userId) ? store.waitingCount() : null, claims: desk.is(ctx.userId) ? store.warrantyCount() : 0, channel: channel.status(),
    noelFrom: noelSale(now()) ? noelLowest(noelSale(now())) : null, ctv: isCtv, hasGuides }));
  };
  const shop = async ctx => { const groups = views.groupOffers(await offers()); return screen(ctx, ui => views.groupsView(ui, groups)); };
  /** Runs `open` for channel members. Anyone else is asked to join, then continues where they stopped. */
  async function membersOnly(ctx, open, fresh = false) {
    const state = await channel.check(ctx.userId, { fresh });
    if (state === 'IN') return open(ctx);
    if (wanted.size > 2000) wanted.clear();
    wanted.set(ctx.userId, open);
    return screen(ctx, ui => (state === 'OUT' ? views.joinView(ui, { url: channel.url() })
      : views.messageView(ui, 'tools', 'Shop chưa kiểm tra được kênh thông báo', 'Bạn thử lại sau ít phút nhé. Đơn đã mua vẫn xem được trong Đơn của tôi.', { icon: 'refresh', text: 'Thử lại', data: 'joined' })));
  }
  async function joined(ctx) {
    const state = await channel.check(ctx.userId, { fresh: true });
    if (state === 'OUT') return 'Bạn chưa vào kênh. Bấm “Tham gia kênh”, chọn Tham gia, rồi quay lại bấm nút này.';
    if (state === 'UNKNOWN') return 'Bot chưa kiểm tra được kênh. Bạn thử lại sau ít phút nhé.';
    const open = wanted.get(ctx.userId) ?? shop;
    wanted.delete(ctx.userId);
    await open(ctx);
    return null;
  }
  const help = ctx => {
    const canTalk = talk.begin(ctx.userId), hasGuides = guides.hasGuides();
    return screen(ctx, ui => views.helpView(ui, { canTalk, websiteUrl, groupUrl, hasGuides }));
  };
  async function orders(ctx, page = 0) {
    const rows = await services.orders({ ...scope(ctx), limit: 6, offset: page * 5 });
    return screen(ctx, ui => views.ordersView(ui, rows.slice(0, 5), page, rows.length > 5));
  }
  /** The sale can end while an old screen is still open. */
  function noel(ctx, index, variant, open) {
    const sale = noelSale(now()), product = sale?.products[index];
    if (!sale) return screen(ctx, ui => views.messageView(ui, 'gift', 'Đợt giá Noel đã kết thúc', 'Bạn xem các gói đang bán nhé.', { icon: 'cart', text: 'Xem các gói', data: 'shop' }));
    if (!product) return screen(ctx, ui => saleView(ui, sale));
    const key = product.variants[variant]?.key;
    return key ? open({ ...noelPack(key, now()), key }, sale) : screen(ctx, ui => saleProductView(ui, product, Number(index)));
  }
  async function askNoel(ctx, pack, index, variant) {
    if (!ownerId) return showNotOpen(ctx);
    if (!quoteAllowed(ctx.userId)) return showSlowDown(ctx, `nitem:${index}:${variant}`);
    return screen(ctx, await noelDesk.ask(ctx, pack));
  }
  async function linkedOrders(ctx, page = 0) {
    const link = links.of(ctx.userId), rows = link ? links.orders(link.discordId, STORE_ONE_GUILD_ID, 6, page * 5) : [];
    return screen(ctx, ui => views.linkedOrdersView(ui, link, rows.slice(0, 5), page, rows.length > 5, { websiteUrl }));
  }
  const redeem = (ctx, token) => (links.redeem(token, ctx.userId) ? linkedOrders(ctx)
    : screen(ctx, ui => views.messageView(ui, 'clock', 'Nút này đã hết hạn hoặc đã dùng', 'Bạn gõ lại lệnh /telegram trong server Discord của shop để lấy nút mới nhé.', { icon: 'receipt', text: 'Đơn của tôi', data: 'orders:0' })));
  const ACTIONS = {
    noel: ctx => noel(ctx), nprod: (ctx, index) => noel(ctx, index),
    nitem: (ctx, index, variant) => noel(ctx, index, variant, (pack, sale) => screen(ctx, ui => saleItemView(ui, sale, pack, index, variant))),
    nask: (ctx, index, variant) => noel(ctx, index, variant, pack => askNoel(ctx, pack, index, variant)),
    web: (ctx, page) => linkedOrders(ctx, Math.min(999, Number(page) || 0)), unweb: ctx => { links.remove(ctx.userId); return linkedOrders(ctx); },
    home, shop, help, joined, ctv, guides: guides.list, guide: guides.play, find: ctx => screen(ctx, views.findView),
    list: async (ctx, id, page) => {
      const group = views.groupOffers(await offers()).find(item => item.id === id);
      return group ? screen(ctx, ui => views.listView(ui, group, Number(page) || 0)) : shop(ctx);
    },
    found: (ctx, page) => (searches.has(ctx.userId) ? search(ctx, searches.get(ctx.userId), Number(page) || 0) : ACTIONS.find(ctx)),
    item: async (ctx, ref, quantity) => {
      const offer = (await offers()).find(item => item.ref === ref);
      return offer ? screen(ctx, ui => views.itemView(ui, offer, Number(quantity))) : showGone(ctx);
    },
    buy: (ctx, ref, quantity) => buy(ctx, ref, Number(quantity)),
    ok: (ctx, quoteId) => accept(ctx, quoteId),
    orders: (ctx, page) => orders(ctx, Math.min(999, Number(page) || 0)),
    view: (ctx, code) => showOrder(ctx, code), pay: (ctx, code) => showPayment(ctx, code), paid: checkPaid,
    stop: async (ctx, code) => { const order = await services.order({ ...scope(ctx), orderCode: code }); return orderStateFrom(order) === 'unpaid' ? screen(ctx, ui => views.cancelView(ui, order)) : showOrder(ctx, code, order); },
    stopok: async (ctx, code) => {
      await services.cancel({ ...scope(ctx), orderCode: code });
      await tick();
      return orders(ctx);
    },
    file: async (ctx, code) => sendGoods(ctx.chatId, await services.goods({ ...scope(ctx), orderCode: code }), false),
    show: showCodes, quiet: (ctx, code) => renewals.quiet(ctx, code), wask: (ctx, code) => warranties.ask(ctx, code),
  };
  const TOASTS = { nask: 'Đang gửi cho shop…', nok: 'Đang tạo đơn và gửi QR…', buy: 'Đang kiểm tra giá và kho…', ok: 'Đang tạo đơn và mã QR…', dsend: 'Đang gửi cho khách…', wyes: 'Đang báo cho khách…', npost: 'Đang đăng…', pay: 'Đang lấy mã QR…', stopok: 'Đang hủy đơn…', rok: 'Đang gửi cho shop…', file: 'Đang gửi lại file…' };
  const valid = (action, args) => (['view', 'pay', 'paid', 'stop', 'stopok', 'file', 'show', 'quiet', 'dopen', 'dgive', 'dtalk', 'dask', 'ddone', 'dsend', 'ddrop', 'wask', 'wopen', 'wdone', 'wno', 'wyes', 'wdrop'].includes(action) ? ORDER_CODE.test(args[0])
    : ['ok', 'nok', 'rview', 'rstop'].includes(action) ? QUOTE_ID.test(args[0]) : ['rbank', 'rset', 'rok'].includes(action) ? QUOTE_ID.test(args[0]) && /^\d{1,4}$/.test(args[1]) && (action === 'rbank' || (args.length === 3 && (action === 'rset' ? /^\d{6}$/ : /^[a-z0-9]{6,10}$/).test(args[2])))
      : action === 'guide' ? args.length === 1 && guides.valid(args[0])
      : ['item', 'buy'].includes(action) ? /^[a-f0-9]{12}$/.test(args[0]) && /^\d{1,2}$/.test(args[1])
      : /^(?:nprod|nitem|nask)$/.test(action) ? args.length === (action === 'nprod' ? 1 : 2) && args.every(arg => /^\d{1,2}$/.test(arg))
      : args.every(arg => /^[a-z0-9]{1,6}$/.test(arg)));

  function tooFast(userId) {
    const times = (recent.get(userId) ?? []).filter(time => time > now() - 10_000);
    times.push(now());
    if (recent.size > 5000) recent.clear();
    recent.set(userId, times);
    return times.length > 20;
  }
  async function guarded(ctx, operation) {
    try { return await operation(); }
    catch (error) {
      if (error.code === 403) return null;
      log.warn('[TELEGRAM-SHOP] ACTION_FAILED', error.code || error.name);
      const [icon, title, text] = FRIENDLY[error.code] ?? ['tools', 'Chưa làm được bước này', 'Bạn thử lại sau ít phút. Nếu đã chuyển tiền, đơn của bạn vẫn được ghi nhận.'];
      await screen({ ...ctx }, ui => views.messageView(ui, icon, title, text, { icon: 'cart', text: 'Xem các gói', data: 'shop' })).catch(() => {});
      return null;
    }
  }
  async function onMessage(ctx, message) {
    // Only the owner's guide caption acts as a command. Other media keep their usual reply routes.
    if (desk.is(ctx.userId) && /^\/huongdan(?:@\w+)?(?:\s|$)/i.test(message.caption ?? '')) message = { ...message, text: message.caption };
    // Bank details never reach the support chat or a search.
    if (await refunds.takes(ctx, message)) return null;
    // A reply to a buyer is matched first, so an order code quoted in it is never read as a hand-over.
    if (desk.is(ctx.userId) && (await talk.answers(message) || await news.takes(message) || await desk.takes(message))) return null;
    if (await warranties.takes(ctx, message) || await talk.takes(message.from, message)) return null;
    talk.end(ctx.userId);
    const text = String(message.text ?? '');
    const command = /^\/([a-z]+)(?:@\w+)?(?:\s|$)/i.exec(text)?.[1]?.toLowerCase();
    if (command === 'id') return present(ui => ({ text: `${ui.e('key')} ID Telegram của bạn: <code>${ctx.userId}</code>` }), view => call('sendMessage', { chat_id: ctx.chatId, text: view.text, parse_mode: 'HTML' }));
    if (command === 'start' || command === 'menu') {
      store.retryNow(ctx.customerId);
      if (desk.is(ctx.userId)) { void pack.prepare(username, { force: true }); void ownerCommands(); await channel.connect({ force: true }); }
      const target = /^\/start(?:@\w+)?\s+(\S+)\s*$/i.exec(text)?.[1] ?? '';
      if (target.startsWith('l_')) return redeem(ctx, target.slice(2));
      if (/^ctv_/i.test(target)) return referred(ctx, target.slice(4));
      return target.toLowerCase() === 'shop' ? membersOnly(ctx, shop) : home(ctx);
    }
    if (command === 'muahang') return membersOnly(ctx, shop);
    if (command === 'donhang') return orders(ctx);
    if (command === 'hotro') return help(ctx);
    if (command === 'huongdan') return desk.is(ctx.userId) ? guides.manage(message) : guides.list(ctx);
    if (command === 'ctv') return ctv(ctx);
    if (command === 'don' && desk.is(ctx.userId)) return desk.list();
    if (command === 'baohanh') return desk.is(ctx.userId) ? warranties.list() : orders(ctx);
    if (command === 'thongbao' && desk.is(ctx.userId)) { desk.idle(); return news.act(ctx, 'news', []); }
    // A photo or file is a question for the shop, not a search.
    if (!command && !text.trim()) { await help(ctx); await talk.takes(message.from, message); return null; }
    if (command) return home(ctx);
    const code = /^\s*(CN_\d{6,20})\s*$/i.exec(text)?.[1]?.toUpperCase();
    if (code && desk.is(ctx.userId) && store.handOver(code)?.customerId !== ctx.customerId) return desk.act(ctx, 'dopen', [code]);
    return code ? showOrder(ctx, code) : membersOnly(ctx, next => search(next, text.trim().slice(0, 48)));
  }
  async function onButton(ctx, query) {
    const answer = (text, alert = false) => call('answerCallbackQuery', { callback_query_id: query.id, ...(text ? { text, show_alert: alert } : {}) }).catch(() => {});
    const [action, ...args] = String(query.data || '').split(':');
    const owner = desk.is(ctx.userId) && [desk, news, noelDesk, warranties].find(part => part.handles(action));
    const refund = refunds.handles(action);
    if (action === 'noop' || !(owner || refund || Object.hasOwn(ACTIONS, action)) || !valid(action, args)) return answer();
    if (!refund) refunds.leave(ctx.userId);
    warranties.leave(ctx.userId);
    if (['paid', 'joined'].includes(action)) {
      const note = await guarded(ctx, () => ACTIONS[action](ctx, ...args));
      return answer(typeof note === 'string' ? note : undefined, true);
    }
    void answer(TOASTS[action]);
    if (owner) { (owner === desk ? news : desk).idle(); return guarded(ctx, () => owner.act(ctx, action, args)); }
    if (action !== 'help') talk.end(ctx.userId);
    if (refund) return guarded(ctx, () => refunds.act(ctx, action, args));
    const open = next => ACTIONS[action](next, ...args);
    return guarded(ctx, () => (MEMBERS_ONLY.has(action) ? membersOnly(ctx, open, action === 'ok') : open(ctx)));
  }
  /** Identity always comes from Telegram's signed-in sender, never from button data. */
  function handleUpdate(update) {
    const query = update.callback_query, message = query?.message ?? update.message, from = query?.from ?? update.message?.from;
    if (!from || from.is_bot || message?.chat?.type !== 'private' || message.chat.id !== from.id) return Promise.resolve();
    const userId = String(from.id);
    if (tooFast(userId)) return Promise.resolve();
    const ctx = { userId, chatId: from.id, customerId: telegramCustomerId(from.id), firstName: from.first_name, username: from.username,
      messageId: query ? message.message_id : null };
    const run = (turns.get(userId) ?? Promise.resolve()).then(async () => {
      store.touchUser(from);
      if (query) return onButton(ctx, query);
      return guarded(ctx, () => onMessage(ctx, update.message));
    }).catch(error => log.warn('[TELEGRAM-SHOP] UPDATE_FAILED', error.code || error.name));
    turns.set(userId, run);
    void run.then(() => { if (turns.get(userId) === run) turns.delete(userId); });
    return run;
  }

  // ── Lifecycle ───────────────────────────────────────────────────────────
  const ownerCommands = () => (ownerId ? call('setMyCommands', { commands: OWNER_COMMANDS, scope: { type: 'chat', chat_id: ownerId } }).catch(() => {}) : null);
  async function profile() {
    const signature = createHash('sha256').update(JSON.stringify([COMMANDS, ABOUT])).update(asset('avatar').data).digest('hex');
    if (store.media('profile', signature)) return;
    await call('setMyCommands', { commands: COMMANDS });
    await call('setMyDescription', { description: ABOUT });
    await call('setMyShortDescription', { short_description: 'Chọn gói, quét QR, nhận hàng trong chat.' });
    await call('setMyProfilePhoto', { photo: { type: 'animated', animation: 'attach://avatar' } },
      { files: { avatar: { data: asset('avatar').data, name: 'avatar.mp4', type: 'video/mp4' } } });
    store.saveMedia('profile', signature, 'SET');
  }
  async function poll() {
    let offset, failures = 0, probedAt = -Infinity;
    while (running) {
      try {
        // Lets the shared transport choose IPv4 when this host has no usable IPv6 route.
        if (now() - probedAt > PROBE_MS) { probedAt = now(); await probe().catch(() => {}); }
        if (!username) {
          const me = await call('getMe');
          username = me.username;
          await call('deleteWebhook', {});
          void profile().catch(error => log.warn('[TELEGRAM-SHOP] PROFILE_PENDING', error.code));
          void ownerCommands();
          void channel.connect({ force: true });
          log.log('[TELEGRAM-SHOP] READY');
        }
        void pack.prepare(username);
        const updates = await call('getUpdates', { offset, timeout: 25, allowed_updates: ['message', 'callback_query'] }, { timeoutMs: 40_000 });
        status = 'READY'; failures = 0;
        for (const update of updates) { offset = update.update_id + 1; void handleUpdate(update); }
      } catch (error) {
        if (!running) return;
        if ([401, 404].includes(error.code)) { status = 'TOKEN_REJECTED'; running = false; clearInterval(timer); log.warn('[TELEGRAM-SHOP] TOKEN_REJECTED'); return; }
        status = error.code === 409 ? 'ANOTHER_INSTANCE' : 'RECONNECTING';
        if (failures++ === 0) log.warn('[TELEGRAM-SHOP]', status, error.code || error.name);
        await sleep(Math.max((error.retryAfter ?? 0) * 1000, Math.min(60_000, 1000 * 2 ** Math.min(failures, 6))));
      }
    }
  }
  return {
    start() {
      if (running) return;
      running = true; status = 'CONNECTING';
      timer = setInterval(() => { if (status === 'READY') void tick().catch(() => {}); }, TICK_MS);
      timer.unref?.();
      void poll();
    },
    stop() { running = false; status = 'STOPPED'; clearInterval(timer); },
    username: () => username, sendRefund: refunds.publish,
    handleUpdate, tick, preparePack: name => { username = name; return pack.prepare(name, { force: true }); },
    health: () => ({ status, customEmoji: animatedState, emojiPack: pack.status(), handOver: desk.status(), waitingHandOver: store.waitingCount(), waitingWarranty: store.warrantyCount(), channel: channel.status(), websiteProducts: services.products().length, ...store.health() }),
  };
}
