import { buyer } from './owner.js';
import { esc, lines, raw } from './views.js';

const TALK_MS = 30 * 60_000;
const WINDOW_MS = 10 * 60_000;
const MAX_IN_WINDOW = 15;
/** Longer texts are copied under the card, because a card adds words of its own to Telegram's 4096 limit. */
const CARD_CHARS = 3000;
const REFUSED = 'Telegram không chuyển được loại tin này. Bạn gửi chữ, ảnh hoặc file nhé.';

const cardView = (ui, person, text) => ({ text: lines(`${ui.e('support')} <b>Khách nhắn:</b> ${buyer(person)}`, text !== null && `<blockquote>${raw(text)}</blockquote>`,
  '<i>Trả lời tin này, bot chuyển lại cho khách.</i>'), keyboard: [] });
const promptView = (ui, order) => ({ text: lines(`${ui.e('support')} <b>Nhắn cho khách của đơn</b> <code>${esc(order.code)}</code>`, '',
  `Khách: ${buyer(order)}`, 'Trả lời tin này. Khách nhận được ngay và chỉ thấy bot của shop.'),
markup: { force_reply: true, input_field_placeholder: 'Tin nhắn cho khách' } });
const answerButton = ui => ({ keyboard: [[ui.button('support', 'Trả lời shop', { callback_data: 'help' })]] });

/**
 * Carries messages between buyers and the owner. Both sides only ever see the
 * bot: the owner's account is never linked, named or forwarded. Links between
 * the two chats are stored, so an answer still finds its buyer after a restart.
 */
export function createTalk({ ownerId, store, call, present, now = Date.now, log = console }) {
  const sent = new Map(), albums = new Map();
  let ownerAlbum = null;

  const quote = messageId => (messageId ? { reply_parameters: { message_id: messageId, allow_sending_without_reply: true } } : {});
  const say = (chatId, icon, text, replyTo) => present(ui => ({ text: `${ui.e(icon)} ${text}` }), view => call('sendMessage', { chat_id: chatId, text: view.text, parse_mode: 'HTML', ...quote(replyTo) })).catch(() => {});
  /** A reaction is the receipt, so the chat does not fill up with confirmations. */
  const receipt = (chatId, messageId) => call('setMessageReaction', { chat_id: chatId, message_id: messageId, reaction: [{ type: 'emoji', emoji: '👍' }] })
    .catch(() => say(chatId, 'check', 'Đã gửi.', messageId));
  const sendCard = (build, extra) => present(build, view => call('sendMessage', { chat_id: ownerId, text: view.text, parse_mode: 'HTML',
    link_preview_options: { is_disabled: true }, ...(view.markup || view.keyboard?.length ? { reply_markup: view.markup ?? { inline_keyboard: view.keyboard } } : {}), ...extra }));

  function allowed(userId) {
    const times = (sent.get(userId) ?? []).filter(time => time > now() - WINDOW_MS);
    if (sent.size > 5000) sent.clear();
    sent.set(userId, times);
    if (times.length >= MAX_IN_WINDOW) return false;
    times.push(now());
    return true;
  }

  /** Returns the owner's card, or null once the buyer has been told that nothing arrived. `build` replaces the ordinary card. */
  async function toShop(from, message, build = cardView) {
    const userId = String(from.id), group = message.media_group_id ?? null, previous = albums.get(userId);
    const album = group && previous?.group === group ? previous : null;
    if (!album && !allowed(userId)) { await say(from.id, 'clock', 'Shop đã nhận nhiều tin của bạn. Bạn chờ vài phút rồi gửi tiếp nhé.', message.message_id); return null; }
    const answered = message.reply_to_message && store.talkLink('buyer', userId, message.reply_to_message.message_id)?.replyTo;
    const text = typeof message.text === 'string' && message.text.length <= CARD_CHARS ? message.text : null;
    const link = messageId => store.saveTalkLink('shop', ownerId, messageId, userId, message.message_id);
    let card = album?.card;
    try {
      if (!card) {
        card = (await sendCard(ui => build(ui, { firstName: from.first_name, username: from.username }, text), quote(answered))).message_id;
        link(card);
        if (albums.size > 2000) albums.clear();
        if (group) albums.set(userId, { group, card });
      }
      if (text === null) link((await call('copyMessage', { chat_id: ownerId, from_chat_id: from.id, message_id: message.message_id, ...quote(card) })).message_id);
    } catch (error) {
      log.warn('[TELEGRAM-SHOP] TALK_NOT_DELIVERED', error.code || error.name);
      const refused = error.code === 400 && card;
      if (refused && !album) void call('deleteMessage', { chat_id: ownerId, message_id: card }).catch(() => {});
      await say(from.id, 'alert', refused ? REFUSED : 'Tin này có thể chưa tới shop. Bạn gửi lại sau ít phút nhé.', message.message_id);
      return null;
    }
    await receipt(from.id, message.message_id);
    return card;
  }

  async function toBuyer(link, message) {
    const chatId = Number(link.telegramId);
    try {
      const copy = await present(answerButton, view => call('copyMessage', { chat_id: chatId, from_chat_id: ownerId, message_id: message.message_id,
        reply_markup: { inline_keyboard: view.keyboard }, ...quote(link.replyTo) }));
      store.saveTalkLink('buyer', chatId, copy.message_id, link.telegramId, message.message_id);
    } catch (error) {
      log.warn('[TELEGRAM-SHOP] ANSWER_NOT_DELIVERED', error.code || error.name);
      return say(ownerId, 'alert', error.code === 403 ? 'Khách đang chặn bot nên chưa nhận được tin này.' : error.code === 400 ? REFUSED
        : 'Chưa rõ tin này đã tới khách chưa. Bạn chờ một chút rồi gửi lại nếu cần.', message.message_id);
    }
    return receipt(ownerId, message.message_id);
  }

  return {
    /** From here on, what this buyer writes goes to the shop until they press a button or use a command. */
    begin: userId => { if (ownerId) store.saveTalk(userId, now() + TALK_MS); return Boolean(ownerId); },
    end: userId => store.endTalk(userId),
    deliver: toShop,
    /** True when a buyer's message was meant for the shop: they opened support, or replied to an answer. */
    async takes(from, message) {
      if (!ownerId || /^\//.test(message.text ?? '')) return false;
      const replied = message.reply_to_message && store.talkLink('buyer', from.id, message.reply_to_message.message_id);
      if (!replied && !store.talking(from.id)) return false;
      store.saveTalk(from.id, now() + TALK_MS);
      await toShop(from, message);
      return true;
    },
    /** True when the owner replied to a buyer's message. */
    async answers(message) {
      if (/^\//.test(message.text ?? '')) return false;
      const group = message.media_group_id ?? null;
      const link = (message.reply_to_message && store.talkLink('shop', ownerId, message.reply_to_message.message_id))
        || (group && ownerAlbum?.group === group ? ownerAlbum.link : null);
      if (!link) return false;
      ownerAlbum = group ? { group, link } : null;
      await toBuyer(link, message);
      return true;
    },
    /** The owner writes first, from an order card. */
    async write(order) {
      const prompt = await sendCard(ui => promptView(ui, order));
      store.saveTalkLink('shop', ownerId, prompt.message_id, order.telegramId, null);
    },
  };
}
