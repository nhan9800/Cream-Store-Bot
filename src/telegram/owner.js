import { telegramIdFrom } from '../utils/telegramCustomer.js';
import { box, clip, esc, lines, money, raw, when } from './views.js';

const go = data => ({ callback_data: data });
const DRAFT_MS = 30 * 60_000;
const NOTIFY_RETRY_MS = 60_000;
const PREVIEW_CHARS = 2500;
const OVERDUE_MS = 30 * 60_000;
const REMIND_AGAIN_MS = 3 * 3600_000;
/** 23:00 to 07:00 in Vietnam: the reminder still arrives, without a sound. */
const atNight = time => { const hour = new Date(time + 7 * 3600_000).getUTCHours(); return hour >= 23 || hour < 7; };
const waited = ms => { const minutes = Math.floor(ms / 60_000), hours = Math.floor(minutes / 60);
  return hours >= 48 ? `${Math.floor(hours / 24)} ngày` : hours ? `${hours} giờ${minutes % 60 && hours < 10 ? ` ${minutes % 60} phút` : ''}` : `${minutes} phút`; };

const ERRORS = {
  ALREADY_HANDED_OVER: 'Đơn này đã được giao rồi.',
  ORDER_NOT_DELIVERABLE: 'Đơn này không còn chờ giao. Bạn kiểm tra thanh toán hoặc hoàn tiền trên Discord nhé.',
  DELIVERY_UNAVAILABLE: 'Đơn này đang được xử lý trên Discord nên bot chưa giao được.',
  ORDER_NOT_FOUND: 'Không tìm thấy đơn này.',
  CUSTOMER_UNREACHABLE: 'Khách đang chặn bot nên chưa gửi được. Đơn vẫn chờ giao, bạn thử lại sau nhé.',
  COPY_INCOMPLETE: 'Telegram không chuyển được nội dung này. Bạn gửi lại bằng chữ, ảnh hoặc file nhé.',
};
const failure = code => Object.assign(new Error(code), { code });

// ── Owner screens ─────────────────────────────────────────────────────────
/** Never a link: one tap would open a chat from the owner's own account. */
export const buyer = person => `<b>${clip(person.firstName, 40) || 'Khách Telegram'}</b>${person.username ? ` <code>@${esc(person.username)}</code>` : ''}`;

