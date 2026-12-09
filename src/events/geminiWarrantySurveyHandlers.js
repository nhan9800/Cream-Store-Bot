import { MessageFlags } from 'discord.js';
import { db } from '../database/db.js';
import { createEmojiResolver } from '../utils/emojiHelper.js';
import {
  buildGeminiWarrantySurvey, buildGeminiWarrantySurveyModal, GEMINI_SURVEY_RESOLUTIONS,
  GEMINI_WARRANTY_SURVEY_PREFIX, resolveGeminiSurveyEmoji,
} from '../utils/geminiWarrantySurveyView.js';

function getSurveyTicket({ guildId, channelId, user }, orderCode) {
  return db.prepare(`SELECT t.id FROM tickets t JOIN orders o
      ON o.order_code=t.related_order_code AND o.guild_id=t.guild_id AND o.customer_id=t.customer_id
    WHERE t.guild_id=? AND t.channel_id=? AND t.customer_id=? AND t.ticket_type='WARRANTY' AND t.status='OPEN'
      AND o.order_code=? AND o.status IN ('WARRANTY','WARRANTY_OPEN') AND o.payment_status='PAID'
      AND lower(o.product_name) LIKE '%gemini%'`).get(guildId, channelId, user.id, orderCode);
}

function getResponse(ticketId, orderCode) {
  return db.prepare(`SELECT uses_antigravity, accepts_warranty, resolution_choice FROM gemini_warranty_survey_responses
    WHERE ticket_id=? AND order_code=?`).get(ticketId, orderCode);
}

export async function handleGeminiWarrantySurvey(interaction) {
  const [, action, orderCode, extra] = interaction.customId.split(':');
  const origin = interaction.message;
  const legacy = action === 'open' || action === 'submit';
  const openAction = legacy ? 'open' : 'choose';
  const submitAction = legacy ? 'submit' : 'respond';
  const reply = content => interaction.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
  if (!interaction.guildId || extra !== undefined || !/^(?:CN|CR)_\d{6}$/.test(orderCode)
    || !origin?.author?.id || origin.author.id !== interaction.client?.user?.id
    || !origin?.components?.some(row => row.components?.some(button => button.customId === `${GEMINI_WARRANTY_SURVEY_PREFIX}:${openAction}:${orderCode}`))) {
    return reply('Phiếu khảo sát này không còn hợp lệ.');
  }

  const ticket = getSurveyTicket(interaction, orderCode);
  if (!ticket) return reply('Phiếu này dành cho chủ đơn Gemini đang bảo hành trong ticket này.');

  let response = getResponse(ticket.id, orderCode);
  const emoji = resolveGeminiSurveyEmoji(createEmojiResolver(interaction.guildId));
  if (action === openAction && interaction.isButton() && !response) {
    return interaction.showModal(buildGeminiWarrantySurveyModal(orderCode, emoji, { legacy }));
  }
  if (action === submitAction && interaction.isModalSubmit() && !response) {
    const [antigravity] = interaction.fields.getStringSelectValues('antigravity');
    const [choice] = interaction.fields.getStringSelectValues(legacy ? 'warranty' : 'resolution');
    const validChoice = legacy ? ['yes', 'no'].includes(choice) : Object.hasOwn(GEMINI_SURVEY_RESOLUTIONS, choice);
    if (!['yes', 'no'].includes(antigravity) || !validChoice) {
      return reply('Bạn cần chọn câu trả lời cho cả hai câu hỏi.');
    }
    db.prepare(`INSERT INTO gemini_warranty_survey_responses
      (ticket_id, order_code, uses_antigravity, accepts_warranty, responded_at, resolution_choice) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(ticket_id, order_code) DO NOTHING`).run(
      ticket.id, orderCode, +(antigravity === 'yes'), +(choice === (legacy ? 'yes' : 'warranty')), Date.now(), legacy ? null : choice,
    );
    response = getResponse(ticket.id, orderCode);
  }
  if (!response) return reply('Thao tác khảo sát không hợp lệ.');

  await interaction.update(buildGeminiWarrantySurvey({ orderCode, response, emoji }));
  return interaction.followUp({ content: 'Shop đã ghi nhận câu trả lời trong ticket của bạn.', flags: MessageFlags.Ephemeral,
    allowedMentions: { parse: [] } });
}
