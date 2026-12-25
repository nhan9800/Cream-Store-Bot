import { escapeMarkdown } from 'discord.js';
import { db } from '../database/db.js';
import { isTelegramCustomer } from '../utils/telegramCustomer.js';

export function isDiscordCustomerId(id) {
  return /^\d{15,22}$/.test(String(id || '')) && !isTelegramCustomer(id);
}

export async function resolveOrderCustomer(guild, customerId, knownMember) {
  if (isTelegramCustomer(customerId)) return { member: null, label: 'Khách Telegram' };
  if (!isDiscordCustomerId(customerId)) return { member: null, label: 'Khách vãng lai (web)' };

  const member = knownMember === undefined
    ? await guild.members?.fetch?.(customerId).catch(() => null)
    : knownMember;
  if (member?.id === customerId) return { member, label: `<@${customerId}>` };

  const profile = db.prepare('SELECT display_name, discord_username FROM web_users WHERE discord_id = ? LIMIT 1')
    .get(customerId);
  const name = String(profile?.display_name || profile?.discord_username || '')
    .replace(/[\r\n\t]/g, ' ')
    .replace(/[<>]/g, char => char === '<' ? '‹' : '›')
    .trim()
    .slice(0, 80);
  return { member: null, label: name ? escapeMarkdown(name) : 'Khách hàng Cenar' };
}
