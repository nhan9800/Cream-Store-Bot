import { db } from '../database/db.js';
import { config } from '../config.js';
import { STORE_ONE_GUILD_ID } from '../utils/locale.js';
import { listShopProducts } from '../services/shopCatalogService.js';
import { acknowledgeSupplierDeliveryRetrieval, getSupplierDeliveryForCustomer, getSupplierOrderForCustomer, handOverTelegramOrder,
  prepareSupplierCheckout } from '../services/supplierAutobuyOrderService.js';
import { cancelSupplierCheckout, confirmSupplierCheckoutWithTicket, createSupplierPayment, getSupplierCheckoutStatus, privatePaymentMetadata } from '../services/supplierAutobuyCheckoutService.js';
import { closeTicketIfOpen, createTicket } from '../services/ticketService.js';
import { createTelegramPackOrders } from '../services/telegramPackOrderService.js';
import { noelPack } from '../services/noelOffers.js';
import { cancelOrder, createOrder, getOrderByCode, markOrderCompleted, reviewOrderWarranty, saveDelivery, saveOrderLogMessage, setOrderStatus } from '../services/orderService.js';
import { createOrLoadPayOSLink, syncPaymentStatusFromPayOS, verifyUnpaidPayOSCancellation } from '../services/paymentService.js';
import { getCustomerFlag, getTicketMuteStatus } from '../services/blacklistService.js';
import { attachReferral } from '../services/commissionService.js';
import { getGuildConfig } from '../services/guildConfigService.js';
import { updateOrderLogMessage } from '../services/notificationService.js';
import { emitStaffLog } from '../services/staffLogService.js';
import { decrypt, encrypt } from '../utils/crypto.js';
import { formatCurrency } from '../utils/formatters.js';
import { buildOrderLogV2Update } from '../utils/embeds.js';
import { isTelegramCustomer } from '../utils/telegramCustomer.js';
import { probeTelegramTransport } from '../services/backupTelegramTransport.js';
import { createTelegramApi } from './api.js';
import { channelTarget, groupLink } from './channel.js';
import { createTelegramShop } from './shop.js';

let shop = null, state = 'OFF';
const httpsUrl = value => { try { return new URL(value).protocol === 'https:' ? value : null; } catch { return null; } };

async function publishOrder(client, order) {
  const guild = await client.guilds.fetch(order.guild_id), channel = await guild.channels.fetch(order.order_log_channel_id);
  const sent = await channel.send({ ...buildOrderLogV2Update(order), allowedMentions: { parse: [] }, nonce: `tg-${order.order_code}`, enforceNonce: true });
  saveOrderLogMessage(order.order_code, sent.id);
}
const refreshOrder = async (client, order) => updateOrderLogMessage(await client.guilds.fetch(order.guild_id), order);

/** The shop's own packs and Noel prices, on the live order book. Tests replace only the outside calls. */
export const createPackOrders = ({ products, now, ...outside }) => createTelegramPackOrders({ db, createOrder, readOrder: getOrderByCode, markOrderCompleted, saveDelivery, cancelOrder, createTicket,
  payosLink: createOrLoadPayOSLink, syncPayos: syncPaymentStatusFromPayOS, verifyCancellation: verifyUnpaidPayOSCancellation, paymentMetadata: privatePaymentMetadata,
  encrypt, decrypt, guildConfig: getGuildConfig, customerFlag: getCustomerFlag, ticketMute: getTicketMuteStatus, attachReferral, publishOrder, refreshOrder, ...(now ? { now } : {}), ...outside,
  findPack: key => (key.startsWith('noel:') ? noelPack(key, now?.()) : products().find(pack => pack.productKey === key && pack.buyInChat)) });

/** The states and the decision of a Discord warranty ticket, for buyers who have no Discord channel. */
export function createWarrantyOrders({ refreshOrder: refresh = refreshOrder, staffLog = emitStaffLog } = {}) {
  const read = (guildId, orderCode) => {
    const order = getOrderByCode(orderCode);
    if (!order || order.guild_id !== guildId || !isTelegramCustomer(order.customer_id)) throw Object.assign(new Error('ORDER_NOT_FOUND'), { code: 'ORDER_NOT_FOUND' });
    return order;
  };
  // Staff follow it on Discord. A failed post never holds up the buyer.
  const publish = (client, order, action, detail) => Promise.allSettled([refresh(client, order), staffLog(client, { guildId: order.guild_id, action, relatedOrderCode: order.order_code, detail })]);
  return {
    async openWarranty({ client, guildId, customerId, orderCode }) {
      const order = read(guildId, orderCode);
      if (order.customer_id !== customerId || order.status !== 'COMPLETED') throw Object.assign(new Error('ORDER_NOT_FOUND'), { code: 'ORDER_NOT_FOUND' });
      await publish(client, setOrderStatus(orderCode, 'WARRANTY_OPEN'), 'WARRANTY_OPEN', 'Khách Telegram báo lỗi. Xử lý bằng /baohanh trong bot Telegram.');
    },
    async decideWarranty({ client, guildId, orderCode, decision }) {
      const result = reviewOrderWarranty(db, { orderCode: read(guildId, orderCode).order_code, reviewerId: 'TELEGRAM_SHOP', decision, guildId });
      if (result.previous) await publish(client, result.order, result.outcome === 'approved' ? 'WARRANTY_APPROVED' : 'WARRANTY_REJECTED', 'Chủ shop quyết định trong bot Telegram.');
      return result;
    },
  };
}

