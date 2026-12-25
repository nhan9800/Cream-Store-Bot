import { telegramIdFrom } from '../utils/telegramCustomer.js';
import { buyer } from './owner.js';
import { box, clip, esc, groupOf, lines, money } from './views.js';

const go = data => ({ callback_data: data });
const from = product => Math.min(...product.variants.map(variant => variant.unitPriceVnd));
const iconOf = product => groupOf({ name: product.name, category: '' }).icon;
const homeButton = ui => ui.button('home', 'Trang chủ', go('home'));

export const noelLowest = sale => Math.min(...sale.products.map(from));
export const saleView = (ui, sale) => {
  const buttons = sale.products.map((product, i) => ui.button(iconOf(product), `${product.name} · ${product.variants.length > 1 ? 'từ ' : ''}${money(from(product))}`, go(`nprod:${i}`)));
  return { media: 'home', caption: lines(`${ui.e('gift')} <b>${esc(sale.title)}</b>`,
    box(`${ui.e('clock')} ${esc(sale.datesLabel)}`, `${ui.e('check')} Shop xem điều kiện rồi mới gửi mã QR, bạn chưa phải trả tiền trước`),
    'Bấm vào gói để xem từng mức giá.'), keyboard: [...buttons.map(button => [button]), [homeButton(ui)]] };
};
export const saleProductView = (ui, product, index) => ({ media: 'home', caption: lines(`${ui.e(iconOf(product))} <b>${esc(product.name)}</b> · Giá Noel`,
  product.note && `<i>${esc(product.note)}</i>`,
  box(...product.variants.map(variant => `${ui.e('price')} ${esc(variant.label)}: <b>${money(variant.unitPriceVnd)}</b>${variant.note ? `\n<i>${esc(variant.note)}</i>` : ''}`)),
  'Chọn mức bạn muốn mua.'),
keyboard: [...product.variants.map((variant, i) => [ui.button('cart', `${variant.label} · ${money(variant.unitPriceVnd)}`, go(`nitem:${index}:${i}`), 'success')]),
  [ui.button('back', 'Giá Noel', go('noel')), homeButton(ui)]] });
export const saleItemView = (ui, sale, pack, index, variant) => ({ media: 'home', caption: lines(`${ui.e('receipt')} <b>${clip(pack.name, 110)}</b>`,
  box(`${ui.e('price')} <b>${money(pack.unitPriceVnd)}</b>`, `${ui.e('clock')} ${clip(pack.termLabel, 170)}`),
  `${ui.e('next')} Bấm “Đặt giá này”, shop kiểm tra điều kiện rồi gửi mã QR vào chat này.`, '', `${ui.e('shield')} <i>${esc(sale.security)}</i>`),
keyboard: [[ui.button('check', 'Đặt giá này', go(`nask:${index}:${variant}`), 'success')], [ui.button('back', 'Mức giá khác', go(`nprod:${index}`)), homeButton(ui)]] });
const sentView = (ui, pack) => ({ media: 'home', caption: lines(`${ui.e('check')} <b>Shop đã nhận yêu cầu của bạn</b>`,
  box(`${ui.e('package')} ${clip(pack.name, 110)}`, `${ui.e('price')} <b>${money(pack.unitPriceVnd)}</b>`),
  'Khi shop xác nhận, mã QR sẽ hiện ngay trong chat này. Chưa có QR thì bạn chưa cần chuyển tiền.', '', `${ui.e('support')} Muốn nhắn thêm cho shop, bạn gõ luôn vào đây.`),
keyboard: [[ui.button('receipt', 'Đơn của tôi', go('orders:0'), 'primary'), homeButton(ui)]] });

