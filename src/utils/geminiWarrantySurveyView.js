import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ContainerBuilder, LabelBuilder,
  MessageFlags, ModalBuilder, SeparatorBuilder, StringSelectMenuBuilder, TextDisplayBuilder,
} from 'discord.js';

export const GEMINI_WARRANTY_SURVEY_PREFIX = 'gemini-warranty-survey';
export const GEMINI_SURVEY_QUESTIONS = {
  antigravity: 'Bạn có sử dụng Antigravity không?',
  resolution: 'Bạn muốn shop hỗ trợ theo hướng nào?',
};
const YES_NO = [{ label: 'Có', value: 'yes' }, { label: 'Không', value: 'no' }];
export const GEMINI_SURVEY_RESOLUTIONS = {
  warranty: 'Tiếp tục dùng và nhận đề xuất bảo hành',
  refund: 'Xem đề xuất hoàn tiền',
  review: 'Nhờ shop kiểm tra trước',
};

export const GEMINI_SURVEY_EMOJI_SLOTS = {
  heading: 'icon_brain', order: 'order_id', warranty: 'warranty_shield',
  refund: 'payment_money', tour: 'icon_search', antigravity: 'icon_fire',
  note: 'status_info', received: 'status_check', button: 'icon_edit',
  yes: 'icon_star', no: 'status_cross',
};

export function resolveGeminiSurveyEmoji(resolver) {
  return Object.fromEntries(Object.entries(GEMINI_SURVEY_EMOJI_SLOTS).map(([key, slot]) => [
    key, ['button', 'yes', 'no'].includes(key) ? resolver.component(slot) : resolver(slot),
  ]));
}

export function buildGeminiSupportNotice(emoji = {}) {
  const marker = 'CENAR-GEMINI-SUPPORT-20261209';
  const prefix = key => emoji[key] ? `${emoji[key]} ` : '';
  return {
    flags: MessageFlags.IsComponentsV2,
    allowedMentions: { parse: [], roles: [], users: [], repliedUser: false },
    components: [new ContainerBuilder().setAccentColor(0x5b78d4)
      .addTextDisplayComponents(text(`## ${prefix('heading')}Cenar hỗ trợ Gemini Pro\nShop thấy bạn có trao đổi về Gemini trong ticket này. Cảm ơn bạn đã chờ shop kiểm tra.\n\n${prefix('order')}**Bạn gửi giúp mã đơn hoặc thời điểm mua và tình trạng gói hiện tại.** Nếu bạn có dùng Antigravity thì cho shop biết luôn nhé.\n\n${prefix('note')}Sau khi đối soát, shop sẽ báo quyền lợi theo đơn và các phương án phù hợp ngay tại đây.\n-# ${marker}`))],
  };
}

const text = content => new TextDisplayBuilder().setContent(content);

