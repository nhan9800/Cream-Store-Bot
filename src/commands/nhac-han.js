import { MessageFlags, SlashCommandBuilder } from 'discord.js';
import { hasReminderDmConsent, setReminderDmConsent } from '../services/reminderDmConsentService.js';
import { getDiscordSafetyHealth } from '../services/discordSafetyService.js';

export const data = new SlashCommandBuilder().setName('nhac-han')
  .setDescription('Xem hoặc đổi tùy chọn nhắc hạn qua DM. Tối đa một tin mỗi ngày, không quảng cáo.')
  .addBooleanOption(option => option.setName('bat').setDescription('Chọn True để đăng ký, False để hủy. Bỏ trống để xem trạng thái.'));

export async function execute(interaction) {
  if (!interaction.guildId) return interaction.reply({ content: 'Dùng lệnh trong máy chủ đang sử dụng dịch vụ.', flags: MessageFlags.Ephemeral });
  const choice = interaction.options.getBoolean('bat');
  const { guildId, user: { id: customerId } } = interaction;
  if (typeof choice === 'boolean') setReminderDmConsent({ guildId, customerId, enabled: choice });
  const enabled = hasReminderDmConsent(guildId, customerId);
  const paused = enabled && getDiscordSafetyHealth(interaction.client).directMessagesPaused;
  return interaction.reply({ flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] }, content: [
    enabled ? '**Đã đăng ký nhắc hạn qua DM**' : '**Nhắc hạn qua DM đang tắt**',
    paused ? 'Shop đang tạm dừng gửi DM. Tùy chọn của bạn đã được lưu.' : '',
    'Chỉ nhắc hạn dịch vụ tại máy chủ này, tối đa một tin mỗi ngày. Không gửi quảng cáo.',
    enabled ? 'Hủy bất kỳ lúc nào bằng `/nhac-han bat:false`.' : 'Đăng ký bằng `/nhac-han bat:true`.',
  ].filter(Boolean).join('\n') });
}