const requestView = (ui, person, quote, state = null) => ({ text: lines(`${ui.e('gift')} <b>${state ? esc(state) : 'Khách đặt giá Noel'}</b>`,
  box(`${ui.e('package')} <b>${clip(quote.product_name, 110)}</b>`, `${ui.e('price')} ${money(quote.unit_price * quote.quantity)}`,
    `${ui.e('clock')} ${clip(quote.term_text, 170)}`, `${ui.e('support')} Khách: ${buyer(person)}`),
  !state && 'Đủ điều kiện thì bấm “Xác nhận, gửi QR”. Cần hỏi thêm hoặc từ chối thì trả lời tin này, bot chuyển lại cho khách.'),
keyboard: state ? [] : [[ui.button('qr', 'Xác nhận, gửi QR', go(`nok:${quote.quote_id}`), 'success')]] });

const ERRORS = {
  QUOTE_EXPIRED: 'Yêu cầu này đã quá 24 giờ. Nhờ khách đặt lại giúp nhé.', QUOTE_CHANGED: 'Giá Noel của gói này đã đổi. Nhờ khách đặt lại giúp nhé.',
  PRODUCT_UNAVAILABLE: 'Đợt giá Noel đã kết thúc nên bot không tạo đơn với giá này.', CUSTOMER_RESTRICTED: 'Khách này đang bị hạn chế đặt hàng.',
  TOO_MANY_UNPAID: 'Khách đang có hai đơn chưa thanh toán. Nhờ khách trả hoặc hủy bớt rồi xác nhận lại.',
  CUSTOMER_UNREACHABLE: 'Đã tạo đơn nhưng khách đang chặn bot. Khách mở Đơn của tôi là lấy được mã QR.',
};
const failure = code => Object.assign(new Error(code), { code });

/**
 * Noel prices have conditions, so a buyer asks for one and the owner's button
 * creates the order. The price always comes from the published sale list.
 */
export function createNoelDesk({ ownerId, store, services, call, present, talk, showPayment, maxUnpaid, log = console }) {
  const toOwner = (build, extra = {}) => present(build, view => call(extra.message_id ? 'editMessageText' : 'sendMessage', { chat_id: ownerId, text: view.text, parse_mode: 'HTML',
    link_preview_options: { is_disabled: true }, reply_markup: { inline_keyboard: view.keyboard ?? [] }, ...extra }));

  async function approve(ctx, quoteId) {
    const quote = services.readQuote(quoteId);
    if (!quote?.needs_owner) throw failure('QUOTE_EXPIRED');
    const telegramId = telegramIdFrom(quote.customer_id), person = store.user(telegramId) ?? {};
    if (!quote.order_code && store.openUnpaid(quote.customer_id).length >= maxUnpaid) throw failure('TOO_MANY_UNPAID');
    const order = await services.confirm({ customerId: quote.customer_id, quoteId, byOwner: true, contact: person.username ? `Telegram @${person.username}` : `Telegram ${telegramId}` });
    try { await showPayment({ userId: telegramId, chatId: Number(telegramId), customerId: quote.customer_id }, order.orderCode); }
    catch (error) { throw error.code === 403 ? failure('CUSTOMER_UNREACHABLE') : error; }
    await toOwner(ui => requestView(ui, person, quote, `Đã gửi QR cho khách · ${order.orderCode}`), { message_id: ctx.messageId }).catch(() => {});
  }
  return {
    /** Resolves only when the owner has the request, so the buyer is never told something untrue. */
    async ask(ctx, pack) {
      const { quoteId } = await services.quote({ customerId: ctx.customerId, productKey: pack.key, quantity: 1 });
      const sent = await toOwner(ui => requestView(ui, { firstName: ctx.firstName, username: ctx.username }, services.readQuote(quoteId)));
      store.saveTalkLink('shop', ownerId, sent.message_id, ctx.userId, null);
      talk.begin(ctx.userId);
      return ui => sentView(ui, pack);
    },
    idle() {},
    handles: action => action === 'nok',
    async act(ctx, action, [quoteId]) {
      try { await approve(ctx, quoteId); }
      catch (error) {
        log.warn('[TELEGRAM-SHOP] NOEL_APPROVAL_FAILED', error.code || error.name);
        await toOwner(ui => ({ text: `${ui.e('alert')} ${esc(ERRORS[error.code] ?? 'Chưa tạo được mã QR. Bạn thử bấm lại sau ít phút nhé.')}` }));
      }
    },
  };
}
