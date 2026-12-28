import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ContainerBuilder, FileBuilder,
  MessageFlags, StringSelectMenuBuilder, TextDisplayBuilder, escapeMarkdown,
} from 'discord.js';
import { config } from '../config.js';
import { db, nowIso } from '../database/db.js';
import { createEmojiResolver } from '../utils/emojiHelper.js';
import { orderCoverage } from '../utils/orderCoverage.js';
import { accentFor } from '../utils/uiKit.js';
import { getOrderByCode, listWarrantyEligibleOrders } from './orderService.js';
import { carrySupportRequest } from './supportQuality.js';
import { archiveTicketConversation } from './ticketClosureService.js';
import {
  canTicketAiRespond, closeTicketIfOpen, getTicketById, reopenTicket,
} from './ticketService.js';
import { openWarrantyTicket } from './warrantyService.js';

const mentions = { parse: [] };
const prefix = 'ai:support:transfer:';
const leaseMs = 90_000;
const read = id => db.prepare('SELECT * FROM support_warranty_transfers WHERE source_ticket_id=?').get(id);
export const awaitingWarrantyOrder = id => read(id)?.status === 'ASKED';
const digest = value => createHash('sha256').update(value).digest('hex').slice(0, 24);
const stale = 'Thẻ này không còn hiệu lực. Bạn hãy kiểm tra lại trong ticket hiện tại nhé.';
const busy = 'Mình đang xử lý yêu cầu này. Bạn chờ một chút nhé.';
const vn = new Intl.DateTimeFormat('vi-VN', {
  timeZone: 'Asia/Ho_Chi_Minh', dateStyle: 'short', timeStyle: 'short',
});

function dateVN(value) {
  const date = value instanceof Date ? value : new Date(/(Z|[+-]\d\d:?\d\d)$/i.test(value)
    ? value : String(value).replace(' ', 'T') + 'Z');
  return Number.isFinite(date.getTime()) ? vn.format(date) + ' (giờ Việt Nam)' : 'Chưa rõ';
}

function safe(value, max = 800) {
  const text = escapeMarkdown(String(value || '').replace(/@/g, '@\u200b').replace(/</g, '‹')).trim();
  return text.length > max ? text.slice(0, max - 1).replace(/[\uD800-\uDBFF\\]$/, '') + '…' : text;
}

function orderLine(order) {
  const amount = Number(order.amount_paid || order.total_amount).toLocaleString('vi-VN');
  return `\`${order.order_code}\` · **${safe(order.product_name, 110)}**\nMua ${dateVN(order.paid_at || order.created_at)} · Đã trả **${amount} ₫**`;
}

function validOrder(ticket, code) {
  const order = code && getOrderByCode(code);
  return order && order.guild_id === ticket.guild_id && order.customer_id === ticket.customer_id
    && ['COMPLETED', 'WARRANTY_OPEN'].includes(order.status) ? order : null;
}

const planEnd = order => (order.expiry_at ? new Date(/(Z|[+-]\d\d:?\d\d)$/i.test(order.expiry_at)
  ? order.expiry_at : String(order.expiry_at).replace(' ', 'T') + 'Z') : null);

// Refuse only what is certain. Orders from before 2026-12-27 carry no warranty text, so an unclear
// term still opens the claim and staff decide there, exactly like the warranty button in /cenar.
function checkOrder(ticket, code) {
  const order = validOrder(ticket, code);
  if (!order) return 'Mình chưa xác minh được đơn này.';
  if (order.status === 'WARRANTY_OPEN') return null;
  const { none, until } = orderCoverage(order);
  if (none) return 'Đơn này không có bảo hành.';
  if (until) return until.getTime() <= Date.now() ? 'Đơn này đã hết hạn bảo hành.' : null;
  return planEnd(order)?.getTime() <= Date.now() ? 'Gói của đơn này đã hết hạn.' : null;
}

