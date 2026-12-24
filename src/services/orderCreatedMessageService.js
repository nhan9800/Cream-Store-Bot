import { ComponentType } from 'discord.js';
import { buildOrderCreatedV2 } from '../utils/embeds.js';
import { saveOrderCreatedMessage } from './orderService.js';

const UNKNOWN_CHANNEL = 10003;
const UNKNOWN_MESSAGE = 10008;

async function fetchOrMissing(fetcher, missingCode) {
  try {
    return await fetcher();
  } catch (error) {
    if (Number(error?.code) === missingCode) return null;
    throw error;
  }
}

const typeOf = (component) => component?.type ?? component?.data?.type;
const customIdOf = (component) => component?.customId ?? component?.data?.custom_id ?? component?.custom_id;

/**
 * The order card is always [container, action row with the cancel button, ...].
 * Older embed messages reuse the same button, and must never be overwritten.
 */
export function isOrderCreatedCard(message, orderCode, botId) {
  if (!message || (botId && message.author?.id !== botId)) return false;
  const [card, actions] = message.components || [];
  return typeOf(card) === ComponentType.Container
    && typeOf(actions) === ComponentType.ActionRow
    && (actions.components || []).some((button) => customIdOf(button) === `order:cancel:${orderCode}`);
}

async function findOrderCreatedMessage(channel, order, botId) {
  if (order.order_created_message_id) {
    const stored = await fetchOrMissing(
      () => channel.messages.fetch(order.order_created_message_id), UNKNOWN_MESSAGE,
    );
    if (isOrderCreatedCard(stored, order.order_code, botId)) return stored;
  }
  // Orders made before the ID was stored: look through the recent ticket messages once.
  const recent = await channel.messages.fetch({ limit: 100 });
  return [...recent.values()].find((message) => isOrderCreatedCard(message, order.order_code, botId)) || null;
}

export async function sendOrderCreatedMessage({ ticketChannel, order, orderChannelId, extraComponents = [] }) {
  const { container, actionRow, flags } = buildOrderCreatedV2(order, orderChannelId);
  const message = await ticketChannel.send({
    components: [container, actionRow, ...extraComponents],
    flags,
    allowedMentions: { users: [order.customer_id] },
  });
  try {
    if (message?.id) saveOrderCreatedMessage(order.order_code, message.id);
  } catch (error) {
    // The customer already has the card. A lost reference only costs a lookup later.
    console.error(`[ORDER-CARD] Không lưu được ID thẻ đơn ${order.order_code}:`, error.message);
  }
  return message;
}

export async function syncOrderCreatedMessage(guild, order) {
  if (!guild || order?.guild_id !== guild.id || !order.ticket_channel_id) {
    return { updated: false, reason: 'missing_ticket_reference' };
  }
  const channel = await fetchOrMissing(() => guild.channels.fetch(order.ticket_channel_id), UNKNOWN_CHANNEL);
  if (!channel?.isTextBased?.()) return { updated: false, reason: 'ticket_not_found' };

  const message = await findOrderCreatedMessage(channel, order, guild.client?.user?.id);
  if (!message) return { updated: false, reason: 'order_card_not_found' };

  const { container, actionRow, flags } = buildOrderCreatedV2(order, order.order_log_channel_id);
  const rest = message.components.slice(2)
    .map((component) => (typeof component.toJSON === 'function' ? component.toJSON() : component));
  await message.edit({ components: [container, actionRow, ...rest], flags, allowedMentions: { parse: [] } });
  if (message.id !== order.order_created_message_id) saveOrderCreatedMessage(order.order_code, message.id);
  return { updated: true, messageId: message.id };
}
