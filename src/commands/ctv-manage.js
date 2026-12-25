import { ContainerBuilder, MessageFlags, SlashCommandBuilder, PermissionFlagsBits, TextDisplayBuilder } from 'discord.js';
import { createEmojiResolver } from '../utils/emojiHelper.js';
import { getCtvSettings, listCtvIds, memberHasCtvRole, setCustomerCtvStatus } from '../services/ctvService.js';
import { insertStaffLogRaw } from '../services/v11DbHelpers.js';

export const data = new SlashCommandBuilder()
  .setName('ctv-manage')
  .setDescription('[Admin] Thêm hoặc xóa trạng thái Cộng Tác Viên (CTV) của khách hàng.')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addStringOption(o => 
    o.setName('action')
     .setDescription('Hành động')
     .setRequired(true)
     .addChoices(
       { name: 'Cấp quyền CTV (Grant)', value: 'grant' },
       { name: 'Gỡ quyền CTV (Revoke)', value: 'revoke' },
       { name: 'Gỡ TOÀN BỘ CTV (mọi người)', value: 'revoke_all' }
     )
  )
  .addUserOption(o => o.setName('user').setDescription('Khách hàng cần quản lý (không cần khi gỡ toàn bộ)'));

const say = (interaction, content) => interaction.editReply({ content, allowedMentions: { parse: [] } });

/** Takes the role from every holder and clears the bot's own record, so nobody keeps the CTV price. */
async function revokeAll(interaction, E) {
  const { guild, guildId } = interaction, roleId = getCtvSettings(guildId).ctv_role_id;
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  let holders = [];
  if (roleId) {
    const members = await guild.members.fetch().catch(() => null);
    if (!members) return say(interaction, `${E('status_cross')} Chưa đọc được danh sách thành viên nên bot chưa gỡ ai. Chờ khoảng 1 phút rồi chạy lại lệnh này.`);
    holders = [...members.values()].filter(member => memberHasCtvRole(member, roleId));
  }
  const failed = [];
  for (const member of holders) {
    await member.roles.remove(roleId, `Gỡ toàn bộ CTV bởi ${interaction.user.id}`).catch(() => failed.push(member.id));
  }
  // Someone who still holds the role would count as a collaborator again at once.
  const removed = [...new Set([...listCtvIds(guildId), ...holders.map(member => member.id)])].filter(id => !failed.includes(id));
  for (const id of removed) setCustomerCtvStatus(guildId, id, false);
  insertStaffLogRaw({ guildId, actorId: interaction.user.id, action: 'CTV_REVOKE_ALL', detail: JSON.stringify({ removed, failed }) });

  const names = ids => `${ids.slice(0, 30).map(id => `<@${id}>`).join(' ')}${ids.length > 30 ? ` và ${ids.length - 30} người nữa` : ''}`;
  return say(interaction, [
    removed.length ? `${E('cenar_verified')} Đã gỡ CTV của **${removed.length} người**, trong đó ${holders.length - failed.length} người đang mang role.` : `${E('cenar_verified')} Không có ai để gỡ.`,
    removed.length ? names(removed) : null,
    failed.length ? `${E('status_cross')} Chưa gỡ được role của ${failed.length} người, hãy gỡ bằng tay: ${names(failed)}` : null,
  ].filter(Boolean).join('\n'));
}

export async function execute(interaction) {
  const E = createEmojiResolver(interaction.guildId);
  const action = interaction.options.getString('action');
  if (action === 'revoke_all') return revokeAll(interaction, E);
  const targetUser = interaction.options.getUser('user');
  if (!targetUser) {
    return interaction.reply({ content: `${E('status_cross')} Hãy chọn khách ở ô \`user\`.`, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
  }

  const isGrant = action === 'grant';
  
  // Update status in DB
  setCustomerCtvStatus(interaction.guildId, targetUser.id, isGrant);

  // Attempt to assign role if configured
  const settings = getCtvSettings(interaction.guildId);
  let roleStatusText = '';

  if (settings.ctv_role_id) {
    const member = await interaction.guild.members.fetch(targetUser.id).catch(() => null);
    if (member) {
      if (isGrant) {
        await member.roles.add(settings.ctv_role_id)
          .then(() => { roleStatusText = ` và cấp role <@&${settings.ctv_role_id}>`; })
          .catch(e => { roleStatusText = ` (Lỗi cấp role: ${e.message})`; });
      } else {
        await member.roles.remove(settings.ctv_role_id)
          .then(() => { roleStatusText = ` và thu hồi role <@&${settings.ctv_role_id}>`; })
          .catch(e => { roleStatusText = ` (Lỗi thu hồi role: ${e.message})`; });
      }
    }
  }

  const container = new ContainerBuilder().setAccentColor(isGrant ? 0x57F287 : 0xED4245)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent([
      `## ${isGrant ? E('cenar_verified') : E('status_cross')} ${isGrant ? 'Đã cấp quyền CTV' : 'Đã thu hồi quyền CTV'}`,
      `${E('cenar_ctv')} Khách hàng: <@${targetUser.id}>${roleStatusText}.`,
    ].join('\n')));
  await interaction.reply({
    components: [container],
    flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
    allowedMentions: { parse: [] },
  });
}
