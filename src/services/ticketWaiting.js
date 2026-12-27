import { STORE_ONE_GUILD_ID as STORE } from '../utils/locale.js';

const DAY = 86400000;
const snowflake = value => /^\d{17,20}$/.test(value ?? '');
const THANKS = /\b(cam on|camon|thanks?|thank you|tks|ty)\b/;
const POLITE = new Set('cam on camon thank thanks you tks ty ok oke okay okie da vang uh um shop ad admin ban anh chi em minh nha nhe nhen nhieu a ah roi'.split(' '));

/** "Dạ cảm ơn shop ạ" closes the talk. "ok" alone may be the answer to a question, so it still waits. */
export function isOnlyThanks(content) {
  const words = String(content ?? '').replace(/<a?:\w+:\d+>/g, ' ').normalize('NFD').replace(/\p{M}/gu, '')
    .replace(/đ/gi, 'd').toLowerCase().replace(/[^a-z0-9?]+/g, ' ').trim();
  return THANKS.test(words) && words.split(' ').every(word => POLITE.has(word));
}

/** When the customer started waiting, from the newest messages of one ticket. Null when it is not the shop's turn. */
export function waitingSince(ticket, messages) {
  const people = messages.filter(m => !m.author.bot && !m.webhookId && !m.system)
    .sort((a, b) => b.createdTimestamp - a.createdTimestamp);
  if (!people.length) {
    // The form itself is the request when the customer opened the ticket and nobody has written since.
    const opened = Date.parse(ticket.created_at);
    return ['SUPPORT', 'WARRANTY'].includes(ticket.ticket_type) && ticket.opened_by_id === ticket.customer_id
      && Number.isFinite(opened) ? opened : null;
  }
  const answered = people.findIndex(m => m.author.id !== ticket.customer_id);
  const unanswered = answered < 0 ? people : people.slice(0, answered);
  if (unanswered.every(m => !m.attachments?.size && isOnlyThanks(m.content))) return null;
  return unanswered.at(-1).createdTimestamp;
}

/** Reads each open ticket once and keeps only channel IDs and times. Message text never leaves this function. */
export async function readWaitingTickets({ db, guild, now = Date.now() }) {
  const tickets = db.prepare(`SELECT channel_id,customer_id,opened_by_id,ticket_type,created_at FROM tickets
    WHERE guild_id=? AND status='OPEN' AND COALESCE(support_source,'')<>'WEBSITE_AI'`).all(STORE)
    .filter(ticket => snowflake(ticket.channel_id) && snowflake(ticket.customer_id));
  const waiting = [];
  let unread = 0;
  const next = tickets.values();
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (const ticket of next) {
      const channel = guild.channels.cache.get(ticket.channel_id);
      if (!channel) continue;
      try {
        const page = await channel.messages.fetch({ limit: 50, cache: false });
        const since = waitingSince(ticket, [...page.values()]);
        if (since !== null && since <= now) waiting.push({ channel: ticket.channel_id, since });
      } catch { unread++; }
    }
  }));
  waiting.sort((a, b) => a.since - b.since);
  const from = days => waiting.filter(row => now - row.since >= days * DAY).length;
  return { total: waiting.length, three: from(3), week: from(7), unread, oldest: waiting.slice(0, 5) };
}
