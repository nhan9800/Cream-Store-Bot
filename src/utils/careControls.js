import { ActionRowBuilder, ButtonBuilder, ButtonStyle } from 'discord.js';
import { createEmojiResolver } from './emojiHelper.js';
import { parseDiscordEmoji, resolveVerifiedCustomEmoji } from '../services/emojiService.js';
import { storefrontEmoji } from './storefrontEmoji.js';
import { STORE_ONE_GUILD_ID } from './locale.js';

export function careControls(guildId) {
  const E = createEmojiResolver(guildId);
  function icon(key, slot) {
    return (guildId === STORE_ONE_GUILD_ID && resolveVerifiedCustomEmoji(guildId, storefrontEmoji(key)))
      || E(slot || 'icon_' + key) || E('icon_sparkle') || '';
  }
  function button(id, label, key, slot, active = false) {
    const b = new ButtonBuilder().setLabel(label);
    if (id.startsWith('https://')) b.setStyle(ButtonStyle.Link).setURL(id);
    else b.setStyle(active ? ButtonStyle.Primary : ButtonStyle.Secondary).setCustomId(id).setDisabled(active);
    const emoji = parseDiscordEmoji(icon(key, slot));
    if (emoji) b.setEmoji({ id: emoji.id, name: emoji.name, animated: emoji.animated });
    return b;
  }
  const row = (...buttons) => new ActionRowBuilder().addComponents(buttons.filter(Boolean));
  return { icon, button, row };
}
