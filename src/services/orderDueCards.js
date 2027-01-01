import { ContainerBuilder, escapeMarkdown, MessageFlags, SeparatorBuilder, SeparatorSpacingSize, TextDisplayBuilder } from 'discord.js';
import { STORE_ONE_GUILD_ID as STORE } from '../utils/locale.js';
import { DUE_GROUPS } from './orderDueDates.js';
import { refundDecorations } from './refundPresentation.js';

const T = content => new TextDisplayBuilder().setContent(content);
const line = () => new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small);
const at = (ms, style = 'f') => `<t:${Math.floor(ms / 1000)}:${style}>`;
const plain = (text, max) => {
  const value = String(text ?? '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  return escapeMarkdown(value.length > max ? `${value.slice(0, max - 1).trimEnd()}…` : value);
};
/** 60 → "2 ngày 12 giờ" */
export function hoursText(hours) {
  const whole = Math.max(1, Math.round(hours)), days = Math.floor(whole / 24), rest = whole % 24;
  return [days && `${days} ngày`, (rest || !days) && `${rest} giờ`].filter(Boolean).join(' ');
}
const card = (color, users = []) => {
  const container = new ContainerBuilder().setAccentColor(color);
  return { container, payload: { flags: MessageFlags.IsComponentsV2, components: [container], allowedMentions: { users, parse: [] } } };
};
export function dueNote(title, body, color = 0x8796cb) {
  const { container, payload } = card(color);
  container.addTextDisplayComponents(T(`## ${title}\n${body}`));
  return payload;
}
const orderLine = row => `- \`${row.code}\` · ${plain(row.product, 45)} · ${at(row.dueAt)} (${at(row.dueAt, 'R')})${row.channelId && /^\d{17,20}$/.test(row.channelId) ? ` · <#${row.channelId}>` : ''}`;
const list = (rows, max) => [...rows.slice(0, max).map(orderLine), ...(rows.length > max ? [`-# và ${rows.length - max} đơn nữa`] : [])].join('\n');

/** Private message to the managers, before the promise is broken. */
export function buildDueWarning(rows) {
  const d = refundDecorations(STORE, ['clock']), { container, payload } = card(0xe8b977);
  container.addTextDisplayComponents(T(`## ${d.clock} Sắp tới hẹn giao · ${rows.length} đơn\n${list(rows, 15)}`),
    T('-# Không kịp thì đổi ngày và báo khách: `/hen-giao doi`'));
  return payload;
}

/** The buyer's ticket: the shop gives a new date. */
export function buildDueMoved(row) {
  const d = refundDecorations(STORE, ['calendar', 'receipt', 'clock']), { container, payload } = card(0x8796cb, [row.customerId]);
  container.addTextDisplayComponents(T(`## ${d.calendar} Shop hẹn lại ngày giao\n<@${row.customerId}> Shop xin lỗi vì đơn của bạn cần thêm thời gian.`))
    .addSeparatorComponents(line())
    .addTextDisplayComponents(T([`${d.receipt} **${row.code}** · ${plain(row.product, 90) || 'Đơn hàng'}${row.quantity > 1 ? ` × ${row.quantity}` : ''}`,
      `${d.clock} Giao trước **${at(row.dueAt)}**`, row.reason && `> ${plain(row.reason, 200)}`].filter(Boolean).join('\n')),
    T('-# Bạn không muốn chờ thì nhắn shop ngay trong ticket này.'));
  return payload;
}

export function buildDueOverview({ hours, speed, rows, now = Date.now() }) {
  const d = refundDecorations(STORE, ['calendar', 'usage', 'clock']), { container, payload } = card(0x8796cb);
  const on = Object.keys(hours).length;
  container.addTextDisplayComponents(T(`## ${d.calendar} Hẹn ngày giao\n${on ? 'Khách trả tiền xong là thấy ngày hẹn trên thẻ đơn.' : '**Đang tắt.** Chưa nhóm nào có mức hẹn, khách chưa thấy gì.'}`))
    .addSeparatorComponents(line())
    .addTextDisplayComponents(T(`### ${d.usage} Mức hẹn và tốc độ thật 90 ngày qua\n${Object.entries(DUE_GROUPS).map(([group, label]) => {
      const s = speed[group];
      return `- **${label}** · ${hours[group] ? `hẹn ${hoursText(hours[group].hours)}` : 'chưa hẹn'}${s.count ? ` · 8/10 đơn xong trong ${hoursText(s.most)} (${s.count} đơn)` : ''}${s.suggested && s.suggested !== hours[group]?.hours ? ` · gợi ý ${hoursText(s.suggested)}` : ''}`;
    }).join('\n')}`));
  const late = rows.filter(row => row.dueAt <= now), next = rows.filter(row => row.dueAt > now);
  if (rows.length) container.addSeparatorComponents(line()).addTextDisplayComponents(T([`### ${d.clock} Đơn đang có hẹn · ${rows.length}`,
    late.length && `**Quá hẹn · ${late.length}**\n${list(late, 6)}`, next.length && `**Sắp tới · ${next.length}**\n${list(next, 6)}`].filter(Boolean).join('\n')));
  container.addTextDisplayComponents(T('-# Đặt mức: `/hen-giao cai-dat` · Đổi ngày một đơn: `/hen-giao doi` · Đơn trễ: `/don-tre`'));
  return payload;
}
