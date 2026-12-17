import { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import { db } from '../database/db.js';
import { readDashboardQueues } from '../services/dashboardQueues.js';
import { getDashboardData } from '../services/dashboardService.js';
import { buildCommandInfoV2, buildDashboardV2 } from '../utils/embeds.js';
import { createEmojiResolver } from '../utils/emojiHelper.js';
import { T, fmt, subtext } from '../utils/embedHelpers.js';

export const data = new SlashCommandBuilder()
  .setName('dashboard')
  .setDescription('Xem dashboard thống kê nhanh của Cenar Store.')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild);

const tabs = {
  overview: ['Tổng quan', 'icon_chart'],
  paid: ['Đã thanh toán', 'payment_money'],
  warranty: ['Bảo hành', 'panel_warranty'],
  support: ['Hỗ trợ', 'ticket_staff'],
};
const noMentions = { parse: [] };
const relative = seconds => T.rel(new Date(seconds * 1000));
const identifier = code => /^[A-Za-z0-9_-]{1,40}$/.test(code || '') ? fmt.code(code) : null;

function summaryText(totals) {
  return Object.entries(totals).map(([key, stats]) => {
    const label = key === 'paid' ? 'Đã trả tiền, đang xử lý' : `Ticket ${tabs[key][0].toLowerCase()} mở`;
    return `**${label}**  ${fmt.code(stats.count)}` + (stats.aged ? `  ·  ${stats.aged} từ 24 giờ trở lên` : '');
  }).join('\n');
}

function queueLine(row, report) {
  const channel = /^\d{17,20}$/.test(row.channel) ? `<#${row.channel}>`
    : /^(web|live)-/.test(row.channel || '') ? 'Trên web' : 'Chưa có kênh mở';
  const code = identifier(row.code) || 'Chưa có mã';
  const aged = row.since != null && row.since <= report.cutoff ? '  ·  **24h+**' : '';
  const ago = row.since == null ? 'Chưa rõ thời gian' : relative(row.since);
  const lines = [`${code}  ·  ${channel}${aged}`];
  if (report.view === 'paid') {
    const state = row.autoBuy ? 'AutoBuy' : row.claimed ? 'Đã có người nhận' : 'Chưa ai nhận';
    lines.push(`${state}  ·  ${row.paymentTime ? 'Đã trả' : 'Mốc ước tính'} ${ago}`);
  } else {
    const linked = identifier(row.related);
    const activity = row.activity != null && row.activity > row.since ? `  ·  Hoạt động ${relative(row.activity)}` : '';
    lines.push(`${linked ? linked + '  ·  ' : ''}Mở ${ago}${activity}`);
  }
  return lines.join('\n');
}

function render(interaction, view = 'overview', page = 0) {
  const { guildId, user } = interaction;
  const E = createEmojiResolver(guildId);
  const report = readDashboardQueues(db, { guildId, view, page });
  const button = (target, index, label, icon, style = ButtonStyle.Secondary, disabled = false) => {
    const item = new ButtonBuilder().setStyle(style).setLabel(label).setDisabled(disabled)
      .setCustomId(`staff-queue:${guildId}:${user.id}:${target}:${index}`);
    const emoji = E.component(icon);
    return emoji ? item.setEmoji(emoji) : item;
  };
  let payload;
  if (view === 'overview') {
    const { summary, topProducts, recentLogs } = getDashboardData(guildId);
    payload = buildDashboardV2(summary, topProducts, recentLogs, guildId, summaryText(report.totals));
  } else {
    const [label, icon] = tabs[view];
    const { count, aged } = report.totals[view];
    const description = view === 'paid'
      ? 'Đơn đã thanh toán đang xử lý. Kiểm tra AutoBuy trước khi giao thủ công.'
      : 'Ticket còn mở. Tuổi ticket tính từ khi tạo, kể cả khi đã được trả lời.';
    payload = buildCommandInfoV2({
      title: `${E(icon)} ${label}  ·  ${count}`, guildId, timestamp: false,
      subtitle: description,
      sections: [
        { title: `Cũ nhất trước  ·  ${aged} từ 24 giờ trở lên`,
          content: report.rows.map(row => queueLine(row, report)).join('\n\n') || 'Không còn mục nào trong danh sách này.' },
        { content: subtext(`Trang ${report.page + 1}/${report.pages}  ·  Cập nhật ${T.rel(new Date(report.now))}`) },
      ],
    });
  }
  const nav = new ActionRowBuilder();
  for (const [key, [label, icon]] of Object.entries(tabs)) {
    nav.addComponents(button(key, key === view ? 'current' : 0, label, icon,
      key === view ? ButtonStyle.Primary : ButtonStyle.Secondary, key === view));
  }
  const actions = new ActionRowBuilder();
  if (report.pages > 1) {
    actions.addComponents(
      button(view, report.page === 0 ? 'first' : report.page - 1, 'Trước', 'icon_left', ButtonStyle.Secondary, report.page === 0),
      button(view, report.page + 1, 'Tiếp', 'icon_right', ButtonStyle.Secondary, report.page + 1 >= report.pages),
    );
  }
  actions.addComponents(button(view, report.page, 'Làm mới', 'icon_cycle'));
  payload.components.push(nav, actions);
  return { ...payload, allowedMentions: noMentions };
}

function authorized(interaction) {
  return interaction.guildId && interaction.memberPermissions?.has?.(PermissionFlagsBits.ManageGuild);
}

function deny(interaction) {
  return interaction.reply({ content: 'Bạn cần quyền Quản lý máy chủ và bảng riêng của mình. Mở lại /dashboard.',
    flags: MessageFlags.Ephemeral, allowedMentions: noMentions });
}

export async function execute(interaction) {
  if (!authorized(interaction)) return deny(interaction);
  const payload = render(interaction);
  return interaction.reply({ ...payload, flags: payload.flags | MessageFlags.Ephemeral });
}

export async function handleQueueButton(interaction) {
  const match = /^staff-queue:(\d+):(\d+):(overview|paid|warranty|support):(\d{1,8})$/.exec(interaction.customId);
  if (!match || !authorized(interaction) || match[1] !== interaction.guildId || match[2] !== interaction.user.id
    || !interaction.message?.flags?.has?.(MessageFlags.Ephemeral)
    || !interaction.client?.user?.id || interaction.message.author?.id !== interaction.client.user.id) return deny(interaction);
  return interaction.update(render(interaction, match[3], Number(match[4])));
}
