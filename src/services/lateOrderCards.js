import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ContainerBuilder, escapeMarkdown, MessageFlags, SeparatorBuilder,
  SeparatorSpacingSize, StringSelectMenuBuilder, TextDisplayBuilder } from 'discord.js';
import { withButtonEmoji } from '../utils/emojiHelper.js';
import { formatCurrency as money } from '../utils/formatters.js';
import { STORE_ONE_GUILD_ID as STORE } from '../utils/locale.js';
import { refundDecorations } from './refundPresentation.js';

const T = content => new TextDisplayBuilder().setContent(content);
const line = () => new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small);
const day = (ms, style = 'D') => `<t:${Math.floor(ms / 1000)}:${style}>`;
const clip = (text, max) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);
/** Typed by a buyer or taken from an order: one line, no formatting, no mention. */
const plain = (text, max) => escapeMarkdown(clip(String(text ?? '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim(), max));
const goods = row => `${plain(row.product, 90) || 'Đơn hàng'}${row.quantity > 1 ? ` × ${row.quantity}` : ''}`;
const TET = Date.parse('2027-02-06T00:00:00+07:00');
const base = { flags: MessageFlags.IsComponentsV2 };

const BUTTONS = { wait: ['Chờ thêm', 'confirm'], swap: ['Đổi gói', 'change'], refund: ['Hoàn tiền', 'bank'], talk: ['Nói với shop', 'contact'] };
const NEXT = {
  wait: 'Shop giữ đơn và giao cho bạn khi làm xong.',
  swap: 'Shop xem gói bạn muốn rồi báo phần chênh lệch ngay trong ticket này.',
  refund: 'Shop gửi bảng tính vào ticket này để bạn xác nhận.',
  talk: 'Shop đã nhận lời nhắn và trả lời trong ticket này.',
};
const options = (row, now) => ({
  wait: '**Chờ thêm** · Shop giữ đơn và giao khi làm xong.',
  swap: `**Đổi gói** · **${money(row.paid)}** bạn đã trả được tính đủ vào gói mới. Shop báo phần chênh lệch để bạn đồng ý trước.`,
  refund: `**Hoàn tiền** · Hoàn đủ **${money(row.paid)}**. Shop gửi bảng tính để bạn xác nhận${now < TET ? ', rồi chuyển khoản sau Tết Âm lịch 2027 (mùng 1 là 06/02/2027)' : ' trước khi chuyển khoản'}.`,
  talk: '**Nói với shop** · Bạn muốn đổi gói, hoàn tiền hay hỏi thêm thì ghi vào đây. Người của shop trả lời ngay trong ticket này.',
});

/** The card in the buyer's ticket. `row.choice` shows the recorded answer above the same buttons. */
export function buildLateCard(row, { ping = false, now = Date.now(), preview = false } = {}) {
  const d = refundDecorations(STORE, ['clock', 'receipt', 'paid', 'info', 'confirm', 'change', 'bank', 'contact']);
  const chosen = row.choice, text = options(row, now);
  const card = new ContainerBuilder().setAccentColor(chosen ? 0x79d4bd : 0xe8b977)
    .addTextDisplayComponents(T(`## ${d.clock} Đơn của bạn đang giao chậm\n<@${row.customerId}> Shop xin lỗi vì để bạn chờ lâu. ${chosen ? 'Shop đã nhận lựa chọn của bạn.' : 'Bạn chọn cách xử lý đơn này bằng một nút bên dưới nhé.'}`))
    .addSeparatorComponents(line())
    .addTextDisplayComponents(T(`${d.receipt} **${row.code}** · ${goods(row)}\n${d.paid} Đã thanh toán **${money(row.paid)}** · ${day(row.since)}`))
    .addSeparatorComponents(line());
  if (chosen) {
    card.addTextDisplayComponents(T([`### ${d.info} Bạn đã chọn: ${BUTTONS[chosen][0]}`,
      row.detail && `> ${plain(row.detail, 300)}`, NEXT[chosen]].filter(Boolean).join('\n')))
      .addSeparatorComponents(line());
  }
  card.addTextDisplayComponents(T(row.offers.map(key => `- ${text[key]}`).join('\n')))
    .addActionRowComponents(new ActionRowBuilder().addComponents(row.offers.map(key => withButtonEmoji(
      new ButtonBuilder().setCustomId(`late:${key}:${row.code}`).setLabel(BUTTONS[key][0])
        .setStyle(chosen === key ? ButtonStyle.Success : ButtonStyle.Secondary)
        .setDisabled(preview || (chosen === key && ['wait', 'refund'].includes(key))), d[BUTTONS[key][1]]))))
    .addTextDisplayComponents(T('-# Chỉ bạn bấm được. Bạn đổi lựa chọn được cho đến khi shop bắt đầu xử lý.'));
  return { ...base, components: [card], allowedMentions: { users: ping ? [row.customerId] : [], parse: [] } };
}

const GROUPS = [
  ['refund', 'Khách muốn hoàn tiền', 'Mở hồ sơ: `/hoantien mo-ho-so`, lý do **Lỗi từ shop** (phí 0%).'],
  ['swap', 'Khách muốn đổi gói', 'Báo khách phần chênh lệch trong ticket trước khi làm.'],
  ['talk', 'Khách nhắn shop', 'Trả lời khách trong ticket.'],
  ['check', 'Chưa chắc thẻ đã gửi', 'Mở ticket kiểm tra. Bot không tự gửi lại.'],
  ['sent', 'Đã gửi thẻ, chờ khách chọn'],
  ['wait', 'Khách chịu chờ thêm'],
  ['ask', 'Chưa gửi thẻ'],
  ['unreachable', 'Không gửi thẻ được', 'Khách Telegram, khách website hoặc chưa có ticket Discord đang mở.'],
];
const staffLine = (row, now) => `- \`${row.code}\` · ${plain(row.product, 38)} · ${Math.floor((now - row.since) / 86400000)} ngày${
  row.channelId ? ` · <#${row.channelId}>` : ''}${row.detail ? `\n  “${plain(row.detail, 60)}”` : ''}`;
const note = (title, body, color = 0x8796cb) => ({ ...base, allowedMentions: { parse: [] },
  components: [new ContainerBuilder().setAccentColor(color).addTextDisplayComponents(T(`## ${title}\n${body}`))] });
export { note as lateNote };

/** One text per group. Discord allows 4,000 characters on a card, so long lists are shortened together. */
function groupTexts(rows, now, limit = 5) {
  const texts = GROUPS.map(([key, title, hint]) => {
    const list = rows.filter(row => row.group === key);
    return list.length && [`**${title} · ${list.length}**`, ...list.slice(0, limit).map(row => staffLine(row, now)),
      list.length > limit && `-# và ${list.length - limit} đơn nữa`, hint && `-# ${hint}`].filter(Boolean).join('\n');
  }).filter(Boolean);
  return limit > 1 && texts.join('').length > 3400 ? groupTexts(rows, now, limit - 1) : texts;
}

/** Manager view: what buyers chose first, then who has not been asked. */
export function buildLateOverview(rows, { id, days, now = Date.now() }) {
  const d = refundDecorations(STORE, ['clock', 'submit']);
  const card = new ContainerBuilder().setAccentColor(0xe8b977)
    .addTextDisplayComponents(T(`## ${d.clock} Đơn trễ từ ${days} ngày\n${rows.length ? `**${rows.length} đơn** đã trả tiền mà chưa giao.` : 'Không có đơn nào đang trễ.'}`));
  for (const text of groupTexts(rows, now)) card.addSeparatorComponents(line()).addTextDisplayComponents(T(text));
  const ask = rows.filter(row => row.group === 'ask').slice(0, 25);
  if (ask.length) {
    card.addSeparatorComponents(line()).addActionRowComponents(new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder().setCustomId(`late-staff-${id}-pick`).setPlaceholder('Chọn đơn muốn gửi thẻ').setMinValues(1).setMaxValues(ask.length)
        .addOptions(ask.map(row => ({ value: row.code, label: `${row.code} · ${Math.floor((now - row.since) / 86400000)} ngày`,
          description: clip(String(row.product || 'Đơn hàng'), 100) })))))
      .addTextDisplayComponents(T('-# Chọn xong bot cho xem lại rồi mới hỏi gửi. Chưa có gì được gửi cho khách.'));
  }
  return { ...base, components: [card], allowedMentions: { parse: [] } };
}

export function buildLateConfirm(rows, { id, now = Date.now() }) {
  const d = refundDecorations(STORE, ['submit', 'info']);
  const button = (key, label, style, icon) => withButtonEmoji(new ButtonBuilder().setCustomId(`late-staff-${id}-${key}`).setLabel(label).setStyle(style), icon);
  return { ...base, allowedMentions: { parse: [] }, components: [new ContainerBuilder().setAccentColor(0xe8b977)
    .addTextDisplayComponents(T(`## ${d.info} Gửi thẻ cho ${rows.length} đơn?\nMỗi khách nhận một thẻ trong ticket riêng và được nhắc tên một lần.`),
      T(rows.map(row => staffLine({ ...row, detail: null }, now)).join('\n')))
    .addSeparatorComponents(line())
    .addActionRowComponents(new ActionRowBuilder().addComponents(
      button('send', `Gửi ${rows.length} thẻ`, ButtonStyle.Success, d.submit), button('view', 'Xem thẻ mẫu', ButtonStyle.Secondary),
      button('back', 'Quay lại', ButtonStyle.Secondary)))] };
}
