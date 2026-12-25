import { ChannelType, PermissionFlagsBits } from 'discord.js';
import { db } from '../database/db.js';
import { STORE_ONE_GUILD_ID } from '../utils/locale.js';
import { TICKET_MEMBER_PERMISSIONS } from '../utils/permissions.js';
import { getGuildConfig } from './guildConfigService.js';
import { getCustomerFlag, getTicketMuteStatus } from './blacklistService.js';
import { createTicket, getOpenTicketByCustomer } from './ticketService.js';
import { cancelOrder, getOrderByCode, payOrderWithWallet, saveOrderLogMessage } from './orderService.js';
import { canCancelUnpaidOrder } from './orderStateMachine.js';
import { createOrLoadPayOSLink, syncPaymentStatusFromPayOS, verifyUnpaidPayOSCancellation } from './paymentService.js';
import { supplierSalesConfigured } from './supplierAutobuyCatalogService.js';
import { buildOrderLogV2Update } from '../utils/embeds.js';
import { registerSupplierTicketOrderOrigin, sendSupplierTicketOrderNotice } from './supplierAutobuyTicketNoticeService.js';
import { supplierProviderForProductKey } from '../utils/supplierProvider.js';
import { isTelegramCustomer, telegramTicketChannel } from '../utils/telegramCustomer.js';

export class SupplierCheckoutError extends Error {
  constructor(code) { super('Chưa thể tiếp tục thanh toán. Vui lòng kiểm tra trạng thái đơn hoặc tạo ticket hỗ trợ.'); this.name = 'SupplierCheckoutError'; this.code = code; }
}
const deny = code => { throw new SupplierCheckoutError(code); };
const snowflake = value => typeof value === 'string' && /^\d{17,20}$/.test(value);
const providers = new Set(['cdkvietnam', 'dopermind']);
const validAmount = amount => Number.isSafeInteger(amount) && amount > 0 && amount <= 100_000_000;
const immutableOrderFields = ['order_code', 'guild_id', 'customer_id', 'fulfillment_mode', 'total_amount', 'quantity', 'payos_order_code', 'payment_code'];
const immutableIntentFields = ['order_code', 'guild_id', 'customer_id', 'provider', 'product_key', 'quote_id', 'quantity', 'sale_amount',
  'request_id', 'request_json', 'request_hash', 'max_unit_cost'];
const providerScope = provider => provider === undefined ? {} : { provider };
function checkedProvider(supplied, record) {
  const saved = record?.provider;
  if ((supplied !== undefined && !providers.has(supplied)) || (saved !== undefined && !providers.has(saved))
    || (supplied !== undefined && saved !== undefined && supplied !== saved)) deny('PROVIDER_MISMATCH');
  return saved ?? supplied;
}

export function privatePaymentMetadata(order, provider) {
  if (!validAmount(order.total_amount)) deny('INVALID_AMOUNT');
  let checkoutUrl = null;
  try {
    const url = new URL(order.payment_checkout_url);
    if (url.protocol === 'https:' && ['pay.payos.vn', 'payos.vn'].includes(url.hostname)
      && !url.username && !url.password && !url.port) checkoutUrl = url.href;
  } catch { /* An invalid stored URL never becomes a payment link. */ }
  const raw = order.payment_qr_code || order.payment_qr_text;
  const qrCode = typeof raw === 'string' && /^000201[\x20-\x7e]{0,4090}$/.test(raw) ? raw : null;
  const expiresAt = typeof order.payment_expired_at === 'string' && Number.isFinite(Date.parse(order.payment_expired_at))
    ? new Date(order.payment_expired_at).toISOString() : null;
  return { orderCode: order.order_code, method: 'PAYOS', paid: false, status: 'PENDING_PAYMENT',
    totalAmount: order.total_amount, checkoutUrl, qrCode, expiresAt, ...providerScope(provider) };
}

function paidPaymentMetadata(order, method, provider, status = order.status) {
  if (!validAmount(order.total_amount)) deny('INVALID_AMOUNT');
  return { orderCode: order.order_code, method, paid: true, status, totalAmount: order.total_amount, ...providerScope(provider) };
}

