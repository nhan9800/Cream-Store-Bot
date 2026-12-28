import { orderCoverage } from '../utils/orderCoverage.js';
import { telegramIdFrom } from '../utils/telegramCustomer.js';
import { buyer } from './owner.js';
import { box, clip, esc, lines, messageView, raw } from './views.js';

const go = data => ({ callback_data: data });
const ENTRY_MS = 30 * 60_000;
const RETRY_MS = 60_000;
const day = value => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Ho_Chi_Minh', day: '2-digit', month: '2-digit', year: 'numeric' }).format(new Date(value));

// ── Screens ───────────────────────────────────────────────────────────────
const orderBox = (ui, order, ...rows) => box(`${ui.e('receipt')} Mã đơn: <code>${esc(order.code)}</code>`, `${ui.e('package')} ${clip(order.productName, 110)}`, ...rows);
export const askView = (ui, order, until) => ({ media: 'home', caption: lines(`${ui.e('shield')} <b>Gói của bạn bị lỗi gì?</b>`,
  orderBox(ui, order, until && `${ui.e('clock')} Bảo hành đến ${day(until)}`),
  'Gõ một tin kể rõ lỗi và lỗi từ lúc nào, hoặc gửi ảnh chụp. Tin tiếp theo của bạn sẽ tới thẳng shop.', '', `${ui.e('alert')} Che mật khẩu trước khi gửi ảnh`),
keyboard: [[ui.button('back', 'Quay lại đơn', go(`view:${order.code}`)), ui.button('home', 'Trang chủ', go('home'))]] });

/** `text` is what the buyer wrote. It is shown once and never stored, so a reopened card has none. */
export function claimView(ui, order, { text = null, until = null, closed = false } = {}) {
  return { text: lines(`${ui.e(closed ? 'check' : 'shield')} <b>${closed ? 'Yêu cầu bảo hành đã đóng' : 'Khách báo lỗi, cần bảo hành'}</b>`,
    orderBox(ui, order, order.warrantyLabel && `${ui.e('info')} ${clip(order.warrantyLabel, 170)}`, until && `${ui.e('clock')} Bảo hành đến ${day(until)}`,
      order.warrantyCount > 0 && `${ui.e('refresh')} Đã bảo hành ${order.warrantyCount} lần`, `${ui.e('support')} Khách: ${buyer(order)}`),
    text && `<blockquote>${raw(text)}</blockquote>`,
    !closed && 'Trả lời tin này để nhắn hoặc gửi tài khoản mới, khách nhận được ngay. Xử lý xong thì bấm nút bên dưới.'),
  keyboard: closed ? [] : [[ui.button('check', 'Đã bảo hành xong', go(`wdone:${order.code}`), 'success'), ui.button('cross', 'Không bảo hành', go(`wno:${order.code}`), 'danger')]] };
}
export const confirmView = (ui, order, approve) => ({ text: lines(`${ui.e('alert')} <b>${approve ? 'Bạn đã bảo hành xong đơn này?' : 'Không nhận bảo hành đơn này?'}</b>`, orderBox(ui, order),
  approve ? 'Khách sẽ nhận tin báo đã xong. Còn lỗi thì khách báo lại được.' : 'Khách sẽ nhận tin shop không nhận bảo hành. Trả lời tin này để nhắn lý do cho khách.'),
keyboard: [[ui.button('check', approve ? 'Đúng, đã xong' : 'Đúng, không nhận', go(`wyes:${order.code}:${approve ? 'a' : 'r'}`), approve ? 'success' : 'danger'), ui.button('back', 'Chưa', go(`wdrop:${order.code}`))]] });
export const resultView = (ui, order, approved) => ({ text: approved
  ? lines(`${ui.e('party')} <b>Shop đã bảo hành xong</b>`, orderBox(ui, order), 'Bạn thử lại gói nhé. Nếu shop đã gửi tài khoản mới thì dùng tin mới nhất trong chat này.')
  : lines(`${ui.e('info')} <b>Shop không nhận bảo hành đơn này</b>`, orderBox(ui, order), 'Chưa rõ lý do thì bấm Hỗ trợ để hỏi shop ngay tại đây.'),
keyboard: [[approved ? ui.button('shield', 'Vẫn còn lỗi', go(`wask:${order.code}`)) : ui.button('support', 'Hỗ trợ', go('help')), ui.button('receipt', 'Xem đơn', go(`view:${order.code}`), 'primary')]] });
/** No order code in the text: a reply to a list must never be read as goods for its first order. */
export const listView = (ui, orders, total) => ({ text: orders.length ? lines(`${ui.e('shield')} <b>${total} đơn đang chờ bảo hành</b>`, '', 'Đơn báo lỗi trước xếp trên. Bấm vào đơn để xử lý.', total > orders.length && `Đang hiện ${orders.length} đơn đầu.`)
  : `${ui.e('check')} <b>Không có đơn nào chờ bảo hành</b>`,
keyboard: orders.map(order => [ui.button('shield', `${order.code} · ${order.productName.length > 30 ? `${order.productName.slice(0, 29).trimEnd()}…` : order.productName}`, go(`wopen:${order.code}`))]) });
const noteView = (ui, icon, title, text) => ({ text: lines(`${ui.e(icon)} <b>${esc(title)}</b>`, text && `\n${esc(text)}`), keyboard: [] });

