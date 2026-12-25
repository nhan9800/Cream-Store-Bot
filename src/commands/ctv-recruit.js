import { MessageFlags, PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import {
  getCtvSettings,
  openCtvRecruitment,
  startCtvRecruitmentCampaign,
} from '../services/ctvService.js';
import { publishCtvRecruitmentPanel, removeCtvRecruitmentFullNotice } from '../services/ctvRecruitmentPanelService.js';
import { createEmojiResolver } from '../utils/emojiHelper.js';

export const data = new SlashCommandBuilder()
  .setName('ctv-recruit')
  .setDescription('[Admin] Mở tuyển CTV: không giới hạn, hoặc giới hạn số chỗ.')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addIntegerOption((option) => option
    .setName('so_luong')
    .setDescription('Giới hạn số chỗ của đợt này (bỏ trống = không giới hạn)')
    .setMinValue(1)
    .setMaxValue(50)
    .setRequired(false));

export async function execute(interaction) {
  const E = createEmojiResolver(interaction.guildId);
  const settings = getCtvSettings(interaction.guildId);
  if (!settings.recruit_channel_id) {
    return interaction.reply({
      content: `${E('status_cross')} Hãy cấu hình kênh tuyển dụng bằng lệnh \`/setup-ctv\` trước.`,
      flags: MessageFlags.Ephemeral,
      allowedMentions: { parse: [] },
    });
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const requestedCapacity = interaction.options.getInteger('so_luong');
  const snapshot = requestedCapacity
    ? startCtvRecruitmentCampaign(interaction.guildId, requestedCapacity)
    : openCtvRecruitment(interaction.guildId);
  const message = await publishCtvRecruitmentPanel(interaction.guild, getCtvSettings(interaction.guildId));
  if (!message) {
    return interaction.editReply({
      content: `${E('status_cross')} Không tìm thấy kênh tuyển CTV hoặc bot chưa có quyền gửi tin nhắn.`,
      allowedMentions: { parse: [] },
    });
  }

  await removeCtvRecruitmentFullNotice(interaction.guild, settings);

  return interaction.editReply({
    content: [
      `${E('cenar_verified')} ${requestedCapacity ? `Đã mở đợt tuyển mới với **${snapshot.capacity} slot**.` : 'Đã mở tuyển CTV **không giới hạn số lượng**.'}`,
      `${E('cenar_announce')} [Mở panel tuyển dụng](${message.url})`,
    ].join('\n'),
    allowedMentions: { parse: [] },
  });
}