export function buildGeminiWarrantySurvey({ orderCode, customerId, emoji = {}, response, ping = false }) {
  const prefix = slot => emoji[slot] ? `${emoji[slot]} ` : '';
  const heading = `${prefix('heading')}Hỗ trợ đơn Gemini Pro`;
  const button = new ButtonBuilder().setStyle(ButtonStyle.Primary)
    .setCustomId(`${GEMINI_WARRANTY_SURVEY_PREFIX}:choose:${orderCode}`)
    .setLabel(response ? 'Đã gửi lựa chọn' : 'Chọn phương án hỗ trợ').setDisabled(Boolean(response));
  if (emoji.button) button.setEmoji(emoji.button);

  const card = new ContainerBuilder().setAccentColor(0x5b78d4)
    .addTextDisplayComponents(text(`${ping ? `<@${customerId}>\n` : ''}## ${heading}\n-# ${prefix('order')}Đơn hàng ${orderCode}`))
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true))
    .addTextDisplayComponents(text([
      'Shop biết việc gói bị gián đoạn và phải chờ đã ảnh hưởng đến công việc của bạn. Nguồn Gemini hiện chưa ổn định, nên Cenar đang đối soát từng đơn để tìm hướng hỗ trợ phù hợp.',
      '',
      `${prefix('warranty')}**Tiếp tục sử dụng Gemini**`,
      'Shop kiểm tra khả năng khôi phục và đề xuất **bảo hành bổ sung 3–4 tháng** tùy đơn. Bạn xem quyền lợi, ngày bắt đầu và ngày kết thúc trước khi xác nhận.',
      '',
      `${prefix('refund')}**Xem đề xuất hoàn tiền**`,
      'Shop tính từ **50% số tiền thực trả**, trừ giá trị thời gian đã dùng và chi phí thực tế có căn cứ. Thời gian gián đoạn đã xác minh được loại khỏi phần đã dùng. Shop gửi bảng tính từng khoản và số tiền dự kiến trong ticket để bạn xác nhận.',
      '',
      `${prefix('tour')}**Nhờ shop kiểm tra trước**`,
      'Nếu còn phân vân, bạn có thể yêu cầu shop đối soát trước. Khoản hoàn hoặc phương án đã chốt vẫn được xử lý theo thỏa thuận.',
      '',
      `${prefix('antigravity')}Bạn sẽ được hỏi thêm có dùng **Antigravity** để shop kiểm tra quyền truy cập phù hợp.`,
      `-# ${prefix('note')}Lựa chọn giúp shop biết bạn muốn trao đổi theo hướng nào. Mọi thay đổi cần bạn xác nhận riêng trong ticket.`,
    ].join('\n')));
  if (response) {
    card.addSeparatorComponents(new SeparatorBuilder().setDivider(true))
      .addTextDisplayComponents(text(`${prefix('received')}**Đã nhận câu trả lời**\nAntigravity · **${response.uses_antigravity ? 'Có dùng' : 'Không dùng'}**\nLựa chọn · **${GEMINI_SURVEY_RESOLUTIONS[response.resolution_choice] ?? (response.accepts_warranty ? 'Đồng ý bảo hành thêm' : 'Từ chối bảo hành thêm')}**\n-# Bạn có thể nhắn trong ticket nếu cần bổ sung.`));
  }
  return { flags: MessageFlags.IsComponentsV2, components: [card, new ActionRowBuilder().addComponents(button)],
    allowedMentions: { parse: [], roles: [], users: ping ? [customerId] : [], repliedUser: false } };
}

export function buildGeminiWarrantySurveyModal(orderCode, emoji = {}, { legacy = false } = {}) {
  const select = (id, options) => new StringSelectMenuBuilder().setCustomId(id).setRequired(true).addOptions(options);
  const usage = YES_NO.map(option => {
    const icon = emoji[option.value];
    return icon ? { ...option, emoji: icon } : option;
  });
  const choices = Object.entries(GEMINI_SURVEY_RESOLUTIONS).map(([value, label]) => {
    const name = { warranty: 'warranty', refund: 'refund', review: 'tour' }[value];
    const icon = emoji[name];
    return icon ? { value, label, emoji: icon } : { value, label };
  });
  return new ModalBuilder().setTitle('Khảo sát bảo hành Gemini')
    .setCustomId(`${GEMINI_WARRANTY_SURVEY_PREFIX}:${legacy ? 'submit' : 'respond'}:${orderCode}`)
    .addLabelComponents(
      new LabelBuilder().setLabel(GEMINI_SURVEY_QUESTIONS.antigravity)
        .setStringSelectMenuComponent(select('antigravity', usage)),
      legacy
        ? new LabelBuilder().setLabel('Bạn đồng ý bảo hành thêm 3–4 tháng?')
          .setStringSelectMenuComponent(select('warranty', [{ label: 'Đồng ý', value: 'yes' }, { label: 'Từ chối', value: 'no' }]))
        : new LabelBuilder().setLabel(GEMINI_SURVEY_QUESTIONS.resolution)
          .setStringSelectMenuComponent(select('resolution', choices)),
    );
}
