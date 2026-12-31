import { MessageFlags, PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import { db } from '../database/db.js';
import { getGuildConfig } from '../services/guildConfigService.js';
import { buildDueMoved, buildDueOverview, dueNote, hoursText } from '../services/orderDueCards.js';
import { deliverySpeed, DUE_GROUPS, dueOrders, MAX_DUE_HOURS, moveDue, readDueHours, saveDueHours } from '../services/orderDueDates.js';
import { isPrivateRefundTicket, openTickets } from '../services/refundTicketNoticeService.js';
import { emitStaffLog } from '../services/staffLogService.js';
import { assertStaffCapability } from '../utils/permissions.js';
import { parseVietnamTime } from '../utils/refundTime.js';

const ALL = 'suggested';
export const storeOnly = true;
export const data = new SlashCommandBuilder().setName('hen-giao').setDescription('Hẹn ngày giao cho đơn đã trả tiền.')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addSubcommand(s => s.setName('xem').setDescription('Xem mức hẹn, tốc độ giao thật và các đơn đang có hẹn'))
  .addSubcommand(s => s.setName('cai-dat').setDescription('Đặt số giờ hẹn cho một nhóm gói. Áp dụng cho đơn trả tiền từ lúc đặt')
    .addStringOption(o => o.setName('nhom').setDescription('Nhóm gói').setRequired(true)
      .addChoices({ name: 'Tất cả, theo mức gợi ý', value: ALL }, ...Object.entries(DUE_GROUPS).map(([value, name]) => ({ name, value }))))
    .addIntegerOption(o => o.setName('so_gio').setDescription('Số giờ sau khi trả tiền. 0 = không hẹn. Bỏ trống khi dùng mức gợi ý')
      .setMinValue(0).setMaxValue(MAX_DUE_HOURS)))
  .addSubcommand(s => s.setName('doi').setDescription('Đổi ngày hẹn của một đơn')
    .addStringOption(o => o.setName('ma_don').setDescription('Mã đơn, ví dụ CN_123456').setRequired(true).setMaxLength(48))
    .addStringOption(o => o.setName('ngay').setDescription('Ngày hẹn mới, ví dụ 05/01/2027 hoặc 05/01/2027 14:00').setRequired(true).setMaxLength(20))
    .addStringOption(o => o.setName('bao_khach').setDescription('Báo ngày mới vào ticket riêng của khách?').setRequired(true)
      .addChoices({ name: 'Báo khách, nhắc tên một lần', value: 'yes' }, { name: 'Không báo', value: 'no' }))
    .addStringOption(o => o.setName('ly_do').setDescription('Lý do, khách sẽ đọc').setMaxLength(200)));

async function tellBuyer(interaction, row, guildConfig) {
  for (const id of openTickets(db, { guildId: interaction.guildId, customerId: row.customerId, orderCode: row.code })) {
    const channel = await interaction.guild.channels.fetch(id).catch(() => null);
    if (!await isPrivateRefundTicket(channel, interaction.guild, row.customerId, guildConfig)) continue;
    return channel.send(buildDueMoved(row)).then(() => `Đã báo khách trong <#${id}>.`, () => `Chưa gửi được vào <#${id}>, bạn nhắn khách giúp nhé.`);
  }
  return 'Khách không có ticket riêng đang mở nên bot chưa báo được. Bạn nhắn khách giúp nhé.';
}

export async function execute(interaction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const guildConfig = getGuildConfig(interaction.guildId);
  const member = await interaction.guild?.members.fetch(interaction.user.id).catch(() => null);
  const reply = (...args) => interaction.editReply(dueNote(...args));
  if (!assertStaffCapability(member, guildConfig, 'MANAGE')) { await reply('Chỉ quản lý dùng được', 'Lệnh này đặt ngày hẹn với khách.'); return; }
  const now = Date.now(), action = interaction.options.getSubcommand();
  const overview = () => interaction.editReply(buildDueOverview({ hours: readDueHours(db), speed: deliverySpeed(db, now), rows: dueOrders(db), now }));
  if (action === 'xem') { await overview(); return; }

  if (action === 'cai-dat') {
    const group = interaction.options.getString('nhom', true), hours = interaction.options.getInteger('so_gio');
    if (group !== ALL && hours === null) { await reply('Thiếu số giờ', 'Nhập `so_gio`, ví dụ 48. Nhập 0 để ngừng hẹn nhóm này.'); return; }
    const changes = group === ALL
      ? Object.fromEntries(Object.entries(deliverySpeed(db, now)).filter(([, s]) => s.suggested).map(([key, s]) => [key, s.suggested])) : { [group]: hours };
    if (!Object.keys(changes).length) { await reply('Chưa đủ dữ liệu', 'Mỗi nhóm cần ít nhất 5 đơn trong 90 ngày để gợi ý. Bạn đặt từng nhóm nhé.'); return; }
    saveDueHours(db, changes, now);
    await emitStaffLog(interaction.client, { guildId: interaction.guildId, actorId: interaction.user.id, action: 'ORDER_DUE_SETTINGS',
      detail: Object.entries(changes).map(([key, value]) => `${DUE_GROUPS[key]}: ${value ? hoursText(value) : 'không hẹn'}`).join(' · ') }).catch(() => null);
    await overview(); return;
  }

  const code = interaction.options.getString('ma_don', true).trim().toUpperCase(), typed = interaction.options.getString('ngay', true).trim();
  // A day without a time means that evening.
  const iso = parseVietnamTime(/\d[:h]\d{2}$/.test(typed) ? typed : `${typed} 21:00`), dueAt = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(dueAt)) { await reply('Không đọc được ngày', 'Nhập dạng 05/01/2027 hoặc 05/01/2027 14:00.'); return; }
  if (dueAt <= now || dueAt > now + 90 * 86400000) { await reply('Ngày hẹn chưa đúng', 'Ngày hẹn phải ở sau hiện tại và trong 90 ngày tới.'); return; }
  const row = moveDue(db, { code, dueAt, actorId: interaction.user.id, reason: interaction.options.getString('ly_do')?.trim() || null, now });
  if (!row) { await reply('Không đổi được', `Đơn \`${code.replace(/[^A-Z0-9_]/g, '')}\` không còn chờ giao, hoặc không thuộc shop này.`); return; }
  const told = interaction.options.getString('bao_khach', true) === 'yes' ? await tellBuyer(interaction, row, guildConfig) : 'Chưa báo khách.';
  await emitStaffLog(interaction.client, { guildId: interaction.guildId, actorId: interaction.user.id, targetId: row.customerId, action: 'ORDER_DUE_MOVED',
    detail: `Hẹn giao trước <t:${Math.floor(dueAt / 1000)}:f>. ${told}`, relatedOrderCode: code }).catch(() => null);
  await reply('Đã đổi ngày hẹn', `\`${row.code}\` · giao trước <t:${Math.floor(dueAt / 1000)}:f>\n${told}`, 0x79d4bd);
}