function card(guildId, body, rows = []) {
  const E = createEmojiResolver(guildId);
  const container = new ContainerBuilder().setAccentColor(accentFor('info'))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`### ${E('warranty_shield')} Bảo hành đơn hàng\n${body}`));
  for (const row of rows) container.addActionRowComponents(row);
  return { components: [container], flags: MessageFlags.IsComponentsV2, allowedMentions: mentions };
}

function prompt(ticket, order, preferred, warning = '') {
  const button = (action, label, primary = false) => new ButtonBuilder()
    .setCustomId(`${prefix}${ticket.id}:${action}`).setLabel(label)
    .setStyle(primary ? ButtonStyle.Primary : ButtonStyle.Secondary);
  const decline = button('decline', 'Không phải bảo hành');
  const rows = [];
  let text;
  if (order) {
    const { none, until } = orderCoverage(order);
    const expiry = none ? 'Không bảo hành' : until ? dateVN(until) : 'Đơn chưa ghi rõ, nhân viên sẽ kiểm tra trong ticket bảo hành';
    text = [
      'Bạn cần bảo hành đúng đơn này phải không?', orderLine(order), `**Hạn bảo hành** · ${expiry}`,
      ticket.ticket_type === 'SUPPORT'
        ? 'Nếu bạn đồng ý, mình sẽ chuyển nội dung và tệp sang ticket bảo hành, lưu bản ghi rồi xoá ticket hỗ trợ này.'
        : 'Nếu bạn đồng ý, mình sẽ mở ticket bảo hành và giữ nguyên ticket này.',
    ].join('\n\n');
    rows.push(new ActionRowBuilder().addComponents(
      button('confirm:' + order.order_code, 'Đúng đơn này, mở bảo hành', true),
      button('choose', 'Chọn đơn khác'), decline,
    ));
  } else {
    const list = listWarrantyEligibleOrders(ticket.guild_id, ticket.customer_id, 5);
    const first = validOrder(ticket, preferred);
    const orders = first ? [first, ...list.filter(o => o.order_code !== preferred)].slice(0, 5) : list;
    if (orders.length) {
      text = ['Có vẻ bạn cần bảo hành. Bạn chọn giúp mình đơn đang gặp lỗi nhé.', ...orders.map(orderLine)].join('\n\n');
      rows.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
        .setCustomId(`${prefix}${ticket.id}:select`).setPlaceholder('Chọn đơn cần bảo hành')
        .addOptions(orders.map(o => ({ label: `${o.order_code} · ${o.product_name}`.slice(0, 100), value: o.order_code })))));
    } else {
      text = 'Mình chưa tìm thấy đơn phù hợp của bạn trên máy chủ này. Bạn chờ nhân viên kiểm tra ngay tại đây nhé.';
    }
    rows.push(new ActionRowBuilder().addComponents(decline));
  }
  return card(ticket.guild_id, warning + text, rows);
}

function sameSource(row, ticket) {
  return ticket && ticket.id === row.source_ticket_id && ticket.guild_id === row.guild_id
    && ticket.channel_id === row.source_channel_id && ticket.customer_id === row.customer_id
    && ticket.ticket_type === row.source_type && ticket.created_at === row.source_opened_at;
}

function issueSince(text) {
  return text.match(/(?:^|\s)(?:từ(?: lúc| ngày)?|bắt đầu(?: lúc)?|lúc|mốc lỗi)\s*:?\s+([^\n,;]{1,80})/iu)?.[1]
    || text.match(/\b\d{1,2}(?:[h:]\d{0,2}|[/-]\d{1,2}(?:[/-]\d{2,4})?)\b/u)?.[0] || null;
}

