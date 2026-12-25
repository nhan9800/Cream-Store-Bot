const RECHECK_MS = 5 * 60_000;
const RECONNECT_MS = 30_000;
const TRUST_MS = 24 * 3600_000;
/** After a long outage only recent orders are announced, never a flood of old ones. */
const NOTICE_WINDOW_MS = 6 * 3600_000;

/** Accepts @name, a t.me link or a -100… ID. */
export function channelTarget(value) {
  const text = String(value ?? '').trim();
  if (/^-100\d{5,15}$/.test(text)) return text;
  const name = /^(?:@|(?:https:\/\/)?t\.me\/)?([a-z]\w{3,31})$/i.exec(text)?.[1];
  return name ? `@${name}` : null;
}

/** Link of the customers' chat group. Unlike the channel, a private group with an invite link works too. */
export function groupLink(value) {
  const text = String(value ?? '').trim(), invite = /^(?:https:\/\/)?t\.me\/(\+[\w-]{10,40})$/.exec(text)?.[1], name = channelTarget(text);
  return invite ? `https://t.me/${invite}` : name?.startsWith('@') ? `https://t.me/${name.slice(1)}` : null;
}

/**
 * The shop's announcement channel. Buyers must be in it to see prices, and it
 * hears about paid orders from every storefront. Only a real channel is
 * accepted, because there only administrators can post.
 */
export function createShopChannel({ target, call, store, publish, now = Date.now, log = console }) {
  const members = new Map();
  let status = target ? 'CONNECTING' : 'NOT_SET', chatId = null, url = null, botName = null, botId = null, since = null;
  let flight = null, nextConnect = 0, nextNotice = 0;

  async function inspect() {
    if (!botId) { const me = await call('getMe'); botId = me.id; botName = me.username; }
    const chat = await call('getChat', { chat_id: target });
    if (chat.type !== 'channel') return 'NOT_A_CHANNEL';
    const link = /^\w{4,32}$/.test(chat.username || '') ? `https://t.me/${chat.username}` : chat.invite_link;
    if (!/^https:\/\/t\.me\/\S+$/.test(link || '')) return 'NO_LINK';
    url = link;
    const me = await call('getChatMember', { chat_id: chat.id, user_id: botId });
    if (me.status !== 'administrator' || !me.can_post_messages) return 'BOT_NOT_ADMIN';
    chatId = chat.id;
    since = store.channelSince(String(chat.id));
    return 'READY';
  }
  function connect({ force = false } = {}) {
    if (!target || (!force && now() < nextConnect)) return flight ?? Promise.resolve();
    nextConnect = now() + RECONNECT_MS;
    flight ||= inspect().catch(error => (error.code === 403 ? 'BOT_NOT_ADMIN' : error.code === 400 ? 'NOT_FOUND' : 'RETRYING')).then(next => {
      if (next !== status) log.log('[TELEGRAM-SHOP] CHANNEL', next);
      status = next;
    }).finally(() => { flight = null; });
    return flight;
  }

  /** IN, OUT, or UNKNOWN when Telegram cannot tell. Without a channel everyone is IN. */
  async function check(userId, { fresh = false } = {}) {
    if (!target) return 'IN';
    const seen = members.get(userId) ?? -Infinity;
    if (!fresh && seen > now() - RECHECK_MS) return 'IN';
    if (status !== 'READY') await connect();
    if (status !== 'READY') return 'UNKNOWN';
    try {
      const member = await call('getChatMember', { chat_id: chatId, user_id: Number(userId) });
      const joined = ['creator', 'administrator', 'member'].includes(member.status) || (member.status === 'restricted' && member.is_member === true);
      if (members.size > 10_000) members.clear();
      if (joined) members.set(userId, now()); else members.delete(userId);
      return joined ? 'IN' : 'OUT';
    } catch (error) {
      if (error.code === 400 && /user not found|participant_id_invalid|user_not_participant/i.test(error.description)) { members.delete(userId); return 'OUT'; }
      if ([400, 403].includes(error.code)) { await connect({ force: true }); return 'UNKNOWN'; }
      // A network hiccup must not lock out someone who joined earlier today.
      return seen > now() - TRUST_MS ? 'IN' : 'UNKNOWN';
    }
  }

  /** One order per call, so a busy moment stays far below Telegram's channel limit. */
  async function announce() {
    if (!target) return;
    if (status !== 'READY') { await connect(); return; }
    if (now() < nextNotice) return;
    const order = store.nextNotice(new Date(Math.max(Date.parse(since), now() - NOTICE_WINDOW_MS)).toISOString());
    if (!order) return;
    // Saved first: a lost reply may cost one notice but can never post it twice.
    store.saveNotice(order.code, null);
    try { store.saveNotice(order.code, (await publish(chatId, order, botName)).message_id); }
    catch (error) {
      if (Number.isInteger(error.code)) store.forgetNotice(order.code);
      nextNotice = now() + Math.max(60_000, (error.retryAfter ?? 0) * 1000);
      if ([400, 403].includes(error.code)) await connect({ force: true });
      log.warn('[TELEGRAM-SHOP] CHANNEL_NOTICE_PENDING', error.code || error.name);
    }
  }
  /** Where the bot may post, or null while it cannot. */
  return { connect, check, announce, url: () => url, chatId: () => (status === 'READY' ? chatId : null), status: () => status };
}