const TOLD = { TOLD: 'Bot đã báo cho khách.', BLOCKED: 'Khách đang chặn bot nên chưa nhận được tin.', UNSURE: 'Chưa rõ tin báo đã tới khách chưa. Cần chắc chắn thì trả lời tin này để nhắn khách.' };

/**
 * Warranty for packs bought in this chat. The order goes through the same states
 * and the same decision as a Discord warranty ticket, so refunds keep leaving the
 * waiting time out. What the buyer writes only passes through to the owner.
 */
export function createWarranties({ ownerId, store, services, call, talk, present, screen, showOrder, now = Date.now, log = console }) {
  const entries = new Map();
  let next = 0;

  const content = view => ({ text: view.text, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_markup: { inline_keyboard: view.keyboard } });
  const send = (chatId, build) => present(build, view => call('sendMessage', { chat_id: chatId, ...content(view) }));
  const edit = (messageId, build) => present(build, view => call('editMessageText', { chat_id: ownerId, message_id: messageId, ...content(view) }))
    .catch(error => { if (error.code !== 400) throw error; });
  /** A reply to anything about a claim is a message for its buyer, never goods for the order in the text. */
  async function tell(order, build) {
    const sent = await send(ownerId, build);
    store.saveTalkLink('shop', ownerId, sent.message_id, telegramIdFrom(order.customerId), null);
    return sent;
  }

  /** `reason` says why the buyer cannot ask, in words they can act on. */
  function check(code, customerId) {
    const order = store.warrantyOrder(code);
    if (!ownerId || !order || order.customerId !== customerId) return { reason: 'Shop không tìm thấy đơn này trong chat của bạn.' };
    if (order.status === 'WARRANTY_OPEN') return { order, reason: 'Shop đang xử lý bảo hành đơn này rồi. Cần nói thêm thì bấm Hỗ trợ và nhắn tại đây.' };
    if (order.status !== 'COMPLETED') return { order, reason: 'Đơn này chưa giao xong hoặc đã đóng nên chưa báo bảo hành được. Bạn bấm Hỗ trợ để hỏi shop.' };
    const { none, until } = orderCoverage(order.row);
    if (none) return { order, reason: 'Gói này bán không kèm bảo hành. Bạn vẫn bấm Hỗ trợ để hỏi shop được.' };
    if (until && until.getTime() <= now()) return { order, reason: `Đơn đã hết bảo hành từ ngày ${day(until)}. Bạn vẫn bấm Hỗ trợ để hỏi shop được.` };
    return { order, until };
  }
  const refuse = (ctx, code, reason) => screen(ctx, ui => messageView(ui, 'info', 'Chưa báo bảo hành được', reason, { icon: 'receipt', text: 'Xem đơn', data: `view:${code}` }));

  /** Tells the buyer once, wherever the claim was decided. Saved first, so a lost reply never repeats it. */
  async function announce(row) {
    store.closeWarranty(row.code, true);
    const order = store.warrantyOrder(row.code);
    if (row.ownerMessageId) await edit(row.ownerMessageId, ui => claimView(ui, order, { closed: true })).catch(() => {});
    // A refunded or cancelled order has its own message.
    if (order.status !== 'COMPLETED') return null;
    try {
      await send(Number(telegramIdFrom(order.customerId)), ui => resultView(ui, order, row.reason !== 'Warranty rejected'));
      return 'TOLD';
    } catch (error) {
      log.warn('[TELEGRAM-SHOP] WARRANTY_RESULT_PENDING', error.code || error.name);
      // Telegram certainly refused these for now. 403 means the buyer blocked the bot.
      if (error.code === 429 || error.code >= 500) store.closeWarranty(row.code, false);
      if (![400, 403].includes(error.code)) next = now() + Math.max(RETRY_MS, (error.retryAfter ?? 0) * 1000);
      return error.code === 403 ? 'BLOCKED' : 'UNSURE';
    }
  }
  async function sync() {
    if (now() < next) return;
    for (const row of store.decidedWarranties()) {
      await announce(row);
      if (now() < next) return;
    }
  }

  // ── Owner ───────────────────────────────────────────────────────────────
  function waiting(code) {
    const order = store.warrantyOrder(code);
    return order?.status === 'WARRANTY_OPEN' ? order : null;
  }
  const gone = ctx => edit(ctx.messageId, ui => noteView(ui, 'info', 'Yêu cầu này đã được xử lý', 'Gõ /baohanh để xem các đơn còn chờ.'));
  const confirm = approve => (ctx, code) => {
    const order = waiting(code);
    return order ? tell(order, ui => confirmView(ui, order, approve)) : gone(ctx);
  };
  async function decide(ctx, code, answer) {
    if (!['a', 'r'].includes(answer)) return;
    if (!waiting(code)) { await gone(ctx); return; }
    const result = await services.decideWarranty({ orderCode: code, decision: answer === 'a' ? 'approve' : 'reject' });
    if (result.outcome === 'blocked') { await edit(ctx.messageId, ui => noteView(ui, 'alert', 'Chưa đóng được yêu cầu', String(result.message).replace(/[*`]/g, ''))); return; }
    const row = store.decidedWarranties().find(item => item.code === code), told = row ? await announce(row) : 'TOLD';
    await edit(ctx.messageId, ui => noteView(ui, 'check', answer === 'a' ? `Đã bảo hành xong ${code}` : `Đã từ chối bảo hành ${code}`,
      `${TOLD[told]}${answer === 'r' && told === 'TOLD' ? ' Trả lời tin này để nhắn lý do.' : ''}`));
  }
  async function reopen(ctx, code) {
    const order = waiting(code);
    if (!order) { await gone(ctx); return; }
    const sent = await tell(order, ui => claimView(ui, order, { until: orderCoverage(order.row).until })), previous = store.warrantyCard(code);
    store.saveWarranty(code, sent.message_id);
    if (previous) void call('deleteMessage', { chat_id: ownerId, message_id: previous }).catch(() => {});
  }
  const list = () => { const orders = store.openWarranties(10); return send(ownerId, ui => listView(ui, orders, store.warrantyCount())); };
  const OWNER = { wlist: list, wopen: reopen, wdone: confirm(true), wno: confirm(false), wyes: decide,
    wdrop: ctx => call('deleteMessage', { chat_id: ownerId, message_id: ctx.messageId }).catch(() => {}) };

  return {
    sync, list,
    /** What the order card says about warranty. */
    about(code) {
      const order = store.warrantyOrder(code);
      return { canClaim: Boolean(order) && !check(code, order.customerId).reason, renewed: order?.warrantyCount > 0 };
    },
    /** The buyer's button. The next message they send becomes the claim. */
    ask(ctx, code) {
      const { order, until, reason } = check(code, ctx.customerId);
      if (reason) return refuse(ctx, code, reason);
      if (entries.size > 2000) entries.clear();
      entries.set(ctx.userId, { code, until: now() + ENTRY_MS });
      return screen(ctx, ui => askView(ui, order, until));
    },
    leave: userId => { entries.delete(userId); },
    /** True when this message is the buyer's claim. It must be asked before support, which would not open one. */
    async takes(ctx, message) {
      const entry = entries.get(ctx.userId);
      if (!entry) return false;
      if (entry.until < now() || /^\//.test(message.text ?? '')) { entries.delete(ctx.userId); return false; }
      if (message.reply_to_message && store.talkLink('buyer', ctx.userId, message.reply_to_message.message_id)) return false;
      const { order, until, reason } = check(entry.code, ctx.customerId);
      if (reason) { entries.delete(ctx.userId); await refuse(ctx, entry.code, reason); return true; }
      // The owner has it before the order changes, so a claim nobody knows about cannot exist.
      const card = await talk.deliver(message.from, message, (ui, person, text) => claimView(ui, { ...order, ...person }, { text, until }));
      if (!card) return true;
      entries.delete(ctx.userId);
      await services.openWarranty({ customerId: ctx.customerId, orderCode: entry.code });
      store.saveWarranty(entry.code, card);
      talk.begin(ctx.userId);
      await showOrder(ctx, entry.code);
      return true;
    },
    handles: action => Object.hasOwn(OWNER, action),
    act: (ctx, action, args) => OWNER[action](ctx, ...args),
  };
}
