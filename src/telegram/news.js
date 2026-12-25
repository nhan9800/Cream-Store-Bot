import { lines } from './views.js';

const DRAFT_MS = 60 * 60_000;
const go = data => ({ callback_data: data });

const promptView = ui => ({ text: lines(`${ui.e('rocket')} <b>Soạn thông báo</b>`, '', 'Gửi chữ, ảnh, video hoặc album vào đây. Bot cho bạn xem trước rồi mới đăng.',
  'Khách chỉ thấy tên kênh và bot, không thấy tài khoản của bạn.'),
markup: { force_reply: true, input_field_placeholder: 'Nội dung thông báo' } });
const noteView = (ui, icon, text) => ({ text: `${ui.e(icon)} ${text}`, keyboard: [] });

/** `places`: [{ id, name, state, link }]. State is open, posted, unknown, or the reason the last try failed. */
export function draftView(ui, { id, album }, places) {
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
    ...(open.length ? [[ui.button('refresh', 'Soạn lại', go('news')), ui.button('cross', 'Bỏ', go(`ndrop:${id}`), 'danger')]] : []),
  ] };
}

/**
 * Announcements written by the owner and posted by the bot. Nothing becomes
 * public without a preview and a press, and one press can never post twice.
 * Telegram shows a bot's animated emoji in groups but not in channels.
 */
export function createNews({ ownerId, call, present, channel, group = null, buttons, now = Date.now, log = console }) {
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
    // The preview is what gets posted, so a later edit of the original changes nothing.
    if (!album) {
      try { ids = [(await copy(ownerId, message.message_id)).message_id]; }
      catch (error) {
        if (error.code !== 400) throw error;
        return send(ui => noteView(ui, 'alert', 'Telegram không cho bot đăng loại tin này. Bạn gửi chữ, ảnh hoặc video nhé.'));
      }
    }
    draft = { id: ++lastId, album, ids, done: new Map(), until: now() + DRAFT_MS };
    const value = draft;
    return send(ui => draftView(ui, value, places(value)));
  }
  const copy = (chatId, messageId, animated = true) => {
    const send = view => call('copyMessage', { chat_id: chatId, from_chat_id: ownerId, message_id: messageId, reply_markup: { inline_keyboard: view.keyboard } });
    return animated ? present(ui => ({ keyboard: buttons(ui) }), send) : send({ keyboard: buttons() });
  };
  const post = (chatId, value) => (value.album ? call('copyMessages', { chat_id: chatId, from_chat_id: ownerId, message_ids: value.ids }).then(sent => sent[0])
    : copy(chatId, value.ids[0], chatId !== channel.chatId()));

  async function publish(ctx, id, target) {
    const value = draft;
    if (!value || value.id !== Number(id) || value.until < now()) return edit(ctx.messageId, ui => noteView(ui, 'clock', 'Bản này đã cũ. Gõ /thongbao để soạn lại.'));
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