// Reserve the one visible prompt before calling Discord. A selection is never consent.
export async function suggestWarranty(channel, source, code, issue = '', manual = false) {
  if (!config.supportToWarrantyEnabled) return false;
  const ticket = getTicketById(source.id);
  if (!ticket || ticket.status !== 'OPEN' || channel.id !== ticket.channel_id || channel.guildId !== ticket.guild_id
    || source.customer_id !== ticket.customer_id || (!manual && !canTicketAiRespond(ticket))) return false;
  const worker = randomUUID();
  const row = db.transaction(() => {
    db.prepare(`INSERT OR IGNORE INTO support_warranty_transfers
      (guild_id,source_ticket_id,source_channel_id,source_opened_at,source_type,customer_id,status,created_at)
      VALUES (?,?,?,?,?,?,'ASKED',?)`)
      .run(ticket.guild_id, ticket.id, channel.id, ticket.created_at, ticket.ticket_type, ticket.customer_id, nowIso());
    const current = read(ticket.id);
    if (!sameSource(current, ticket) || current.status !== 'ASKED') return null;
    const locked = db.prepare(`UPDATE support_warranty_transfers SET worker=?, lease_until=?,
      issue=COALESCE(NULLIF(?,''),issue),issue_since=COALESCE(?,issue_since)
      WHERE id=? AND (worker IS NULL OR lease_until<=?) AND status='ASKED'`)
      .run(worker, Date.now() + leaseMs, issue.slice(0, 1000), issueSince(issue), current.id, Date.now());
    return locked.changes ? current : null;
  }).immediate();
  if (!row) return false;
  try {
    const selected = validOrder(ticket, code);
    const payload = prompt(ticket, selected, null, code && !selected ? 'Mình chưa xác minh được mã này.\n' : '');
    const message = row.prompt_message_id
      ? await channel.messages.edit(row.prompt_message_id, payload)
      : await channel.send({ ...payload, nonce: digest(`ask:${channel.id}:${ticket.id}`), enforceNonce: true });
    db.prepare(`UPDATE support_warranty_transfers SET prompt_message_id=?, order_code=?
      WHERE id=? AND worker=?`).run(message.id, selected?.order_code ?? null, row.id, worker);
    return true;
  } finally {
    db.prepare('UPDATE support_warranty_transfers SET worker=NULL,lease_until=NULL WHERE id=? AND worker=?').run(row.id, worker);
  }
}

function matchesClick(i, ticket) {
  return ticket?.status === 'OPEN' && ticket.guild_id === i.guildId && i.guild?.id === i.guildId
    && ticket.customer_id === i.user.id && ticket.channel_id === i.channelId && i.channel?.id === i.channelId
    && i.message?.author?.id === i.client.user.id;
}

export async function handleWarrantyTransfer(i, [kind, id, action, code]) {
  const ticket = getTicketById(Number(id));
  const answer = content => i.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: mentions });
  if (!config.supportToWarrantyEnabled || !matchesClick(i, ticket)) return answer(stale);

  // Older menus can be ephemeral. Always bind consent to a persistent bot message.
  if (kind !== 'transfer') {
    if (kind === 'warranty_select' && !i.isStringSelectMenu()) return answer(stale);
    await i.deferUpdate();
    const choice = kind === 'warranty_select' ? i.values[0]?.toUpperCase() : null;
    await suggestWarranty(i.channel, ticket, choice, '', true);
    return;
  }

  const row = read(ticket.id);
  if (!row || !sameSource(row, ticket) || !row.prompt_message_id || row.prompt_message_id !== i.message.id
    || ['DONE', 'DECLINED'].includes(row.status)) return answer(stale);
  if (action === 'confirm' && i.isButton() && code && row.order_code === code) {
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    const result = await runTransfer(i.guild, row, i);
    return i.editReply({ content: result, allowedMentions: mentions });
  }
  if (!['ASKED','FAILED'].includes(row.status) || row.target_ticket_id
    || !['select','choose','decline'].includes(action)
    || (action === 'select' ? !i.isStringSelectMenu() : !i.isButton())) return answer(stale);
  const order = action === 'select' ? validOrder(ticket, i.values[0]) : null;
  if (action === 'select' && !order) return answer(stale);
  const decline = action === 'decline';
  const changed = db.prepare(`UPDATE support_warranty_transfers SET order_code=?,status=?,error=NULL,confirmed_at=NULL,
    issue=CASE WHEN @decline THEN NULL ELSE issue END, issue_since=CASE WHEN @decline THEN NULL ELSE issue_since END
    WHERE id=@id AND status=@status AND order_code IS @code AND target_ticket_id IS NULL AND worker IS NULL`)
    .run({ decline: Number(decline), id: row.id, status: row.status, code: row.order_code },
      order?.order_code ?? null, decline ? 'DECLINED' : 'ASKED');
  if (!changed.changes) return answer(busy);
  return i.update(decline ? card(row.guild_id, 'Mình đã ghi nhận. Bạn tiếp tục trao đổi trong ticket này nhé.')
    : prompt(ticket, order, row.order_code));
}

