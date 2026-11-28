import { MessageFlags, SlashCommandBuilder } from 'discord.js';
import { setReminderDmConsent } from '../services/reminderDmConsentService.js';
import { getDiscordSafetyHealth } from '../services/discordSafetyService.js';

export const data = new SlashCommandBuilder().setName('nhac-han')
  .setDescription('Cho phép hoặc tắt DM nhắc hạn; tối đa một lần mỗi ngày, không quảng cáo.')
  .addBooleanOption(option => option.setName('bat').setDescription('Bật để đồng ý nhận DM nhắc hạn; tắt để ngừng nhận.').setRequired(true));

export async function execute(interaction) {
  if (!interaction.guildId) return interaction.reply({ content: 'Dùng lệnh trong máy chủ đang sử dụng dịch vụ.', flags: MessageFlags.Ephemeral });
  const enabled = interaction.options.getBoolean('bat', true);
  setReminderDmConsent({ guildId: interaction.guildId, customerId: interaction.user.id, enabled });
  const paused = enabled && getDiscordSafetyHealth(interaction.client).directMessagesPaused;
  return interaction.reply({ flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] }, content: enabled
    ? `Đã lưu đồng ý nhận DM nhắc hạn: tối đa một lần mỗi ngày, không có quảng cáo. Bạn có thể tắt bất cứ lúc nào bằng /nhac-han bat:false.${paused ? '\nDiscord đang hạn chế ứng dụng nên DM hiện vẫn tạm dừng.' : ''}`
    : 'Đã tắt DM nhắc hạn. Tùy chọn này không thay đổi đơn hàng, bảo hành hay tiến độ xử lý.' });
}
