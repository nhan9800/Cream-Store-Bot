import { isStaffMember } from '../utils/permissions.js';
import { getGuildConfig } from '../services/guildConfigService.js';
import { SlashCommandBuilder, MessageFlags } from 'discord.js';
import { getCustomerRecentOrders, syncCustomerStats } from '../services/customerService.js';
import { getPoints } from '../services/loyaltyService.js';
import { buildCustomerProfileV2 } from '../utils/embeds.js';

export const data = new SlashCommandBuilder()
  .setName('khachhang')
  .setDescription('Xem hồ sơ khách hàng và lịch sử mua hàng.')
  .addUserOption((option) =>
    option.setName('user').setDescription('Khách hàng cần xem, bỏ trống để xem chính bạn').setRequired(false),
  );

export async function execute(interaction) {
  const started = Date.now();
  const receivedAfterMs = Math.max(0, started - interaction.createdTimestamp);
  let stage = 'defer';
  try {
    // Acknowledge before any SQLite queries, emoji resolution or card rendering.
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const ackMs = Date.now() - started;
    if (receivedAfterMs + ackMs >= 2000) {
      console.warn('[khachhang] slow acknowledgement', { receivedAfterMs, ackMs });
    }

    stage = 'profile';
    const { guildId, member } = interaction;
    const user = interaction.options.getUser('user') ?? interaction.user;
    if (!guildId || (user.id !== interaction.user.id &&
        !isStaffMember(member, getGuildConfig(guildId)))) {
      await interaction.editReply({ content: !guildId
        ? 'Hãy dùng lệnh này trong máy chủ của shop.'
        : 'Chỉ nhân viên mới có thể xem hồ sơ khách khác. Bỏ trống mục user để xem hồ sơ của bạn.' });
      return;
    }

    const profile = syncCustomerStats(guildId, user.id);
    const orders = getCustomerRecentOrders(guildId, user.id, 5);
    const points = getPoints(guildId, user.id);
    const { container, flags } = buildCustomerProfileV2(user, profile, orders, points, guildId);
    stage = 'edit';
    await interaction.editReply({
      components: [container],
      flags,
      allowedMentions: { parse: [] },
    });
  } catch (error) {
    // Never log the callback URL, payload or customer data, or retry a dead interaction.
    console.error('[khachhang] failed', {
      stage, receivedAfterMs, elapsedMs: Date.now() - started,
      code: error?.code ?? error?.name,
    });
    if (stage === 'defer' || [10062, 10015, 40060, 50027].includes(error?.code)) return;
    await interaction.editReply({
      content: 'Chưa tải được hồ sơ. Bạn thử lại /khachhang sau ít giây nhé.',
      allowedMentions: { parse: [] },
    }).catch(err => console.warn('[khachhang] fallback failed', err?.code ?? err?.name));
  }
}