async function publishSupplierOrderLog(client, order) {
  const guild = await client?.guilds.fetch(order.guild_id).catch(() => null);
  const channel = await guild?.channels.fetch(order.order_log_channel_id).catch(() => null);
  if (!channel?.isTextBased()) throw new Error('ORDER_LOG_UNAVAILABLE');
  const sent = await channel.send({ ...buildOrderLogV2Update(order), allowedMentions: { parse: [] },
    nonce: `autobuy-${order.order_code}`, enforceNonce: true });
  saveOrderLogMessage(order.order_code, sent.id);
}

/** Existing payment/ledger boundaries; provider purchases remain in its own worker. */
export function createSupplierAutobuyCheckout({
  database = db, enabled = (provider, guildId) => supplierSalesConfigured(process.env, guildId, provider), engine = () => import('./supplierAutobuyOrderService.js'),
  guildConfig = getGuildConfig, customerFlag = getCustomerFlag, ticketMute = getTicketMuteStatus,
  findOpenTicket = getOpenTicketByCustomer, insertTicket = createTicket,
  readOrder = getOrderByCode, debitWallet = payOrderWithWallet, payosLink = createOrLoadPayOSLink,
  syncPayos = syncPaymentStatusFromPayOS, verifyCancellation = verifyUnpaidPayOSCancellation, cancelUnpaid = cancelOrder,
  publishOrder = publishSupplierOrderLog,
  publishTicketOrder = sendSupplierTicketOrderNotice,
  registerTicketOrder = registerSupplierTicketOrderOrigin,
} = {}) {
  const ticketFlights = new Map(), paymentFlights = new Map(), orderTurns = new Map(), admissionTurns = new Map();
  let initialized = false;
  function initialize() {
    if (initialized) return;
    database.exec(`CREATE TABLE IF NOT EXISTS supplier_autobuy_payment_methods (
      order_code TEXT PRIMARY KEY, method TEXT NOT NULL CHECK(method IN ('PAYOS','WALLET')), created_at TEXT NOT NULL
    ); CREATE TABLE IF NOT EXISTS supplier_autobuy_ticket_creates (
      ticket_id INTEGER PRIMARY KEY, attempted INTEGER NOT NULL DEFAULT 0
    ); CREATE TABLE IF NOT EXISTS supplier_autobuy_order_notices (
      order_code TEXT PRIMARY KEY, attempted_at TEXT NOT NULL
    );`);
    initialized = true;
  }
  async function notifyCreated(client, code) {
    const order = readOrder(code);
    if (!order || order.fulfillment_mode !== 'SUPPLIER') return;
    // Customer receipt has its own durable/recoverable state, independent of
    // staff logging. Retrying a confirmation repairs the same existing order.
    await publishTicketOrder({ client, orderCode: code, guildId: order.guild_id, envFile: process.env.ENV_FILE }).catch(() => {});
    if (order.order_log_message_id) return;
    // Claim before sending. Unknown Discord outcomes never cause a second post;
    // the normal staff repair flow can recreate a missing processing card.
    const claim = database.prepare('INSERT INTO supplier_autobuy_order_notices VALUES (?,?) ON CONFLICT(order_code) DO NOTHING')
      .run(code, new Date().toISOString());
    if (!claim.changes) return;
    await publishOrder(client, order).catch(() => {});
  }
  const service = async () => typeof engine === 'function' ? engine() : engine;
  function serialize(turns, key, operation) {
    const previous = turns.get(key) || Promise.resolve();
    const task = previous.then(operation);
    const settled = task.then(() => {}, () => {});
    turns.set(key, settled);
    void settled.then(() => { if (turns.get(key) === settled) turns.delete(key); });
    return task;
  }
  function ownedPaymentIntent(guildId, customerId, orderCode, provider) {
    const intent = database.prepare('SELECT * FROM supplier_autobuy_intents WHERE order_code=? AND guild_id=? AND customer_id=?')
      .get(orderCode, guildId, customerId);
    if (!intent || !providers.has(intent.provider) || supplierProviderForProductKey(intent.product_key) !== intent.provider) deny('ORDER_NOT_FOUND');
    checkedProvider(provider, intent);
    return intent;
  }
  function paymentIdentity(order, intent) {
    return [...immutableOrderFields.map(field => order[field]), ...immutableIntentFields.map(field => intent[field])];
  }
  function admissionKey(guildId, customerId, orderCode, provider) {
    const intent = ownedPaymentIntent(guildId, customerId, orderCode, provider);
    return `${guildId}:${intent.provider}:${intent.product_key}`;
  }
  function paidMetadata(order, requestedMethod, provider, status = order.status) {
    const saved = database.prepare('SELECT method FROM supplier_autobuy_payment_methods WHERE order_code=?').get(order.order_code);
    return paidPaymentMetadata(order, saved?.method || requestedMethod, provider, status);
  }
  function guard(guildId, customerId, newSale = true, provider) {
    checkedProvider(provider);
    if (guildId !== STORE_ONE_GUILD_ID || !snowflake(customerId)) deny('AUTOBUY_DISABLED');
    if (newSale && !enabled(provider, guildId)) deny('AUTOBUY_DISABLED');
    if (Number(customerFlag(guildId, customerId)?.is_blacklisted) === 1 || ticketMute(guildId, customerId)?.is_ticket_muted) deny('CUSTOMER_RESTRICTED');
    initialize();
  }
  function privateChannel(channel, customerId) {
    return channel?.type === ChannelType.GuildText && channel.guildId === STORE_ONE_GUILD_ID
      && channel.permissionOverwrites?.cache?.get(STORE_ONE_GUILD_ID)?.deny?.has(PermissionFlagsBits.ViewChannel)
      && channel.permissionOverwrites?.cache?.get(customerId)?.allow?.has(PermissionFlagsBits.ViewChannel);
  }
  // A Telegram chat is the private conversation, so its order needs a ticket
  // record for the ledger but no Discord channel or server membership.
  function telegramTicket(client, guildId, customerId, quoteId, contact) {
    const settings = guildConfig(guildId);
    if (!settings?.order_log_channel_id) deny('TICKET_NOT_CONFIGURED');
    if (!snowflake(client?.user?.id)) deny('GUILD_UNAVAILABLE');
    const channelId = telegramTicketChannel(quoteId);
    const ticket = database.transaction(() => database.prepare('SELECT * FROM tickets WHERE channel_id=? AND guild_id=? AND customer_id=?')
      .get(channelId, guildId, customerId) || insertTicket({ guildId, customerId, channelId, openedById: customerId, ticketType: 'ORDER',
      supportSource: 'TELEGRAM_AUTOBUY', ticketSubject: contact ? String(contact).slice(0, 100) : null, clientRequestId: `autobuy-ticket:${quoteId}` })).immediate();
    return { ticket, settings, historyAfterMessageId: null };
  }
  async function ensureTicket(client, guildId, customerId, quoteId) {
    const key = `${guildId}:${customerId}`;
    if (ticketFlights.has(key)) return ticketFlights.get(key);
    const task = Promise.resolve().then(async () => {
      const settings = guildConfig(guildId);
      if (!settings?.ticket_category_id || !settings?.order_log_channel_id) deny('TICKET_NOT_CONFIGURED');
      const guild = await client?.guilds.fetch(guildId).catch(() => null);
      if (!guild || guild.id !== guildId || !snowflake(client.user?.id)) deny('GUILD_UNAVAILABLE');
      const member = await guild.members.fetch({ user: customerId, force: true }).catch(() => null);
      if (!member) deny('MEMBER_UNAVAILABLE');
      const ticket = database.transaction(() => findOpenTicket(guildId, customerId, 'ORDER') || insertTicket({
        guildId, customerId, channelId: `autobuy-pending-${customerId}`, openedById: customerId,
        ticketType: 'ORDER', supportSource: 'DISCORD_AUTOBUY', clientRequestId: `autobuy-ticket:${quoteId}`,
      })).immediate();
      if (/^\d{17,20}$/.test(String(ticket.channel_id))) {
        const channel = await guild.channels.fetch(ticket.channel_id, { force: true }).catch(() => null);
        if (!privateChannel(channel, customerId)) deny('TICKET_ACCESS_UNVERIFIED');
        return { ticket, guild, settings, historyAfterMessageId: snowflake(channel.lastMessageId) ? channel.lastMessageId : null };
      }
      if (ticket.channel_id !== `autobuy-pending-${customerId}`) deny('TICKET_SETUP_PENDING');
      const inventory = await guild.channels.fetch();
      const parent = inventory.get(settings.ticket_category_id);
      if (parent?.type !== ChannelType.GuildCategory) deny('TICKET_NOT_CONFIGURED');
      const topic = `Cenar AutoBuy · customer:${customerId} · ticket:${ticket.id}`;
      const matches = [...inventory.values()].filter(channel => channel.type === ChannelType.GuildText && channel.topic === topic);
      if (matches.length > 1) deny('TICKET_SETUP_AMBIGUOUS');
      let channel = matches[0];
      if (channel && (!privateChannel(channel, customerId) || channel.parentId !== parent.id)) deny('TICKET_ACCESS_UNVERIFIED');
      if (!channel) {
        const attempt = database.prepare('SELECT attempted FROM supplier_autobuy_ticket_creates WHERE ticket_id=?').get(ticket.id);
        if (attempt?.attempted) deny('TICKET_CREATION_UNCERTAIN');
        const overwrites = [
          { id: guildId, deny: [PermissionFlagsBits.ViewChannel] },
          { id: customerId, allow: TICKET_MEMBER_PERMISSIONS },
          { id: client.user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles, PermissionFlagsBits.EmbedLinks, PermissionFlagsBits.ManageChannels] },
        ];
        if (snowflake(settings.support_role_id)) overwrites.push({ id: settings.support_role_id, allow: TICKET_MEMBER_PERMISSIONS });
        const createClaim = database.prepare('INSERT INTO supplier_autobuy_ticket_creates (ticket_id,attempted) VALUES (?,1) ON CONFLICT(ticket_id) DO NOTHING').run(ticket.id);
        if (!createClaim.changes) deny('TICKET_CREATION_UNCERTAIN');
        try {
          channel = await guild.channels.create({ name: `autobuy-${ticket.ticket_code.toLowerCase()}`, type: ChannelType.GuildText,
            parent: parent.id, topic, permissionOverwrites: overwrites, reason: 'Customer confirmed an AutoBuy quote' });
        } catch { deny('TICKET_CREATION_UNCERTAIN'); }
        if (!privateChannel(channel, customerId)) deny('TICKET_ACCESS_UNVERIFIED');
      }
      const saved = database.prepare('UPDATE tickets SET channel_id=? WHERE id=? AND channel_id=?').run(channel.id, ticket.id, ticket.channel_id);
      if (saved.changes !== 1) deny('TICKET_SETUP_PENDING');
      return { ticket: { ...ticket, channel_id: channel.id }, guild, settings,
        historyAfterMessageId: snowflake(channel.lastMessageId) ? channel.lastMessageId : null };
    }).finally(() => ticketFlights.delete(key));
    ticketFlights.set(key, task);
    return task;
  }
  async function confirm({ client, guildId, customerId, quoteId, provider, contact }) {
    guard(guildId, customerId, true, provider);
    const orders = await service();
    const quote = await orders.getSupplierQuoteForCustomer({ guildId, customerId, quoteId, ...providerScope(provider) });
    provider = checkedProvider(provider, quote);
    guard(guildId, customerId, true, provider);
    if (quote?.orderCode) {
      const owned = await orders.getSupplierOrderForCustomer({ guildId, customerId, orderCode: quote.orderCode, ...providerScope(provider) });
      checkedProvider(provider, owned);
      await notifyCreated(client, quote.orderCode);
      return status({ guildId, customerId, orderCode: quote.orderCode, provider });
    }
    const { ticket, settings, historyAfterMessageId } = isTelegramCustomer(customerId)
      ? telegramTicket(client, guildId, customerId, quoteId, contact) : await ensureTicket(client, guildId, customerId, quoteId);
    guard(guildId, customerId, true, provider);
    const confirmed = await orders.confirmSupplierCheckout({ guildId, customerId, quoteId, ticketId: ticket.id,
      ticketChannelId: ticket.channel_id, orderLogChannelId: settings.order_log_channel_id, createdById: client.user.id, ...providerScope(provider) });
    checkedProvider(provider, confirmed);
    if (confirmed.reused === false && historyAfterMessageId) {
      try {
        registerTicketOrder({ guildId, customerId, orderCode: confirmed.orderCode, ticketId: ticket.id,
          channelId: ticket.channel_id, provider: confirmed.provider ?? provider, historyAfterMessageId, envFile: process.env.ENV_FILE });
      } catch { /* Missing origin metadata keeps the conservative full-history repair. */ }
    }
    await notifyCreated(client, confirmed.orderCode);
    if (confirmed.reused) return status({ guildId, customerId, orderCode: confirmed.orderCode, provider });
    return { ...confirmed, ticketChannelId: ticket.channel_id };
  }
  async function payment({ client, guildId, customerId, orderCode, method, provider }) {
    guard(guildId, customerId, true, provider);
    method = typeof method === 'string' ? method.toUpperCase() : '';
    if (!['PAYOS', 'WALLET'].includes(method)) deny('INVALID_PAYMENT_METHOD');
    const key = `${guildId}:${customerId}:${orderCode}:${provider || 'persisted'}:${method}`;
    if (paymentFlights.has(key)) return paymentFlights.get(key);
    const task = serialize(orderTurns, `${guildId}:${orderCode}`, async () => {
      const orders = await service();
      const own = await orders.getSupplierOrderForCustomer({ guildId, customerId, orderCode, ...providerScope(provider) });
      const resolvedProvider = checkedProvider(provider, own);
      guard(guildId, customerId, true, resolvedProvider);
      let order = readOrder(orderCode);
      if (!own || !order || order.guild_id !== guildId || order.customer_id !== customerId || order.fulfillment_mode !== 'SUPPLIER') deny('ORDER_NOT_FOUND');
      if (order.payment_status === 'PAID') return paidMetadata(order, method, resolvedProvider, own.status || order.status);
      if (order.status !== 'PENDING_PAYMENT' || order.payment_status !== 'UNPAID') deny('ORDER_NOT_PAYABLE');
      let walletDebited = false, admittedIdentity;
      order = await serialize(admissionTurns, admissionKey(guildId, customerId, orderCode, resolvedProvider), async () => {
        // Claims are stock reservations. Serialize only same-source/SKU admission
        // through preflight and atomic wallet debit, then release before any
        // invoice network request or paid supplier fulfillment can stall.
        guard(guildId, customerId, true, resolvedProvider);
        order = readOrder(orderCode);
        if (!order || order.guild_id !== guildId || order.customer_id !== customerId || order.fulfillment_mode !== 'SUPPLIER') deny('ORDER_NOT_FOUND');
        if (order.payment_status === 'PAID') return order;
        if (order.status !== 'PENDING_PAYMENT' || order.payment_status !== 'UNPAID') deny('ORDER_NOT_PAYABLE');
        const insertedChoice = database.transaction(() => {
          const current = readOrder(orderCode);
          if (current.payment_status === 'PAID') return false;
          const chosen = database.prepare('SELECT method FROM supplier_autobuy_payment_methods WHERE order_code=?').get(orderCode);
          if (chosen && chosen.method !== method) deny('PAYMENT_METHOD_LOCKED');
          return database.prepare('INSERT INTO supplier_autobuy_payment_methods (order_code,method,created_at) VALUES (?,?,?) ON CONFLICT(order_code) DO NOTHING')
            .run(orderCode, method, new Date().toISOString()).changes === 1;
        }).immediate();
        order = readOrder(orderCode);
        if (order.payment_status === 'PAID') return order;
        try {
          await orders.validateSupplierOrderForPayment({ guildId, customerId, orderCode, ...providerScope(resolvedProvider) });
          guard(guildId, customerId, true, resolvedProvider);
          order = readOrder(orderCode);
          if (!order || order.guild_id !== guildId || order.customer_id !== customerId || order.fulfillment_mode !== 'SUPPLIER') deny('ORDER_NOT_FOUND');
          if (order.payment_status === 'PAID') return order;
          if (order.status !== 'PENDING_PAYMENT' || order.payment_status !== 'UNPAID') deny('ORDER_NOT_PAYABLE');
        }
        catch (error) {
          // No invoice/debit was attempted by this new method claim. A previous
          // uncertain PayOS claim is retained so another method cannot race it.
          if (insertedChoice) database.prepare(`DELETE FROM supplier_autobuy_payment_methods WHERE order_code=?
            AND EXISTS (SELECT 1 FROM orders WHERE order_code=? AND payment_status='UNPAID' AND payment_link_id IS NULL)`).run(orderCode, orderCode);
          throw error;
        }
        if (method === 'WALLET') {
          try { order = debitWallet({ orderCode, guildId, customerId, amount: order.total_amount }).order; walletDebited = true; }
          catch (error) {
            if (error?.code === 'INSUFFICIENT_BALANCE') database.prepare(`DELETE FROM supplier_autobuy_payment_methods
              WHERE order_code=? AND method='WALLET' AND EXISTS (SELECT 1 FROM orders WHERE order_code=? AND payment_status='UNPAID')`).run(orderCode, orderCode);
            throw error;
          }
        }
        if (method === 'PAYOS') admittedIdentity = paymentIdentity(order, ownedPaymentIntent(guildId, customerId, orderCode, resolvedProvider));
        return order;
      });
      if (method === 'WALLET' && walletDebited) {
        // Paid state and the intent are already durable. Do not make the buyer
        // wait for the shared source/DM worker; retries recover this same order.
        // A failure remains worker-owned and must never expose source errors.
        void Promise.resolve().then(() => orders.fulfillSupplierOrder(client, orderCode)).catch(() => {});
        return paidMetadata(order, method, resolvedProvider);
      }
      if (order.payment_status === 'PAID') return paidMetadata(order, method, resolvedProvider);
      const linked = await payosLink(order);
      if (!linked || linked.order_code !== orderCode || linked.guild_id !== guildId || linked.customer_id !== customerId
        || linked.fulfillment_mode !== 'SUPPLIER') deny('ORDER_NOT_FOUND');
      if (!validAmount(linked.total_amount)) deny('INVALID_AMOUNT');
      // Invoice creation is external: a cancellation, payment or staff edit can
      // commit while it is pending. The returned DTO cannot authorize stale QR
      // controls or override the owned order/intent now stored in the database.
      const latestOwned = await orders.getSupplierOrderForCustomer({ guildId, customerId, orderCode, ...providerScope(resolvedProvider) });
      checkedProvider(resolvedProvider, latestOwned);
      const fresh = readOrder(orderCode);
      if (!fresh || fresh.guild_id !== guildId || fresh.customer_id !== customerId || fresh.fulfillment_mode !== 'SUPPLIER') deny('ORDER_NOT_FOUND');
      const currentIdentity = paymentIdentity(fresh, ownedPaymentIntent(guildId, customerId, orderCode, resolvedProvider));
      if (!admittedIdentity || currentIdentity.some((value, index) => value !== admittedIdentity[index])
        || linked.total_amount !== fresh.total_amount
        || (order.payment_link_id && fresh.payment_link_id !== order.payment_link_id)
        || (fresh.payment_link_id && linked.payment_link_id !== fresh.payment_link_id)) deny('ORDER_CHANGED');
      if (['CANCELLED', 'REFUNDED'].includes(fresh.status) || ['CANCELLED', 'REFUNDED'].includes(fresh.payment_status)) deny('ORDER_NOT_PAYABLE');
      if (fresh.payment_status === 'PAID') return paidMetadata(fresh, method, resolvedProvider);
      if (fresh.status !== 'PENDING_PAYMENT' || fresh.payment_status !== 'UNPAID') deny('ORDER_NOT_PAYABLE');
      return privatePaymentMetadata(linked, resolvedProvider);
    }).finally(() => paymentFlights.delete(key));
    paymentFlights.set(key, task);
    return task;
  }
  async function status({ client, guildId, customerId, orderCode, provider }) {
    guard(guildId, customerId, false, provider);
    const orders = await service();
    const first = await orders.getSupplierOrderForCustomer({ guildId, customerId, orderCode, ...providerScope(provider) });
    provider = checkedProvider(provider, first);
    const current = readOrder(orderCode);
    if (client && current?.status === 'PENDING_PAYMENT' && current.payment_link_id) {
      const sync = await syncPayos({ client, orderCode }).catch(() => null);
      if (sync?.needsReview) deny('PAYMENT_RECONCILIATION_REQUIRED');
    }
    const owned = await orders.getSupplierOrderForCustomer({ guildId, customerId, orderCode, ...providerScope(provider) });
    checkedProvider(provider, owned);
    const fresh = readOrder(orderCode);
    if (!fresh || fresh.guild_id !== guildId || fresh.customer_id !== customerId || fresh.fulfillment_mode !== 'SUPPLIER') deny('ORDER_NOT_FOUND');
    const chosen = database.prepare('SELECT method FROM supplier_autobuy_payment_methods WHERE order_code=?').get(orderCode);
    // Recover only the customer's already-created invoice. This path never
    // creates a link, debits a wallet, or reads the supplier to buy anything.
    if (fresh.status === 'PENDING_PAYMENT' && Number(fresh.amount_paid) > 0) deny('PAYMENT_RECONCILIATION_REQUIRED');
    const payment = fresh.status === 'PENDING_PAYMENT' && fresh.payment_status === 'UNPAID'
      && chosen?.method === 'PAYOS' && fresh.payment_link_id ? privatePaymentMetadata(fresh, provider) : null;
    const selectedMethod = chosen?.method || (fresh.payment_link_id ? 'PAYOS' : null);
    const result = { ...owned, ...(selectedMethod ? { selectedMethod } : {}), ...(payment ? { payment } : {}) };
    if (snowflake(fresh.ticket_channel_id) && database.prepare("SELECT 1 FROM tickets WHERE id=? AND guild_id=? AND customer_id=? AND channel_id=? AND status='OPEN'")
      .get(fresh.ticket_id, guildId, customerId, fresh.ticket_channel_id)) result.ticketChannelId = fresh.ticket_channel_id;
    if (!result.ticketChannelId) {
      const help = guildConfig(guildId)?.ticket_panel_channel_id;
      if (snowflake(help)) result.helpChannelId = help;
    }
    return result;
  }
  // Same queue as QR issuance and wallet debit. Local cancellation is only
  // allowed before a method claim or after a verified zero-receipt void.
  async function cancel({ client, guildId, customerId, orderCode, provider }) {
    guard(guildId, customerId, false, provider);
    if (!providers.has(provider)) deny('PROVIDER_MISMATCH');
    return serialize(orderTurns, `${guildId}:${orderCode}`, async () => {
      const args = { guildId, customerId, orderCode, provider };
      const orders = await service();
      const owned = await orders.getSupplierOrderForCustomer(args);
      checkedProvider(provider, owned);
      const reason = 'Khách xác nhận hủy đơn AutoBuy chưa thanh toán';
      const snapshot = () => {
        const order = readOrder(orderCode);
        const intent = ownedPaymentIntent(guildId, customerId, orderCode, provider);
        if (!order || order.customer_id !== customerId || order.guild_id !== guildId || order.fulfillment_mode !== 'SUPPLIER') deny('ORDER_NOT_FOUND');
        if (order.status === 'CANCELLED') return null;
        if (order.status !== 'PENDING_PAYMENT' || order.payment_status !== 'UNPAID' || !canCancelUnpaidOrder(order)
          || intent.status !== 'PENDING' || intent.attempts !== 0 || intent.lease_token || intent.encrypted_payload
          || intent.supplier_order_code || intent.sale_amount !== order.total_amount) deny('ORDER_NOT_PAYABLE');
        const method = database.prepare('SELECT method FROM supplier_autobuy_payment_methods WHERE order_code=?').get(orderCode)?.method;
        if ((method || order.payment_link_id || order.payment_checkout_url || order.payment_qr_code || order.payment_qr_text)
          && (method !== 'PAYOS' || !order.payment_link_id)) deny('PAYMENT_RECONCILIATION_REQUIRED');
        return { order, identity: [...paymentIdentity(order, intent), method, order.payment_link_id, order.payment_provider] };
      };
      const initial = snapshot();
      if (!initial) return status(args);
      if (initial.order.payment_link_id) {
        try { await verifyCancellation(initial.order, reason); }
        catch {
          await syncPayos({ client, orderCode }).catch(() => null);
          const latest = readOrder(orderCode);
          if (latest?.payment_status === 'PAID' || latest?.status === 'CANCELLED') return status(args);
          deny('PAYMENT_RECONCILIATION_REQUIRED');
        }
      }
      const current = snapshot();
      if (!current) return status(args);
      if (current.identity.some((v, i) => v !== initial.identity[i])) deny('ORDER_CHANGED');
      const updated = cancelUnpaid(orderCode, reason, { actorId: customerId, expectedOrder: initial.order });
      if (!updated) deny('ORDER_CHANGED');
      const guild = client?.guilds?.cache?.get(guildId);
      if (guild && updated.order_log_message_id) {
        try { await (await import('./notificationService.js')).updateOrderLogMessage(guild, updated); }
        catch { /* Cancellation is durable. Never replay it for a presentation failure. */ }
      }
      return status(args);
    });
  }
  return { confirm, payment, status, cancel };
}
const singleton = createSupplierAutobuyCheckout();
export const confirmSupplierCheckoutWithTicket = args => singleton.confirm(args);
export const cancelSupplierCheckout = args => singleton.cancel(args);
export const createSupplierPayment = args => singleton.payment(args);
export const getSupplierCheckoutStatus = args => singleton.status(args);