function claim(row, interaction) {
  return db.transaction(() => {
    const ticket = getTicketById(row.source_ticket_id);
    const current = read(row.source_ticket_id);
    if (!current || !sameSource(current, ticket) || current.prompt_message_id !== row.prompt_message_id
      || current.order_code !== row.order_code || !current.order_code || !current.prompt_message_id
      || (interaction ? !matchesClick(interaction, ticket) || interaction.message.id !== current.prompt_message_id
        : current.status !== 'CONFIRMED' || !current.confirmed_at)) return null;
    const closing = current.status === 'CONFIRMED' && current.transcript_id && current.source_snapshot;
    if (ticket.status !== 'OPEN' && !(closing && ticket.status === 'CLOSED')) return null;
    const worker = randomUUID();
    const result = db.prepare(`UPDATE support_warranty_transfers SET worker=?,lease_until=?,status='CONFIRMED',
      confirmed_at=coalesce(confirmed_at,?),error=NULL
      WHERE id=? AND status IN ('ASKED','FAILED','CONFIRMED') AND (worker IS NULL OR lease_until<=?)`)
      .run(worker, Date.now() + leaseMs, nowIso(), current.id, Date.now());
    return result.changes ? read(ticket.id) : null;
  }).immediate();
}

// A lease fences concurrent processes and expires if the bot exits during a Discord call.
function save(row, fields) {
  const set = Object.keys(fields).map(key => key + '=?').join(',');
  const result = db.prepare(`UPDATE support_warranty_transfers SET ${set}
    WHERE id=? AND worker=? AND status='CONFIRMED'`).run(...Object.values(fields), row.id, row.worker);
  if (!result.changes) throw new Error('Lost transfer lease');
  Object.assign(row, fields);
}

async function history(channel, find) {
  const all = [];
  let before;
  for (;;) {
    const batch = await channel.messages.fetch({ limit: 100, cache: false, ...(before ? { before } : {}) });
    const page = [...batch.values()];
    if (find) {
      const hit = page.find(find);
      if (hit) return hit;
    } else {
      all.push(...page);
      if (all.length > 1500) throw new Error('Archive limit');
    }
    if (page.length < 100) return find ? null : all.reverse();
    const cursor = page.at(-1).id;
    if (cursor === before) throw new Error('Invalid history cursor');
    before = cursor;
  }
}

function snapshot(messages, promptId) {
  return digest(JSON.stringify(messages.filter(m => m.id !== promptId).map(m =>
    [m.id, m.editedTimestamp, m.content, [...(m.attachments?.keys() || [])]])));
}

async function download(attachment) {
  const url = new URL(attachment.url);
  const limit = 10 * 1024 * 1024;
  if (url.protocol !== 'https:' || !['cdn.discordapp.com','media.discordapp.net'].includes(url.host)
    || !url.pathname.startsWith('/attachments/') || !Number.isSafeInteger(attachment.size)
    || attachment.size < 0 || attachment.size > limit) throw new Error('Invalid attachment');
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(30_000) });
  if (!response.ok || !response.body) throw new Error('Download failed');
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.length;
    if (bytes > attachment.size) throw new Error('Attachment too large');
    chunks.push(chunk);
  }
  if (bytes !== attachment.size) throw new Error('Incomplete attachment');
  return Buffer.concat(chunks);
}

