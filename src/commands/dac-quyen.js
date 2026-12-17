import { SlashCommandBuilder } from 'discord.js';
import { buildMembershipBenefitsPayload } from '../services/membershipPresentationService.js';
import { STORE_ONE_GUILD_ID } from '../utils/locale.js';
import { openMemberPanel } from './cenar.js';
export const data = new SlashCommandBuilder().setName('dac-quyen').setDescription('Xem hạng thành viên và đặc quyền Cenar Circle');
export async function execute(interaction) {
  if (interaction.guildId === STORE_ONE_GUILD_ID) return openMemberPanel(interaction, 'vip');
  await interaction.deferReply();
  await interaction.editReply(buildMembershipBenefitsPayload(interaction.client,interaction.guildId));
}
