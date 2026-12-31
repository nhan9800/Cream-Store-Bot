import { MessageFlags, PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import { db } from '../database/db.js';
import { getGuildConfig } from '../services/guildConfigService.js';
import { LATE_DAYS, lateOrders, offersFor, sendLateCard } from '../services/lateOrders.js';
import { buildLateCard, buildLateConfirm, buildLateOverview, lateNote } from '../services/lateOrderCards.js';
import { emitStaffLog } from '../services/staffLogService.js';
import { assertStaffCapability } from '../utils/permissions.js';

export const storeOnly = true;
export const data = new SlashCommandBuilder().setName('don-tre')
  .setDescription('Xem đơn trễ, khách đã chọn gì, và gửi thẻ chọn vào ticket của khách.')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addIntegerOption(o => o.setName('so_ngay').setDescription(`Tính là trễ từ mấy ngày sau khi trả tiền (mặc định ${LATE_DAYS})`)
    .setMinValue(1).setMaxValue(60));

export async function execute(interaction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const allowed = async () => {
    const member = await interaction.guild?.members.fetch({ user: interaction.user.id, force: true }).catch(() => null);
    return Boolean(member && assertStaffCapability(member, getGuildConfig(interaction.guildId), 'MANAGE'));
  };
  if (!await allowed()) { await interaction.editReply(lateNote('Chỉ quản lý dùng được', 'Lệnh này xem đơn và nhắn khách.')); return; }

  const days = interaction.options.getInteger('so_ngay') ?? LATE_DAYS, id = interaction.id, prefix = `late-staff-${id}-`;
  const overview = () => buildLateOverview(lateOrders(db, { days }), { id, days });
  const message = await interaction.editReply(overview());
  const collector = message.createMessageComponentCollector({ time: 600000,
    filter: i => i.user.id === interaction.user.id && i.customId.startsWith(prefix) });
  let picked = [], busy = false;
  collector.on('collect', async i => {
    if (busy) { await i.deferUpdate().catch(() => null); return; }
    busy = true;
    try {
      const action = i.customId.slice(prefix.length);
      if (action === 'pick' || action === 'view') picked = lateOrders(db, { days })
        .filter(row => row.group === 'ask' && (action === 'pick' ? i.values : picked.map(p => p.code)).includes(row.code));
      if (action === 'view' && picked[0]) {
        await i.reply({ ...buildLateCard({ ...picked[0], choice: null, offers: offersFor(picked[0].product) }, { preview: true }),
          flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral });
      } else if (action === 'pick' && picked.length) await i.update(buildLateConfirm(picked, { id }));
      else if (action === 'send' && picked.length) {
        await i.deferUpdate();
        const codes = picked.map(row => row.code);
        picked = [];
        if (!await allowed()) { collector.stop('done'); return; }
        await interaction.editReply(lateNote(`Đang gửi ${codes.length} thẻ`, 'Bạn đợi một chút.'));
        const lines = [];
        let sent = 0;
        for (const code of codes) {
          const result = await sendLateCard(db, { code, guild: interaction.guild, guildConfig: getGuildConfig(interaction.guildId),
            actorId: interaction.user.id, days });
          sent += Number(result.ok);
          lines.push(`- \`${code}\` · ${result.ok ? 'đã gửi' : 'chưa gửi'} · ${result.message}`);
        }
        collector.stop('done');
        await interaction.editReply(lateNote(`Đã gửi ${sent}/${codes.length} thẻ`, `${lines.join('\n')}\n-# Gõ lại /don-tre để xem khách chọn gì.`, 0x79d4bd));
        if (sent) await emitStaffLog(interaction.client, { guildId: interaction.guildId, actorId: interaction.user.id, action: 'LATE_ORDER_CARDS',
          detail: `Đã gửi ${sent}/${codes.length} thẻ chọn cho đơn trễ.` }).catch(() => null);
      } else { picked = []; await i.update(overview()); }
    } catch (error) {
      console.error('[LATE-ORDERS] Manager view failed:', error?.code || error?.name);
      collector.stop('failed');
    } finally { busy = false; }
  });
  collector.on('end', (_, reason) => (reason === 'done' ? null : interaction.editReply(lateNote('Bảng đã đóng',
    reason === 'failed' ? 'Có lỗi khi xử lý. Gõ lại `/don-tre` để xem đơn nào đã gửi thẻ.' : 'Gõ lại `/don-tre` để xem tiếp.')).catch(() => null)));
}
