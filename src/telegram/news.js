import { createUi } from './emoji.js';
import { lines, raw } from './views.js';

const DRAFT_MS = 60 * 60_000;
const PLAIN = createUi(null, false);
const go = data => ({ callback_data: data });

/** The looks an announcement can take. The first match in the owner's own words is suggested, and one press changes it. */
export const KINDS = Object.freeze({
  luuy: { name: 'Lưu ý', icon: 'alert', media: 'news-note', test: /lưu ý|tạm (?:ngưng|dừng)|bảo trì|sự cố|xin lỗi|cảnh báo/i },
  sale: { name: 'Ưu đãi', icon: 'gift', media: 'news-sale', test: /giảm|sale|ưu đãi|khuyến mãi|voucher|tặng/i },
  moi: { name: 'Hàng mới', icon: 'package', media: 'news-new', test: /hàng mới|về hàng|có hàng|mở bán|ra mắt/i },
  tin: { name: 'Thông báo', icon: 'rocket', media: 'news', test: /(?:)/ },
});
const kindOf = text => Object.keys(KINDS).find(id => KINDS[id].test.test(text.normalize('NFC')));
/** Styling the owner added by hand is worth more than our layout. */
const STYLED = new Set(['bold', 'italic', 'underline', 'strikethrough', 'spoiler', 'code', 'pre', 'text_link', 'text_mention', 'custom_emoji', 'blockquote', 'expandable_blockquote']);
const CAPTION = 1024, MESSAGE = 4096, TITLE = 90;
const seen = html => html.replace(/<[^>]+>/g, '').replace(/&(?:amp|lt|gt);/g, '&').length;

