import { ActionRowBuilder, MessageFlags, ModalBuilder, TextInputBuilder, TextInputStyle } from 'discord.js';
import { db } from '../database/db.js';
import { CHOICE_LABELS, readLateCard, saveLateChoice } from '../services/lateOrders.js';
import { buildLateCard } from '../services/lateOrderCards.js';
import { emitStaffLog } from '../services/staffLogService.js';

const FORMS = {
  swap: ['Đổi sang gói khác', 'Bạn muốn đổi sang gói nào?', 'VD: Spotify 13 tháng, Netflix 1 tháng…', TextInputStyle.Short, 120],
  talk: ['Nói với shop', 'Bạn muốn shop làm gì với đơn này?', 'Đổi gói, hoàn tiền, hay câu hỏi khác. Không ghi mật khẩu hoặc số tài khoản.', TextInputStyle.Paragraph, 400],
};

/** Buttons and forms on the card of a late order: late:<choice>[-ok]:<order code> */
export async function handleLateOrderInteraction(interaction) {
  const [, action = '', code = ''] = String(interaction.customId).split(':');
  const choice = action.replace(/-ok$/, '');
  const say = content => interaction.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
  const card = { code, userId: interaction.user.id, messageId: interaction.message?.id };
  const { row, error } = readLateCard(db, card);
  if (error) return say(error);
  if (!row.offers.includes(choice)) return say('Lựa chọn này không áp dụng cho đơn của bạn.');

  const form = FORMS[choice];
  if (form && interaction.isButton()) {
    const [title, label, placeholder, style, max] = form;
    const input = new TextInputBuilder().setCustomId('detail').setLabel(label).setPlaceholder(placeholder).setStyle(style)
      .setMinLength(2).setMaxLength(max).setRequired(true);
    if (row.choice === choice && row.detail) input.setValue(row.detail.slice(0, max));
    return interaction.showModal(new ModalBuilder().setCustomId(`late:${choice}-ok:${code}`).setTitle(title)
      .addComponents(new ActionRowBuilder().addComponents(input)));
  }
  if (form ? !interaction.isModalSubmit() : !interaction.isButton()) return say('Thao tác này không còn hiệu lực.');
  const detail = form ? interaction.fields.getTextInputValue('detail').trim() : null;
  if (form && detail.length < 2) return say('Bạn ghi giúp shop vài chữ nhé.');

  const saved = saveLateChoice(db, { ...card, choice, detail });
  if (saved.error) return say(saved.error);
  await interaction.update(buildLateCard(saved.row));
  if (saved.changed) {
    await emitStaffLog(interaction.client, { guildId: interaction.guildId, targetId: interaction.user.id, action: 'LATE_ORDER_CHOICE',
      detail: `Khách chọn **${CHOICE_LABELS[choice]}** cho đơn trễ${detail ? `: ${detail.replace(/[`*_~|<>]/g, '')}` : ''}. Xem danh sách: /don-tre`,
      relatedOrderCode: code }).catch(() => null);
  }
}
