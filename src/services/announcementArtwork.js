import { db } from '../database/db.js';
import { createEmojiResolver } from '../utils/emojiHelper.js';
import { CORE_UI_EMOJI_SLOTS } from '../config/coreEmojiPack2026.js';

// Four different slots per edition: title, signature, rules, warranty.
// Slot names are resolved against the live inventory on every publication.
const styles = [
  [0x65cead, 'Tin mới từ Cenar', 'Đội ngũ Cenar', ['icon_sparkle','icon_heart','icon_book','verify_shield']],
  [0xe9ab68, 'Cenar cập nhật', 'Cảm ơn bạn đã đồng hành cùng Cenar', ['admin_order_week1','ticket_staff','icon_clipboard','cenar_partner_ok']],
  [0x9e9bf7, 'Bản tin Cenar', 'Cenar Store', ['icon_star','icon_group','icon_doc','panel_support']],
  [0x68bdec, 'Thông báo từ Cenar', 'Ban quản trị Cenar', ['icon_target','icon_heart_purple','icon_link','recovery_backup']],
  [0xf090a8, 'Cenar gửi bạn', 'Thân mến, Cenar Store', ['icon_crown','panel_partnership','icon_tip','status_check']],
  [0x86d1d8, 'Thông tin từ Cenar', 'Đội ngũ hỗ trợ Cenar', ['icon_fire','cenar_admin','partner_rules','warranty_shield']],
];
const key = guildId => 'announcement_artwork_v1:' + guildId;
const inFlight = new Set();

function select(guildId, content) {
  const previous = db.prepare('SELECT value FROM system_settings WHERE key=?').get(key(guildId));
  const last = Number(previous?.value ?? -1);
  const start = Number.isInteger(last) && last >= 0 && last < styles.length ? last + 1 : 0;
  const E = createEmojiResolver(guildId);
  const body = String(content || '');
  for (let i = 0; i < styles.length; i++) {
    const index = (start + i) % styles.length;
    const [color, title, signature, keys] = styles[index];
    // Resolve the art by exact name. Legacy aliases can collapse two slots
    // (for example cenar_admin and icon_clipboard) into the same emoji.
    const slots = keys.map(key => CORE_UI_EMOJI_SLOTS[key]);
    const icons = slots.map(slot => E.component(slot));
    if (icons.some((icon,j) => !icon || body.includes(':' + icon.id + '>') || body.includes(':' + icon.name + ':')
        || body.includes(':' + keys[j] + ':'))
        || new Set(icons.map(icon => icon.id)).size !== slots.length) continue;
    return { index, color, title, signature, announce: E(slots[0]), sign: E(slots[1]),
      rules: icons[2], warranty: icons[3], imageFirst: index % 2 === 1,
      compact: index % 3 === 1, footerRule: index % 3 === 2 };
  }
  throw Object.assign(new Error('No complete live artwork'), {
    code: 'ANNOUNCEMENT_EMOJI_NOT_READY', requestNotSent: true,
  });
}

// No writes on preview, cancellation, transport error or missing message ID.
// Successful Discord sends must never turn into retries due to a settings error.
export async function sendWithAnnouncementArtwork(guildId, content, send) {
  if (inFlight.has(guildId)) throw Object.assign(new Error('Announcement already sending'), {
    code: 'ANNOUNCEMENT_BUSY', requestNotSent: true,
  });
  inFlight.add(guildId);
  try {
    const style = select(guildId, content);
    const message = await send(style);
    if (message?.id) {
      try {
        db.prepare(`INSERT INTO system_settings(key,value) VALUES(?,?)
          ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=CURRENT_TIMESTAMP`)
          .run(key(guildId), String(style.index));
      } catch {
        console.warn('[ANNOUNCEMENT] Could not save artwork rotation after delivery');
      }
    }
    return message;
  } finally {
    inFlight.delete(guildId);
  }
}
