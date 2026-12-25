import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ContainerBuilder, MessageFlags, SlashCommandBuilder, TextDisplayBuilder } from 'discord.js';
import { config } from '../config.js';
import { db } from '../database/db.js';
import { createTelegramLinks } from '../services/telegramLinkService.js';
import { getTelegramShopUsername } from '../telegram/index.js';
import { STORE_ONE_GUILD_ID } from '../utils/locale.js';

export const data = new SlashCommandBuilder()
  .setName('telegram')
  .setDescription('Xem đơn Discord và website của bạn trong bot Telegram của shop')
  .addBooleanOption(option => option.setName('huy_noi').setDescription('Ngắt tài khoản Telegram đang xem đơn của bạn'));

const card = (text, button) => {
  const container = new ContainerBuilder().setAccentColor(0x14B87A).addTextDisplayComponents(new TextDisplayBuilder().setContent(text));
  if (button) container.addActionRowComponents(new ActionRowBuilder().addComponents(button));
  return { components: [container], flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral, allowedMentions: { parse: [] } };
};

export async function execute(interaction) {
  if (interaction.guildId !== STORE_ONE_GUILD_ID || config.guildId !== STORE_ONE_GUILD_ID) return interaction.reply(card('Bot Telegram chỉ dùng cho server Cenar Store. Bạn gõ lệnh này ở đó nhé.'));
  const links = createTelegramLinks(db);
  if (interaction.options.getBoolean('huy_noi')) {
    return interaction.reply(card(links.removeDiscord(interaction.user.id) ? 'Đã ngắt. Tài khoản Telegram đó không còn xem được đơn của bạn.' : 'Chưa có tài khoản Telegram nào đang xem đơn của bạn.'));
  }
  const username = getTelegramShopUsername();
  if (!username) return interaction.reply(card('Bot Telegram của shop đang tạm nghỉ. Bạn thử lại sau ít phút nhé.'));
  const already = links.isLinked(interaction.user.id), token = links.issue(interaction.user.id, interaction.user.username);
  return interaction.reply(card(['## Xem đơn của bạn trong Telegram',
    'Bấm nút bên dưới rồi chọn **Bắt đầu** trong Telegram. Bot sẽ hiện mã đơn, tên gói, số tiền và trạng thái, không hiện tài khoản hay mật khẩu.',
    '**Đừng gửi nút này cho ai.** Ai mở được sẽ xem được đơn của bạn. Nút dùng một lần, trong 10 phút.',
    already && '-# Bạn đang nối với một tài khoản Telegram. Nối lại thì tài khoản cũ không xem được nữa; muốn ngắt hẳn, dùng `/telegram huy_noi:True`.'].filter(Boolean).join('\n\n'),
  new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Mở bot Telegram').setURL(`https://t.me/${username}?start=l_${token}`)));
}