/** Every Telegram order is in one order book, but supplier packs (sold here before 2026-12-25) keep their own engine. */
export function routeTelegramOrders(packs, supplier) {
  const byOrder = name => args => (packs.has(args.orderCode) ? packs : supplier)[name](args);
  return {
    quote: args => (/^(?:shop|noel):/.test(args.productKey) ? packs : supplier).quote(args),
    confirm: args => (packs.readQuote(args.quoteId) ? packs : supplier).confirm(args),
    readQuote: packs.readQuote,
    orders: ({ guildId, customerId, limit, offset }) => Promise.all(db.prepare('SELECT order_code AS orderCode FROM orders WHERE guild_id=? AND customer_id=? ORDER BY id DESC LIMIT ? OFFSET ?')
      .all(guildId, customerId, limit, offset).map(({ orderCode }) => byOrder('order')({ guildId, customerId, orderCode }))),
    ...Object.fromEntries(['pay', 'status', 'order', 'cancel', 'goods', 'delivered', 'handOver'].map(name => [name, byOrder(name)])),
  };
}

export function telegramShopServices(client, guildId) {
  const scoped = operation => args => operation({ client, guildId, ...args });
  // Without PayOS there is no QR to show, so the packs go back to the website button.
  const payos = Boolean(config.payosClientId && config.payosApiKey && config.payosChecksumKey);
  const products = () => listShopProducts({ websiteUrl: httpsUrl(config.storeWebsiteUrl) }).map(pack => ({ ...pack, buyInChat: pack.buyInChat && payos }));
  const orders = routeTelegramOrders(createPackOrders({ products }), {
    quote: prepareSupplierCheckout, confirm: confirmSupplierCheckoutWithTicket, pay: args => createSupplierPayment({ ...args, method: 'PAYOS' }),
    status: getSupplierCheckoutStatus, order: getSupplierOrderForCustomer, goods: getSupplierDeliveryForCustomer,
    delivered: acknowledgeSupplierDeliveryRetrieval, handOver: handOverTelegramOrder,
    async cancel(args) {
      const { provider } = await getSupplierOrderForCustomer(args);
      return cancelSupplierCheckout({ ...args, provider });
    },
  });
  return {
    // The shop's own packs only (owner request 2026-12-25). Supplier AutoBuy packs stay on Discord.
    products,
    ...Object.fromEntries(Object.entries({ ...orders, ...createWarrantyOrders() }).map(([name, operation]) => [name, name === 'readQuote' ? operation : scoped(operation)])),
    refundConfirmed: ({ orderCode, amount }) => emitStaffLog(client, { guildId, action: 'ORDER_REFUND_DETAILS', relatedOrderCode: orderCode,
      detail: `Khách Telegram xác nhận nhận hoàn ${formatCurrency(amount)}. Dùng /hoantien qr để chuyển.` }),
    closeTicket: ticketId => closeTicketIfOpen(ticketId, client.user.id),
  };
}

/** Store 1 only. Without a token the Discord bot and website run exactly as before. */
export function startTelegramShop(client, env = process.env) {
  if (shop || config.guildId !== STORE_ONE_GUILD_ID || env.ENV_FILE !== '.env') return false;
  const token = env.TELEGRAM_SHOP_BOT_TOKEN?.trim();
  if (!token) return false;
  if (token === env.TELEGRAM_BACKUP_TOKEN?.trim()) { state = 'NEEDS_OWN_TOKEN'; console.warn('[TELEGRAM-SHOP] NEEDS_OWN_TOKEN'); return false; }
  try {
    const owner = env.TELEGRAM_SHOP_OWNER_ID?.trim(), channel = env.TELEGRAM_SHOP_CHANNEL?.trim(), channelId = channelTarget(channel);
    // A typo must not quietly open the price list to everyone.
    if (channel && !channelId) throw Object.assign(new Error('INVALID_CHANNEL'), { code: 'INVALID_CHANNEL' });
    const group = env.TELEGRAM_SHOP_GROUP?.trim(), groupUrl = groupLink(group);
    // Only a button depends on the group, so a typo there must not close the shop.
    if (group && !groupUrl) console.warn('[TELEGRAM-SHOP] INVALID_GROUP');
    shop = createTelegramShop({ db, call: createTelegramApi(token), services: telegramShopServices(client, config.guildId), probe: probeTelegramTransport,
      ownerId: /^[1-9]\d{0,15}$/.test(owner || '') ? Number(owner) : null, channelId, groupUrl, websiteUrl: httpsUrl(config.storeWebsiteUrl) });
    shop.start();
    client.once?.('invalidated', () => shop?.stop());
    return true;
  } catch (error) { shop = null; state = 'INVALID_SETTINGS'; console.warn('[TELEGRAM-SHOP]', error.code || error.name); return false; }
}
/** Null until Telegram has answered, so no link can point to a bot that is off. */
export const getTelegramShopUsername = () => shop?.username() ?? null;
/** Sends a refund case to its Telegram buyer. The answer is a sentence for the staff member who opened it. */
export const sendTelegramRefund = async id => (shop ? shop.sendRefund(id) : { ok: false, message: 'Bot Telegram đang tắt nên khách chưa nhận được bảng tính. Bật lại bot rồi chạy lại lệnh này.' });
export const getTelegramShopHealth = () => shop?.health() ?? { status: state };
