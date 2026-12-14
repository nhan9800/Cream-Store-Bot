import { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } from 'discord.js';
import { isPrivateRefundTicket } from './refundTicketNoticeService.js';
import { getEmojiMap } from './emojiService.js';

const waiting = new Set();

// Only a generic invitation goes into the ticket. Nothing is persisted or
// marked delivered until the buyer receives an ephemeral reply.
export async function deliverInPrivateTicket({ interaction, order, getTicket, current, canShip, payload }) {
  const key = order.order_code;
  const valid = () => {
    const ticket = getTicket(order.ticket_channel_id);
    return ticket && ticket.id === order.ticket_id && ticket.status === 'OPEN' &&
      ticket.guild_id === interaction.guildId && ticket.customer_id === order.customer_id &&
      ticket.channel_id === interaction.channelId && current();
  };
  if (waiting.has(key) || interaction.channelId !== order.ticket_channel_id || !valid()) return null;
  waiting.add(key);
  let invitation;
  try {
    const channel = await interaction.guild.channels.fetch(order.ticket_channel_id, { force: true }).catch(() => null);
    const config = await canShip();
    if (!config || !await isPrivateRefundTicket(channel, interaction.guild, order.customer_id, config) || !valid()) return null;
    const customId = 'private-delivery-' + interaction.id;
    const button = new ButtonBuilder().setCustomId(customId).setStyle(ButtonStyle.Success).setLabel('Nhận hàng riêng');
    const icon = getEmojiMap(interaction.guildId)?.icon_lock;
    if (icon && /^<a?:\w+:\d+>$/.test(icon)) button.setEmoji(icon);
    invitation = await channel.send({
      content: `**Đơn ${key}** đã sẵn sàng. Chỉ người đặt đơn xem được thông tin khi bấm nhận trong 8 phút.`,
      components: [new ActionRowBuilder().addComponents(button)], allowedMentions: { parse: [] },
    });
    await interaction.editReply({ content: 'Đã mở nút nhận riêng trong ticket. Đơn chỉ được cập nhật khi khách bấm nhận.' });
    const click = await invitation.awaitMessageComponent({
      time: 480000,
      filter: i => i.customId === customId && i.user.id === order.customer_id &&
        i.guildId === order.guild_id && i.channelId === order.ticket_channel_id && i.message.id === invitation.id,
    }).catch(() => null);
    if (!click) return null;
    await click.deferReply({ flags: MessageFlags.Ephemeral });
    const freshConfig = await canShip();
    const currentChannel = await interaction.guild.channels.fetch(order.ticket_channel_id, { force: true }).catch(() => null);
    if (!freshConfig || !await isPrivateRefundTicket(currentChannel, interaction.guild, order.customer_id, freshConfig) || !valid()) {
      await click.editReply('Đơn hoặc quyền giao hàng vừa thay đổi. Vui lòng liên hệ shop.');
      return null;
    }
    return await click.editReply({ ...payload(), allowedMentions: { parse: [] } });
  } finally {
    waiting.delete(key);
    if (invitation) await invitation.edit({ content: `Đơn ${key} · Đã đóng lượt nhận riêng.`, components: [], allowedMentions: { parse: [] } }).catch(() => null);
  }
}
