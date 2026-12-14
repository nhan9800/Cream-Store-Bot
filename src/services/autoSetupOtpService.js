import { MessageFlags } from 'discord.js';
import { db } from '../database/db.js';
import { buildOtpPanel } from '../commands/setup-otp.js';
import { STORE_SERVICE_FORUM } from '../config/storeServiceForum202611.js';

function containsOtpButton(message) {
  return JSON.stringify(message.components?.map(component => component.toJSON()) ?? []).includes('"otp:open_menu"');
}

export async function autoRefreshOtpPanel(client) {
  const guildRows = db.prepare('SELECT guild_id FROM guild_settings').all();
  for (const row of guildRows) {
    const guild = client.guilds.cache.get(row.guild_id)
      || await client.guilds.fetch(row.guild_id).catch(() => null);
    if (!guild) continue;
    const channel = guild.id === STORE_SERVICE_FORUM.guildId
      ? await guild.channels.fetch(STORE_SERVICE_FORUM.posts.sim).catch(() => null)
      : guild.channels.cache.find((item) => item.isTextBased?.() && (
      item.name.includes('thue-sim-online')
      || item.name.includes('thue-so')
      || item.name.includes('thuê-sim-online')
      || item.name.includes('thuê-số')
      || item.name.includes('otp')
    ));
    if (!channel?.messages?.fetch) continue;
    const isStorePost = guild.id === STORE_SERVICE_FORUM.guildId && channel.id === STORE_SERVICE_FORUM.posts.sim;
    if (channel.locked || (channel.archived && !isStorePost)) continue;
    try {
      // Startup maintenance edits an existing panel only. /setup-otp owns creation.
      const ours = message => message?.author?.id === client.user.id && containsOtpButton(message);
      const messages = await channel.messages.fetch({ limit: 30 });
      let existing = messages.find(ours);
      if (!existing && isStorePost && channel.fetchStarterMessage) {
        const starter = await channel.fetchStarterMessage();
        if (ours(starter)) existing = starter;
      }
      if (!existing) continue;
      const payload = buildOtpPanel(guild.id);
      if (!existing.flags?.has(MessageFlags.IsComponentsV2)) {
        payload.content = null;
        payload.embeds = [];
      }
      if (channel.archived) await channel.setArchived(false, 'Cập nhật bảng thuê SIM Cenar');
      await existing.edit(payload);
      console.log('[AUTO-OTP] Existing panel updated');
    } catch (error) {
      console.warn('[AUTO-OTP] Panel unchanged:', error.code ?? error.name);
    }
  }
}