const PRICE = String.raw`\d{1,3}(?:[.,]\d{3})+\s?(?:đ|vnđ|vnd)?|\d+\s?(?:đ|k|vnđ|vnd)`;
const PRICES = new RegExp(String.raw`(?<![\w.,/])(?:(${PRICE})(\s*(?:→|-&gt;|=&gt;|➜)\s*))?(${PRICE})(?![\p{L}\d])`, 'giu');
const prices = html => (/https?:|t\.me\//i.test(html) ? html : html.replace(PRICES, (_, old, _arrow, price) => (old ? `<s>${old}</s> → <b>${price}</b>` : `<b>${price}</b>`)));

/** The owner's words, unchanged, set out as title, text and lists. */
export function newsText(ui, kindId, text) {
  const kind = KINDS[kindId], rows = text.replace(/\r/g, '').split('\n').map(row => row.trim());
  while (rows.length && !rows[0]) rows.shift();
  const title = rows.length && rows[0].length <= TITLE && !/^[-•*–]\s/.test(rows[0]) ? rows.shift() : kind.name;
  const out = [], list = [];
  const close = () => { if (list.length) out.push(`<blockquote>${list.splice(0).join('\n')}</blockquote>`); };
  for (const row of rows) {
    const item = /^[-•*–]\s+(.+)$/.exec(row)?.[1];
    if (item) { list.push(`${ui.e('check')} ${prices(raw(item))}`); continue; }
    close();
    // A list already stands apart, so it needs no empty line after it.
    if (row || (out.at(-1) && !out.at(-1).endsWith('</blockquote>'))) out.push(prices(raw(row)));
  }
  close();
  while (out.length && !out.at(-1)) out.pop();
  if (!out[0]) out.shift();
  return lines(`${/^\p{Extended_Pictographic}/u.test(title) ? '' : `${ui.e(kind.icon)} `}<b>${raw(title)}</b>`, out.length > 0 && `\n${out.join('\n')}`);
}

const promptView = ui => ({ text: lines(`${ui.e('rocket')} <b>Soạn thông báo</b>`, '', 'Gửi chữ, ảnh, video hoặc album vào đây. Bot dàn bài, cho bạn xem trước rồi mới đăng.', '',
  'Dòng đầu là tiêu đề. Dòng bắt đầu bằng dấu - thành danh sách. Giá viết <code>99k → 65k</code> sẽ được gạch giá cũ.', '',
  'Khách chỉ thấy tên kênh và bot, không thấy tài khoản của bạn.'),
markup: { force_reply: true, input_field_placeholder: 'Nội dung thông báo' } });
const noteView = (ui, icon, text) => ({ text: `${ui.e(icon)} ${text}`, keyboard: [] });

/** `places`: [{ id, name, state, link }]. State is open, posted, unknown, or the reason the last try failed. */
export function draftView(ui, { id, album, text = null, kind = null, done = null }, places) {
  const open = places.filter(place => !['posted', 'unknown'].includes(place.state)), tried = places.filter(place => place.state !== 'open');
  const title = open.length ? 'Đăng thông báo phía trên?' : 'Đã xử lý thông báo này';
  const row = place => (place.state === 'posted' ? `${ui.e('check')} Đã đăng ${place.name}${place.link ? `: <a href="${place.link}">xem tin</a>` : ''}`
    : place.state === 'unknown' ? `${ui.e('clock')} Chưa rõ ${place.name} đã có tin chưa. Mở ${place.name} xem trước khi soạn lại.`
      : `${ui.e('alert')} Chưa đăng được ${place.name}: ${place.state}`);
  const post = (text, target, style) => ui.button('rocket', text, go(`npost:${id}:${target}`), style);
  return { text: lines(`${ui.e('rocket')} <b>${title}</b>`, tried.length > 0 && `\n${tried.map(row).join('\n')}`,
    open.length > 0 && album && '\nTelegram không cho gắn nút mua vào album.'),
  keyboard: [
    ...(open.length > 1 ? [[post('Đăng kênh và nhóm', 'all', 'success')], open.map(place => post(`Chỉ ${place.name}`, place.id))]
      : open.map(place => [post(`Đăng ${place.name}`, place.id, 'success')])),
    ...(open.length && text && !done?.size ? [Object.entries(KINDS).reverse().slice(0, 2), Object.entries(KINDS).reverse().slice(2)].map(row => row.map(([key, item]) => ui.button(item.icon, `Mẫu ${item.name}`, go(`nkind:${id}:${key}`), key === kind ? 'primary' : undefined)))
      .concat([[ui.button('receipt', 'Giữ nguyên bài gốc', go(`nkind:${id}:goc`), kind ? undefined : 'primary')]]) : []),
    ...(open.length ? [[ui.button('refresh', 'Soạn lại', go('news')), ui.button('cross', 'Bỏ', go(`ndrop:${id}`), 'danger')]] : []),
  ] };
}

/**
 * Announcements written by the owner and posted by the bot. Nothing becomes
 * public without a preview and a press, and one press can never post twice.
 * Telegram shows a bot's animated emoji in groups but not in channels.
 */
export function createNews({ ownerId, call, present, animate, channel, group = null, buttons, now = Date.now, log = console }) {
  let awaiting = null, draft = null, lastId = 0;
  const PLACES = [
    { id: 'kenh', name: 'kênh', chat: () => channel.chatId(), url: () => channel.url() },
    { id: 'nhom', name: 'nhóm', chat: () => group?.id ?? null, url: () => group?.url ?? null },
  ];
  const content = view => ({ text: view.text, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_markup: view.markup ?? { inline_keyboard: view.keyboard } });
  const send = build => present(build, view => call('sendMessage', { chat_id: ownerId, ...content(view) }));
  const edit = (messageId, build) => present(build, view => call('editMessageText', { chat_id: ownerId, message_id: messageId, ...content(view) }))
    .catch(error => { if (error.code !== 400) throw error; });
  const places = value => PLACES.filter(place => place.chat() || value.done.has(place.id)).map(place => ({ id: place.id, name: place.name, state: 'open', ...value.done.get(place.id) }));

  async function compose() {
    draft = null;
    await channel.connect({ force: true });
    if (!PLACES.some(place => place.chat())) {
      return send(ui => noteView(ui, 'alert', 'Bot chưa nối được kênh hay nhóm nào. Kiểm tra bot đã là quản trị viên của kênh và đã vào nhóm.'));
    }
    const prompt = await send(promptView);
    awaiting = { promptId: prompt.message_id, until: now() + DRAFT_MS };
    return prompt;
  }
  async function take(message) {
    awaiting = null;
    const album = message.media_group_id ?? null;
    let ids = [message.message_id];
    const words = message.text ?? message.caption ?? '', text = !album && words.trim() && seen(newsText(PLAIN, 'tin', words)) <= (message.text ? MESSAGE : CAPTION) - 60 ? words : null;
    const value = { id: ++lastId, album, ids, text, media: !message.text, source: message.message_id, kind: null, done: new Map(), until: now() + DRAFT_MS };
    if (text && !(message.entities ?? message.caption_entities ?? []).some(entity => STYLED.has(entity.type))) value.kind = kindOf(words);
    if (!album && !await preview(value)) return send(ui => noteView(ui, 'alert', 'Telegram không cho bot đăng loại tin này. Bạn gửi chữ, ảnh hoặc video nhé.'));
    draft = value;
    return card(value);
  }
  /** What the owner sees here is what gets posted, so a later edit of the original changes nothing. */
  async function preview(value) {
    try {
      value.ids = [(await (value.kind ? designed(ownerId, value, value.source) : copy(ownerId, value.source))).message_id];
      return true;
    } catch (error) { if (error.code !== 400) throw error; return false; }
  }
  const card = async value => { value.cardId = (await send(ui => draftView(ui, value, places(value)))).message_id; };
  async function restyle(ctx, id, kind) {
    const value = draft;
    if (!value || value.id !== Number(id) || value.until < now()) return stale(ctx);
    if (!value.text || value.done.size || !(kind === 'goc' || Object.hasOwn(KINDS, kind)) || (value.kind ?? 'goc') === kind) return null;
    const old = [value.ids[0], value.cardId], before = value.kind;
    value.kind = kind === 'goc' ? null : kind;
    // Only what the owner has seen may be posted, so a preview that failed changes nothing.
    let shown = false;
    try { shown = await preview(value); } finally { if (!shown) value.kind = before; }
    if (!shown) return null;
    await card(value);
    for (const messageId of old) void call('deleteMessage', { chat_id: ownerId, message_id: messageId }).catch(() => {});
    return null;
  }
  const stale = ctx => edit(ctx.messageId, ui => noteView(ui, 'clock', 'Bản này đã cũ. Gõ /thongbao để soạn lại.'));
  /** Our layout: a moving banner over the text, the owner's own photo or video, or text alone when it is long. */
  function designed(chatId, value, source, animated = true) {
    const build = ui => ({ caption: newsText(ui, value.kind, value.text), keyboard: buttons(ui) });
    const deliver = view => {
      const common = { chat_id: chatId, parse_mode: 'HTML', reply_markup: { inline_keyboard: view.keyboard } };
      if (value.media) return call('copyMessage', { ...common, from_chat_id: ownerId, message_id: source, caption: view.caption });
      return seen(view.caption) <= CAPTION ? animate(KINDS[value.kind].media, { ...common, caption: view.caption })
        : call('sendMessage', { ...common, text: view.caption, link_preview_options: { is_disabled: true } });
    };
    return animated ? present(build, deliver) : deliver(build(PLAIN));
  }
  const copy = (chatId, messageId, animated = true) => {
    const send = view => call('copyMessage', { chat_id: chatId, from_chat_id: ownerId, message_id: messageId, reply_markup: { inline_keyboard: view.keyboard } });
    return animated ? present(ui => ({ keyboard: buttons(ui) }), send) : send({ keyboard: buttons() });
  };
  const post = (chatId, value) => (value.album ? call('copyMessages', { chat_id: chatId, from_chat_id: ownerId, message_ids: value.ids }).then(sent => sent[0])
    : value.kind ? designed(chatId, value, value.ids[0], chatId !== channel.chatId()) : copy(chatId, value.ids[0], chatId !== channel.chatId()));

  async function publish(ctx, id, target) {
    const value = draft;
    if (!value || value.id !== Number(id) || value.until < now()) return stale(ctx);
    for (const place of PLACES) {
      const chatId = place.chat();
      if (!chatId || !['all', place.id].includes(target) || ['posted', 'unknown'].includes(value.done.get(place.id)?.state)) continue;
      // Set first: if the reply is lost, the button does not come back.
      value.done.set(place.id, { state: 'unknown' });
      try {
        const sent = await post(chatId, value), url = place.url();
        value.done.set(place.id, { state: 'posted', link: /^https:\/\/t\.me\/\w+$/.test(url || '') && sent?.message_id ? `${url}/${sent.message_id}` : null });
      } catch (error) {
        log.warn('[TELEGRAM-SHOP] NEWS_NOT_POSTED', error.code || error.name);
        if (Number.isInteger(error.code)) {
          value.done.set(place.id, { state: error.code === 429 ? 'Telegram đang giới hạn, thử lại sau ít phút.'
            : error.code === 403 || /chat not found|not enough rights|have no rights|need administrator/i.test(error.description || '') ? 'bot chưa ở đó hoặc chưa được gửi tin.'
              : 'Telegram từ chối nội dung này.' });
        }
      }
    }
    return edit(ctx.messageId, ui => draftView(ui, value, places(value)));
  }

  const ACTIONS = {
    news: compose,
    npost: publish,
    nkind: restyle,
    ndrop: (ctx, id) => {
      if (draft?.id === Number(id)) draft = null;
      return edit(ctx.messageId, ui => noteView(ui, 'cross', 'Đã bỏ thông báo này. Chưa đăng ở đâu cả.'));
    },
  };
  return {
    handles: action => Object.hasOwn(ACTIONS, action),
    act: (ctx, action, args) => ACTIONS[action](ctx, ...args),
    /** The next message is no longer an announcement, for example because the owner started a hand-over. */
    idle: () => { awaiting = null; },
    /** True when this owner message is the announcement they were asked for. */
    async takes(message) {
      if (message.media_group_id && draft?.album === message.media_group_id) { draft.ids.push(message.message_id); return true; }
      if (/^\//.test(message.text ?? '')) { awaiting = null; return false; }
      const replied = message.reply_to_message?.message_id;
      if (!awaiting || awaiting.until < now() || (replied && replied !== awaiting.promptId)) return false;
      await take(message);
      return true;
    },
  };
}
