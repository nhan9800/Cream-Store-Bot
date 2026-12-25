import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const DIR = path.resolve(import.meta.dirname, '../../assets/telegram');
export const EMOJI = Object.freeze(JSON.parse(fs.readFileSync(path.join(DIR, 'emoji.json'), 'utf8')));
const SLOTS = Object.keys(EMOJI);
const bare = value => String(value || '').replace(/\uFE0F/g, '');
const RETRY_MS = 10 * 60_000;
const SHOP_NAME = 'CENAR STORE';
// name_1 to name_10, skipping the space.
const NAME_SLOTS = [...SHOP_NAME].map((char, i, all) => (char === ' ' ? null : `name_${all.slice(0, i + 1).filter(c => c !== ' ').length}`));

export const mediaFile = name => fs.readFileSync(path.join(DIR, name));

/**
 * Publishes the Cenar artwork as one Telegram custom-emoji pack owned by the
 * shop owner. The name contains the artwork hash, so a restart finds the same
 * pack and new artwork gets a new one.
 */
export function createEmojiPack({ call, ownerId, now = Date.now, log = console, readFile = mediaFile }) {
  let ids = new Map(), flight = null, nextTry = 0, status = 'NOT_READY';

  async function load(username) {
    const files = SLOTS.map(slot => readFile(`emoji/${slot}.webm`));
    const hash = createHash('sha256');
    for (const file of files) hash.update(file);
    const name = `cenar_${hash.digest('hex').slice(0, 10)}_by_${username}`;
    let set = await call('getStickerSet', { name }).catch(error => {
      if (error.code === 400) return null;
      throw error;
    });
    if (!set) {
      if (!ownerId) { status = 'OWNER_NOT_SET'; return; }
      await call('createNewStickerSet', {
        user_id: ownerId, name, title: 'Cenar Store', sticker_type: 'custom_emoji',
        stickers: SLOTS.map(slot => ({ sticker: `attach://${slot}`, format: 'video',
          emoji_list: [EMOJI[slot].emoji], keywords: EMOJI[slot].keywords.split(' ') })),
      }, { files: Object.fromEntries(SLOTS.map((slot, i) => [slot, { data: files[i], name: `${slot}.webm`, type: 'video/webm' }])), timeoutMs: 180_000 });
      set = await call('getStickerSet', { name });
    }
    const byEmoji = new Map((set.stickers || []).map(sticker => [bare(sticker.emoji), sticker.custom_emoji_id]));
    ids = new Map(SLOTS.map(slot => [slot, byEmoji.get(bare(EMOJI[slot].emoji))]).filter(([, id]) => /^\d+$/.test(id || '')));
    status = ids.size === SLOTS.length ? 'READY' : 'PARTIAL';
    log.log('[TELEGRAM-SHOP] EMOJI_PACK', status, ids.size);
  }
  /** The shop works with ordinary emoji until this succeeds. */
  function prepare(username, { force = false } = {}) {
    if (status === 'READY' || !username || (!force && now() < nextTry)) return Promise.resolve();
    nextTry = now() + RETRY_MS;
    flight ||= load(username).catch(error => {
      status = 'FAILED';
      log.warn('[TELEGRAM-SHOP] EMOJI_PACK_PENDING', error.code);
    }).finally(() => { flight = null; });
    return flight;
  }
  return { prepare, id: slot => ids.get(slot), status: () => status };
}

/** Presentation helpers for one render: animated when allowed, ordinary otherwise. */
export function createUi(pack, animated) {
  const customId = slot => (animated ? pack?.id(slot) : undefined);
  const plain = slot => EMOJI[slot]?.emoji ?? '';
  const letters = [...SHOP_NAME].map((char, i) => (char === ' ' ? ' ' : customId(NAME_SLOTS[i])));
  return {
    animated: Boolean(animated && pack?.id('cart')),
    e: slot => (customId(slot) ? `<tg-emoji emoji-id="${customId(slot)}">${plain(slot)}</tg-emoji>` : plain(slot)),
    /** The shop name in its own moving letters, or bold text unless every letter is available. */
    name: () => (letters.every(Boolean)
      ? letters.map((id, i) => (id === ' ' ? ' ' : `<tg-emoji emoji-id="${id}">${plain(NAME_SLOTS[i])}</tg-emoji>`)).join('')
      : `<b>${SHOP_NAME}</b>`),
    button(slot, text, action, style) {
      const id = slot && customId(slot);
      return { text: id || !slot ? text : `${plain(slot)} ${text}`, ...action,
        ...(id ? { icon_custom_emoji_id: id } : {}), ...(style ? { style } : {}) };
    },
  };
}
