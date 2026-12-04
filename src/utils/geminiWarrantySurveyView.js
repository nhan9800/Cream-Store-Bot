import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ContainerBuilder, LabelBuilder,
  MessageFlags, ModalBuilder, SeparatorBuilder, StringSelectMenuBuilder, TextDisplayBuilder,
} from 'discord.js';

export const GEMINI_WARRANTY_SURVEY_PREFIX = 'gemini-warranty-survey';
export const GEMINI_SURVEY_QUESTIONS = {
  antigravity: 'Bạn có sử dụng Antigravity không?',
  warranty: 'Bạn đồng ý bảo hành thêm 3–4 tháng?',
};
const YES_NO = [{ label: 'Có', value: 'yes' }, { label: 'Không', value: 'no' }];
const CONSENT = [{ label: 'Đồng ý', value: 'yes' }, { label: 'Từ chối', value: 'no' }];

const text = content => new TextDisplayBuilder().setContent(content);

export function buildGeminiWarrantySurvey({ orderCode, customerId, emoji = {}, response, ping = false }) {
  const prefix = slot => emoji[slot] ? `${emoji[slot]} ` : '';
  const heading = `${prefix('warranty')}Khảo sát bảo hành Gemini`;
  const button = new ButtonBuilder().setStyle(ButtonStyle.Primary)
    .setCustomId(`${GEMINI_WARRANTY_SURVEY_PREFIX}:open:${orderCode}`)
    .setLabel(response ? 'Đã gửi câu trả lời' : 'Trả lời khảo sát').setDisabled(Boolean(response));
  if (emoji.button) button.setEmoji(emoji.button);

  const card = new ContainerBuilder().setAccentColor(0x5b78d4)
    .addTextDisplayComponents(text(`${ping ? `<@${customerId}>\n` : ''}## ${heading}\n-# Đơn hàng ${orderCode}`))
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true))
    .addTextDisplayComponents(text([
      'Gói Gemini gần đây bị thu hồi nhiều lần. Shop xin ý kiến bạn về phương án hỗ trợ tiếp.',
      'Shop đề xuất bảo hành lại thêm **3–4 tháng** cho đơn này. Bạn có thể chọn đồng ý hoặc từ chối.',
      '',
      `**1.** ${GEMINI_SURVEY_QUESTIONS.antigravity}`,
      `**2.** ${GEMINI_SURVEY_QUESTIONS.warranty}`,
      '',
      `${prefix('refund')}**Phương án hoàn tiền để bạn cân nhắc**`,
      '**50% giá mua gốc − giá trị phần đã sử dụng.** Shop sẽ gửi bảng tính và số tiền cụ thể để bạn xác nhận riêng trong ticket.',
      '-# Câu trả lời chỉ dùng để ghi nhận lựa chọn. Đơn hàng và các thỏa thuận hiện có giữ nguyên trong lúc shop trao đổi với bạn.',
    ].join('\n')));
  if (response) {
    card.addSeparatorComponents(new SeparatorBuilder().setDivider(true))
      .addTextDisplayComponents(text(`**Đã nhận câu trả lời**\nAntigravity · **${response.uses_antigravity ? 'Có dùng' : 'Không dùng'}**\nBảo hành thêm 3–4 tháng · **${response.accepts_warranty ? 'Đồng ý' : 'Từ chối'}**\n-# Bạn có thể nhắn trong ticket nếu cần bổ sung.`));
  }
  return { flags: MessageFlags.IsComponentsV2, components: [card, new ActionRowBuilder().addComponents(button)],
    allowedMentions: { parse: [], roles: [], users: ping ? [customerId] : [], repliedUser: false } };
}

export function buildGeminiWarrantySurveyModal(orderCode) {
  const select = (id, options) => new StringSelectMenuBuilder().setCustomId(id).setRequired(true).addOptions(options);
  return new ModalBuilder().setTitle('Khảo sát bảo hành Gemini')
    .setCustomId(`${GEMINI_WARRANTY_SURVEY_PREFIX}:submit:${orderCode}`)
    .addLabelComponents(
      new LabelBuilder().setLabel(GEMINI_SURVEY_QUESTIONS.antigravity)
        .setStringSelectMenuComponent(select('antigravity', YES_NO)),
      new LabelBuilder().setLabel(GEMINI_SURVEY_QUESTIONS.warranty)
        .setStringSelectMenuComponent(select('warranty', CONSENT)),
    );
}