// One file per send bounds memory and avoids aggregate upload limits. Persist a pending
// marker first so even a crash after Discord accepts a send can be reconciled.
async function copyPart(row, target, key, text, file) {
  const delivered = JSON.parse(row.delivered);
  if (delivered[key]) return;
  const nonce = digest(`${row.source_channel_id}:${key}`);
  const marker = `-# Ref ${nonce}`;
  let sent;
  if (row.pending === key) {
    sent = await history(target, m => m.author.id === target.client.user.id
      && m.components?.some(c => c.components?.some(part => part.content?.endsWith(marker))));
  }
  if (!sent) {
    const payload = card(row.guild_id, text + '\n' + marker);
    if (file) {
      const name = (file.name || 'tep').replace(/[^a-z0-9_.-]/gi, '_').slice(-100);
      payload.files = [{ attachment: await download(file), name }];
      payload.components[0].addFileComponents(new FileBuilder().setURL('attachment://' + name));
    }
    save(row, { pending: key });
    sent = await target.send({ ...payload, nonce, enforceNonce: true });
  }
  if (!sent?.id || (file && ![...sent.attachments.values()].some(a => a.size === file.size))) {
    throw new Error('Missing upload acknowledgement');
  }
  delivered[key] = sent.id;
  save(row, { delivered: JSON.stringify(delivered), pending: null });
}

// Support forms are authored by the bot, either plain text in an existing
// ticket or a TextDisplay in the welcome container of a new one.
function formText(message, botId) {
  if (message.author.id !== botId) return null;
  const fields = [message.content, ...(message.components ?? []).flatMap(c => c.components?.map(p => p.content) ?? [])];
  return fields.find(t => t?.startsWith('### ') && t.includes('**Chủ đề** · ') && t.includes('**Nội dung** · '));
}

async function copyConversation(row, ticket, target, messages) {
  const hasIssue = messages.some(m => (m.author.id === row.customer_id && m.content === row.issue)
    || formText(m, target.client.user.id));
  const heading = `Từ ticket hỗ trợ **${ticket.ticket_code}** · Mở lúc ${dateVN(row.source_opened_at)}`
    + (row.issue && !hasIssue ? '\n' + safe(row.issue) : '');
  await copyPart(row, target, 'header', heading);
  for (const message of messages) {
    const intake = formText(message, target.client.user.id);
    if (!intake && (message.author.id !== row.customer_id || message.author.bot || message.webhookId)) continue;
    const content = intake || message.content;
    if (content) await copyPart(row, target, 'text:' + message.id + ':' + digest(content), safe(content, 3000));
    for (const file of message.attachments?.values() ?? []) {
      await copyPart(row, target, 'file:' + message.id + ':' + file.id, safe(file.name || 'Tệp của khách'), file);
    }
  }
}

function verifyTarget(row) {
  const target = getTicketById(row.target_ticket_id);
  if (!target || target.status !== 'OPEN' || target.ticket_type !== 'WARRANTY'
    || target.guild_id !== row.guild_id || target.customer_id !== row.customer_id
    || target.related_order_code !== row.order_code || target.channel_id !== row.target_channel_id
    || target.channel_id === row.source_channel_id) throw new Error('Invalid warranty ticket');
}

async function realChannel(guild, id) {
  const channel = await guild.channels.fetch(id, { force: true });
  if (!channel?.isTextBased() || channel.id !== id || channel.guildId !== guild.id) throw new Error('Missing channel');
  return channel;
}