export function handOverView(ui, order) {
  const state = order.status === 'COMPLETED' || order.deliveryStatus === 'DELIVERED' ? 'done'
    : order.status === 'PROCESSING' ? (order.hasGoods ? 'sending' : 'waiting') : 'closed';
  const head = { waiting: `${ui.e('gift')} <b>Đơn đã trả tiền, chờ bạn giao</b>`, sending: `${ui.e('rocket')} <b>Đang gửi cho khách</b>`,
    done: `${ui.e('check')} <b>Đơn đã giao xong</b>`, closed: `${ui.e('cross')} <b>Đơn đã đóng, không cần giao</b>` }[state];
  return { text: lines(head,
    box(`${ui.e('receipt')} <code>${esc(order.code)}</code>`,
      `${ui.e('package')} <b>${clip(order.productName, 160)}</b> × ${order.quantity}`,
      `${ui.e('price')} ${money(order.totalAmount)}${order.paidAt ? ` · trả lúc ${when(order.paidAt)}` : ''}`,
      order.termLabel && `${ui.e('clock')} ${clip(order.termLabel, 80)}`,
      order.warrantyLabel && `${ui.e('shield')} ${clip(order.warrantyLabel, 170)}`,
      `${ui.e('support')} Khách: ${buyer(order)}`,
      // After this order's own code: a reply to the card is matched by its first code.
      order.earlier && `${ui.e('refresh')} Khách mua lại gói của đơn <code>${esc(order.earlier.code)}</code>, hạn ${when(order.earlier.expiryAt)}`),
    state === 'waiting' && 'Trả lời tin này bằng nội dung hàng (chữ, ảnh hoặc file). Bot cho bạn xem lại trước khi gửi.'),
  keyboard: [...(state === 'waiting' ? [[ui.button('gift', 'Giao hàng', go(`dgive:${order.code}`), 'success'),
    ui.button('check', 'Đã giao riêng', go(`dask:${order.code}`))]] : []), [ui.button('support', 'Nhắn khách', go(`dtalk:${order.code}`))]] };
}
const promptView = (ui, order) => ({ text: lines(`${ui.e('key')} <b>Gửi nội dung hàng cho đơn</b> <code>${esc(order.code)}</code>`, '',
  `${ui.e('package')} ${clip(order.productName, 160)} × ${order.quantity}`,
  'Gửi hết trong một tin. Khách chưa thấy gì cho tới khi bạn bấm “Gửi cho khách”.'),
markup: { force_reply: true, input_field_placeholder: 'Tài khoản, mã hoặc hướng dẫn' } });
const confirmDirectView = (ui, order) => ({ text: lines(`${ui.e('alert')} <b>Bạn đã giao riêng đơn này?</b>`, '',
  `${ui.e('receipt')} <code>${esc(order.code)}</code>`, `${ui.e('package')} ${clip(order.productName, 160)} × ${order.quantity}`, `${ui.e('support')} Khách: ${buyer(order)}`, '',
  'Đơn sẽ hoàn thành và khách nhận thông báo đã giao. Bước này không hoàn tác được.'),
keyboard: [[ui.button('check', 'Đúng, đã giao', go(`ddone:${order.code}`), 'success'), ui.button('back', 'Chưa', go(`dopen:${order.code}`))]] });
export function previewView(ui, order, draft) {
  const text = draft.text ?? '';
  return { text: lines(`${ui.e('search')} <b>Xem lại trước khi gửi</b>`,
    box(`${ui.e('receipt')} <code>${esc(order.code)}</code>`, `${ui.e('package')} ${clip(order.productName, 160)} × ${order.quantity}`, `${ui.e('support')} Khách: ${buyer(order)}`),
    draft.text ? `<tg-spoiler>${raw(text.slice(0, PREVIEW_CHARS))}</tg-spoiler>` : 'Bot sẽ chuyển nguyên ảnh hoặc file bạn vừa gửi.',
    text.length > PREVIEW_CHARS && `\n<i>Đang xem ${PREVIEW_CHARS} trong ${text.length} ký tự. Khách vẫn nhận đủ.</i>`, '',
    'Cần sửa thì trả lời tin này bằng nội dung mới.'),
  keyboard: [[ui.button('rocket', 'Gửi cho khách', go(`dsend:${order.code}:${draft.id}`), 'success'), ui.button('cross', 'Bỏ', go(`ddrop:${order.code}:${draft.id}`), 'danger')]] };
}
const noteView = (ui, icon, title, order, text) => ({ text: lines(`${ui.e(icon)} <b>${esc(title)}</b>`, order && `${ui.e('receipt')} <code>${esc(order.code)}</code>`, text && `\n${esc(text)}`), keyboard: [] });
const queueView = (ui, orders, total) => (orders.length ? { text: lines(`${ui.e('gift')} <b>${total} đơn chờ bạn giao</b>`, '', 'Đơn trả tiền trước xếp trên. Bấm vào đơn để giao.',
  total > orders.length && `Đang hiện ${orders.length} đơn đầu.`),
keyboard: orders.map(order => [ui.button('receipt', `${order.code} · ${order.productName.length > 30 ? `${order.productName.slice(0, 29).trimEnd()}…` : order.productName}`, go(`dopen:${order.code}`))]) }
  : { text: `${ui.e('check')} <b>Không có đơn nào chờ giao</b>`, keyboard: [] });

/** No order code in the text: a reply to a list must never be read as goods for its first order. */
export const reminderView = (ui, orders, time) => ({ text: lines(`${ui.e('alert')} <b>${orders.length} đơn đã trả tiền mà chưa giao</b>`, '',
  ...orders.slice(0, 10).map(order => `${ui.e('clock')} ${clip(order.productName, 70)} × ${order.quantity} · chờ <b>${waited(time - Date.parse(order.paidAt))}</b>`),
  orders.length > 10 && `và ${orders.length - 10} đơn khác, gõ /don để xem.`, '', 'Bấm vào đơn để giao.'),
keyboard: orders.slice(0, 10).map(order => [ui.button('gift', `Giao ${order.code}`, go(`dopen:${order.code}`), 'success')]) });

