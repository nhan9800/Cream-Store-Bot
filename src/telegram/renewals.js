import { box, clip, esc, lines, money, when } from './views.js';

const go = data => ({ callback_data: data });
const RETRY_MS = 60_000;
/** Buyers only hear from this between 08:00 and 22:00 in Vietnam. */
const daytime = time => { const hour = new Date(time + 7 * 3600_000).getUTCHours(); return hour >= 8 && hour < 22; };

/** `offer` is the pack as it is sold today, or undefined when the chat no longer sells it. */
export const renewalView = (ui, order, offer) => ({ media: 'home', caption: lines(
  `${ui.e('clock')} <b>${order.stage === 1 ? 'Gói của bạn hết hạn trong 24 giờ tới' : 'Gói của bạn sắp hết hạn'}</b>`,
  box(`${ui.e('package')} <b>${clip(order.productName, 110)}</b> × ${order.quantity}`,
    `${ui.e('clock')} Hết hạn: <b>${when(order.expiryAt)}</b>`,
    `${ui.e('receipt')} Mã đơn: <code>${esc(order.code)}</code>`),
  offer ? 'Muốn dùng tiếp, bạn mua lại ngay tại đây. Cần giữ tài khoản đang dùng thì bấm Hỗ trợ hỏi shop trước khi thanh toán.'
    : 'Gói này hiện không bán trong chat. Bạn bấm Hỗ trợ để hỏi shop hoặc xem các gói khác nhé.'),
keyboard: [[offer ? ui.button('refresh', `Mua lại · ${money(offer.unitPriceVnd * order.quantity)}`, go(`buy:${offer.ref}:${order.quantity}`), 'success')
  : ui.button('cart', 'Xem các gói', go('shop'), 'success')],
[ui.button('support', 'Hỗ trợ', go('help')), ui.button('cross', 'Đừng nhắc gói này', go(`quiet:${order.code}`))]] });

const quietView = ui => ({ media: 'home', caption: lines(`${ui.e('check')} <b>Đã tắt nhắc cho gói này</b>`, '', 'Đơn của bạn vẫn như cũ. Muốn mua lại thì bấm Mua hàng bất cứ lúc nào.'),
  keyboard: [[ui.button('cart', 'Mua hàng', go('shop'), 'success'), ui.button('home', 'Trang chủ', go('home'))]] });

/**
 * Tells a buyer that a pack bought in this chat is about to end: once within
 * three days and once within the last day. It only links to the normal purchase,
 * so nothing is ordered or charged by itself.
 */
export function createRenewals({ store, offers, send, edit, now = Date.now, log = console }) {
  let next = 0;
  return {
    async remind() {
      if (now() < next || !daytime(now())) return;
      const due = store.renewalsDue();
      if (!due.length) return;
      const packs = await offers();
      for (const order of due) {
        const offer = packs.find(pack => pack.productKey === order.packKey && pack.buyInChat);
        // Saved first: a lost answer or a crash must not message the buyer again and again.
        const undo = store.saveRenewal(order);
        try { await send(order.telegramId, ui => renewalView(ui, order, offer)); }
        catch (error) {
          log.warn('[TELEGRAM-SHOP] RENEWAL_NOT_SENT', error.code || error.name);
          // 400 and 403 (bot blocked) will not get better, and NETWORK may have arrived.
          if (error.code === 429 || error.code >= 500) undo();
          if (![400, 403].includes(error.code)) { next = now() + Math.max(RETRY_MS, (error.retryAfter ?? 0) * 1000); return; }
        }
      }
    },
    async quiet(ctx, code) {
      if (store.muteRenewal(code, ctx.customerId)) await edit(ctx.chatId, ctx.messageId, quietView, { currentMedia: 'home' });
    },
  };
}