function complete(row) {
  db.transaction(() => {
    if (row.source_type === 'SUPPORT') carrySupportRequest(db, row.source_ticket_id, row.target_ticket_id);
    save(row, { status: 'DONE', completed_at: nowIso(), issue: null, issue_since: null, worker: null, lease_until: null });
  }).immediate();
}

async function runTransfer(guild, request, interaction = null) {
  if (!config.supportToWarrantyEnabled || guild.id !== request.guild_id) return stale;
  const row = claim(request, interaction);
  if (!row) return busy;
  const heartbeat = setInterval(() => {
    try { save(row, { lease_until: Date.now() + leaseMs }); } catch { clearInterval(heartbeat); }
  }, leaseMs / 3);
  heartbeat.unref();
  let promptMessage;
  let reason = 'Mình chưa kiểm tra được ticket gốc.';
  let link = '';
  const support = row.source_type === 'SUPPORT';
  const botId = guild.client.user.id;
  let deleted = false;
  try {
    let channel;
    try {
      channel = await realChannel(guild, row.source_channel_id);
    } catch (error) {
      // A crash after DELETE can leave only the final SQLite update outstanding.
      const closed = getTicketById(row.source_ticket_id);
      if (error.code !== 10003 || !support || !row.source_snapshot || !row.transcript_id
        || !sameSource(row, closed) || closed.status !== 'CLOSED' || closed.closed_by_id !== botId) throw error;
      deleted = true;
      verifyTarget(row);
      await realChannel(guild, row.target_channel_id);
      complete(row);
      return `Ticket bảo hành của bạn ở <#${row.target_channel_id}>.`;
    }
    promptMessage = await channel.messages.fetch({ message: row.prompt_message_id, force: true });
    if (promptMessage?.id !== row.prompt_message_id || promptMessage.author.id !== botId) throw new Error('Invalid prompt');

    const ticket = getTicketById(row.source_ticket_id);
    if (!sameSource(row, ticket) || (ticket.status !== 'OPEN' && !row.source_snapshot)) throw new Error('Invalid source');
    if (row.target_ticket_id) {
      verifyTarget(row);
      link = `Ticket bảo hành của bạn ở <#${row.target_channel_id}>.`;
    }
    const problem = checkOrder(ticket, row.order_code);
    if (problem) {
      reason = problem;
      throw new Error('Invalid coverage');
    }
    reason = 'Mình chưa mở được kênh bảo hành.';
    if (!row.target_ticket_id) {
      const opened = await openWarrantyTicket({
        guild, customerId: row.customer_id, actorId: row.customer_id, orderCode: row.order_code,
        formData: { issue: safe(row.issue), issueSince: safe(row.issue_since, 100) },
      });
      if (!opened.ticket?.id || !opened.channel?.id) throw new Error('Missing destination');
      save(row, { target_ticket_id: opened.ticket.id, target_channel_id: opened.channel.id });
    }
    verifyTarget(row);
    const target = await realChannel(guild, row.target_channel_id);
    link = `Ticket bảo hành của bạn ở <#${target.id}>.`;
    if (!support) {
      await promptMessage.edit(card(row.guild_id, link + ' Ticket này vẫn được giữ nguyên.'));
      complete(row);
      return link;
    }

    if (ticket.status === 'OPEN') {
      reason = 'Mình chưa chuyển đủ nội dung hoặc tệp.';
      const messages = await history(channel);
      if (!messages.some(m => m.id === row.prompt_message_id)) throw new Error('Incomplete history');
      const fingerprint = snapshot(messages, row.prompt_message_id);
      await copyConversation(row, ticket, target, messages);
      reason = 'Mình chưa lưu được bản ghi đầy đủ.';
      const minimumCreatedAt = nowIso();
      const archive = await archiveTicketConversation({ guild, ticket, channel, closedById: botId, minimumCreatedAt });
      const meta = archive.transcript;
      if (!archive.archived || archive.reused || !meta?.id || meta.ticketId !== ticket.id
        || meta.partial !== false || !(meta.messageCount >= messages.length)
        || !(Date.parse(meta.createdAt) >= Date.parse(minimumCreatedAt))
        || archive.transcriptResult?.archiveId !== meta.id || archive.transcriptResult.partial !== false
        || !archive.transcriptResult.savedToDisk) throw new Error('Incomplete archive');
      reason = 'Mình chưa đóng được ticket hỗ trợ.';
      await promptMessage.edit(card(row.guild_id, link + ' Mình đã lưu nội dung và sẽ xoá ticket hỗ trợ này sau vài giây.'));
      db.transaction(() => {
        const fresh = getTicketById(ticket.id);
        verifyTarget(row);
        if (!sameSource(row, fresh) || fresh.status !== 'OPEN' || checkOrder(fresh, row.order_code)
          || !closeTicketIfOpen(ticket.id, botId).closed) throw new Error('Source changed');
        save(row, { transcript_id: meta.id, source_snapshot: fingerprint });
      }).immediate();
    }

    reason = 'Mình chưa thể xoá kênh hỗ trợ an toàn.';
    await delay(3500);
    await realChannel(guild, target.id);
    const latest = await history(channel);
    const closed = getTicketById(ticket.id);
    verifyTarget(row);
    if (!sameSource(row, closed) || closed.status !== 'CLOSED' || closed.closed_by_id !== botId
      || !row.transcript_id || !config.supportToWarrantyEnabled || checkOrder(closed, row.order_code)
      || snapshot(latest, row.prompt_message_id) !== row.source_snapshot) throw new Error('Source changed');
    save(row, { lease_until: Date.now() + leaseMs });
    await channel.delete('Đã chuyển và lưu ticket hỗ trợ');
    deleted = true;
    complete(row);
    return link;
  } catch {
    if (deleted) {
      save(row, { worker: null, lease_until: null, error: 'Chưa hoàn tất ghi nhận sau khi xoá.' });
      return link || busy;
    }
    const owned = read(row.source_ticket_id);
    if (owned?.worker !== row.worker) return busy;
    const source = getTicketById(row.source_ticket_id);
    db.transaction(() => {
      if (row.source_snapshot && sameSource(row, source) && source.status === 'CLOSED' && source.closed_by_id === botId) {
        reopenTicket(source.id);
      }
      save(row, { status: 'FAILED', error: reason, worker: null, lease_until: null, source_snapshot: null });
    }).immediate();
    const message = [link, reason, 'Bạn chờ nhân viên kiểm tra trong ticket này nhé.'].filter(Boolean).join(' ');
    if (promptMessage && sameSource(row, source)) {
      const order = validOrder(source, row.order_code);
      const retry = new ActionRowBuilder().addComponents(new ButtonBuilder()
        .setCustomId(`${prefix}${source.id}:confirm:${row.order_code}`).setStyle(ButtonStyle.Secondary)
        .setLabel('Thử chuyển tiếp'));
      const payload = !row.target_ticket_id && order
        ? prompt(source, order, null, message + '\n\n')
        : card(row.guild_id, message, row.target_ticket_id ? [retry] : []);
      await promptMessage.edit(payload).catch(() => {});
    }
    return message;
  } finally {
    clearInterval(heartbeat);
  }
}

export async function resumeWarrantyTransfers(client) {
  if (!config.supportToWarrantyEnabled) return;
  const rows = db.prepare("SELECT * FROM support_warranty_transfers WHERE status='CONFIRMED' AND confirmed_at IS NOT NULL").all();
  for (const row of rows) {
    const guild = client.guilds.cache.get(row.guild_id);
    if (!guild) continue;
    const resume = () => runTransfer(guild, row).catch(() => console.warn('[SUPPORT-WARRANTY] Không thể tiếp tục hồ sơ.'));
    const wait = row.lease_until - Date.now();
    if (wait > 0) setTimeout(resume, wait + 100).unref();
    else await resume();
  }
}