/**
 * The owner's side of the shop. Payment is automatic; every hand-over is a
 * decision made here. Drafts stay in memory and are never logged.
 */
export function createOwnerDesk({ ownerId, store, services, call, present, settle, write, now = Date.now, log = console }) {
  const drafts = new Map();
  let nextNotice = 0, nextReminder = 0, status = ownerId ? 'WAITING_FIRST_ORDER' : 'OWNER_NOT_SET', awaiting = null, draftId = 0;

  const content = view => ({ text: view.text, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_markup: view.markup ?? { inline_keyboard: view.keyboard ?? [] } });
  const send = (build, extra = {}) => present(build, view => call('sendMessage', { chat_id: ownerId, ...content(view), ...extra }));
  const edit = (messageId, build) => present(build, view => call('editMessageText', { chat_id: ownerId, message_id: messageId, ...content(view) }))
    .catch(error => { if (error.code !== 400) throw error; });
  const find = code => { const row = store.handOver(code); return row && { ...row, telegramId: telegramIdFrom(row.customerId) }; };
  function waiting(code) {
    const order = find(code);
    if (!order) throw failure('ORDER_NOT_FOUND');
    if (order.status === 'COMPLETED' || order.hasGoods || order.deliveryStatus === 'DELIVERED') throw failure('ALREADY_HANDED_OVER');
    if (order.status !== 'PROCESSING') throw failure('ORDER_NOT_DELIVERABLE');
    return order;
  }

  /** One card per order. It is moved to the bottom when opened from the list. */
  async function card(code, messageId = null) {
    const order = find(code);
    if (!order) throw failure('ORDER_NOT_FOUND');
    if (messageId && messageId === order.ownerMessageId) return edit(messageId, ui => handOverView(ui, order));
    const sent = await send(ui => handOverView(ui, order));
    store.saveOwnerMessage(code, sent.message_id);
    if (order.ownerMessageId) void call('deleteMessage', { chat_id: ownerId, message_id: order.ownerMessageId }).catch(() => {});
    return sent;
  }
  /** Never blocks the buyer's own confirmation. Discord still shows the paid order. */
  async function announce(row) {
    if (!ownerId || row.ownerMessageId || now() < nextNotice) return;
    try { row.ownerMessageId = (await card(row.code)).message_id; status = 'READY'; }
    catch (error) {
      nextNotice = now() + NOTIFY_RETRY_MS;
      status = [400, 403].includes(error.code) ? 'OWNER_MUST_OPEN_BOT' : 'RETRYING';
      log.warn('[TELEGRAM-SHOP] OWNER_NOTICE_PENDING', error.code || error.name);
    }
  }
  /** One message for all late orders, replaced each time and removed once everything is handed over. */
  async function remind() {
    if (!ownerId || now() < nextReminder) return;
    try {
      const late = store.overdue(OVERDUE_MS);
      let old = [];
      if (!late.length) old = store.replaceReminders();
      else if (late.some(order => !order.remindedAt || Date.parse(order.remindedAt) <= now() - REMIND_AGAIN_MS)) {
        const sent = await send(ui => reminderView(ui, late, now()), { disable_notification: atNight(now()) });
        old = store.replaceReminders(late.map(order => order.code), sent.message_id);
      }
      for (const id of old) void call('deleteMessage', { chat_id: ownerId, message_id: id }).catch(() => {});
    } catch (error) {
      nextReminder = now() + NOTIFY_RETRY_MS;
      log.warn('[TELEGRAM-SHOP] REMINDER_PENDING', error.code || error.name);
    }
  }
  async function closed(row) {
    drafts.delete(row.code);
    const order = row.ownerMessageId && find(row.code);
    if (order) await edit(row.ownerMessageId, ui => handOverView(ui, order)).catch(() => {});
  }

  async function draft(code, message) {
    const order = waiting(code), text = typeof message.text === 'string' && message.text.trim() ? message.text : null, previous = drafts.get(code);
    if (message.media_group_id && previous?.group === message.media_group_id) { previous.messageIds.push(message.message_id); return; }
    const value = { id: ++draftId, text, messageIds: [message.message_id], group: message.media_group_id ?? null, until: now() + DRAFT_MS };
    drafts.set(code, value);
    awaiting = null;
    await send(ui => previewView(ui, order, value));
  }
  async function deliver(ctx, code, id) {
    const order = waiting(code), value = drafts.get(code);
    if (!value || value.id !== Number(id) || value.until < now()) {
      return edit(ctx.messageId, ui => noteView(ui, 'clock', 'Bản xem trước này đã cũ', order, 'Đơn vẫn chờ giao. Trả lời lại tin đơn bằng nội dung hàng.'));
    }
    drafts.delete(code);
    try {
      if (value.text) await services.handOver({ orderCode: code, text: value.text });
      else {
        // A failed order update after this point must not send the files twice.
        const sent = value.copied ? value.messageIds : await call('copyMessages', { chat_id: order.telegramId, from_chat_id: ownerId, message_ids: value.messageIds })
          .catch(error => { throw failure(error.code === 403 ? 'CUSTOMER_UNREACHABLE' : 'COPY_INCOMPLETE'); });
        if (sent?.length !== value.messageIds.length) throw failure('COPY_INCOMPLETE');
        value.copied = true;
        await services.handOver({ orderCode: code });
      }
    } catch (error) { drafts.set(code, value); throw error; }
    store.retryNow(order.customerId);
    await settle();
    const delivered = find(code).deliveryStatus === 'DELIVERED';
    return edit(ctx.messageId, ui => (delivered ? noteView(ui, 'check', 'Khách đã nhận hàng', order)
      : noteView(ui, 'clock', 'Đã lưu hàng, bot đang gửi', order, 'Nếu khách đang chặn bot, hàng sẽ tự gửi khi khách mở lại bot.')));
  }

  const ACTIONS = {
    dlist: () => list(), dopen: (ctx, code) => card(code, ctx.messageId),
    async dgive(ctx, code) {
      const order = waiting(code);
      await send(ui => promptView(ui, order));
      awaiting = { code, until: now() + DRAFT_MS };
    },
    dtalk: async (ctx, code) => {
      const order = find(code);
      if (!order) throw failure('ORDER_NOT_FOUND');
      awaiting = null;
      await write(order);
    },
    dask: (ctx, code) => { const order = waiting(code); return edit(ctx.messageId, ui => confirmDirectView(ui, order)); },
    async ddone(ctx, code) {
      waiting(code);
      await services.handOver({ orderCode: code });
      await settle();
      const order = find(code);
      if (ctx.messageId !== order.ownerMessageId) await edit(ctx.messageId, ui => handOverView(ui, order));
    },
    dsend: deliver,
    ddrop: (ctx, code, id) => {
      if (drafts.get(code)?.id === Number(id)) drafts.delete(code);
      return edit(ctx.messageId, ui => noteView(ui, 'cross', 'Đã bỏ bản này', { code }, 'Khách chưa nhận gì. Đơn vẫn chờ giao.'));
    },
  };
  async function list() {
    const orders = store.waitingHandOver(10);
    await send(ui => queueView(ui, orders, store.waitingCount()));
  }
  async function guarded(operation) {
    try { return await operation(); }
    catch (error) {
      if (!Object.hasOwn(ERRORS, error.code)) throw error;
      return send(ui => noteView(ui, 'alert', 'Chưa giao được', null, ERRORS[error.code]));
    }
  }

  return {
    announce, remind, closed, list,
    /** The next message is no longer goods, for example because the owner started an announcement. */
    idle: () => { awaiting = null; },
    is: userId => Boolean(ownerId) && String(userId) === String(ownerId),
    handles: action => Object.hasOwn(ACTIONS, action),
    act: (ctx, action, args) => guarded(() => ACTIONS[action](ctx, ...args)),
    /** True when this owner message is goods for an order: a reply to an order card, prompt or preview. */
    async takes(message) {
      if (/^\//.test(message.text ?? '')) { awaiting = null; return false; }
      const replied = message.reply_to_message;
      const album = message.media_group_id && [...drafts].find(([, value]) => value.group === message.media_group_id)?.[0];
      const code = (replied?.from?.is_bot && /CN_\d{6,20}/.exec(replied.text ?? '')?.[0]) || album
        || (awaiting && awaiting.until > now() ? awaiting.code : null);
      if (!code) return false;
      await guarded(() => draft(code, message));
      return true;
    },
    status: () => status,
  };
}
