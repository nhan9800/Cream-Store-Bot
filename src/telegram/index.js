import { db } from '../database/db.js';
import { config } from '../config.js';
import { STORE_ONE_GUILD_ID } from '../utils/locale.js';
import { SUPPLIER_PROVIDERS } from '../utils/supplierProvider.js';
import { listShopProducts } from '../services/shopCatalogService.js';
import { getSupplierOffers, supplierSalesConfigured } from '../services/supplierAutobuyCatalogService.js';
import { acknowledgeSupplierDeliveryRetrieval, getSupplierDeliveryForCustomer, getSupplierOrderForCustomer, handOverTelegramOrder,
  listSupplierOrdersForCustomer, prepareSupplierCheckout } from '../services/supplierAutobuyOrderService.js';
import { cancelSupplierCheckout, confirmSupplierCheckoutWithTicket, createSupplierPayment, getSupplierCheckoutStatus } from '../services/supplierAutobuyCheckoutService.js';
import { closeTicketIfOpen } from '../services/ticketService.js';
import { probeTelegramTransport } from '../services/backupTelegramTransport.js';
import { createTelegramApi } from './api.js';
import { channelTarget, groupLink } from './channel.js';
import { createTelegramShop } from './shop.js';

let shop = null, state = 'OFF';
const httpsUrl = value => { try { return new URL(value).protocol === 'https:' ? value : null; } catch { return null; } };

export function telegramShopServices(client, guildId) {
  const scoped = operation => args => operation({ client, guildId, ...args });
  return {
    products: () => listShopProducts({ websiteUrl: httpsUrl(config.storeWebsiteUrl) }),
    async offers() {
      const sources = SUPPLIER_PROVIDERS.filter(provider => supplierSalesConfigured(process.env, guildId, provider));
      const results = await Promise.allSettled(sources.map(provider => getSupplierOffers({ provider })));
      return results.flatMap(result => (result.status === 'fulfilled' ? result.value.offers : []));
    },
    quote: scoped(prepareSupplierCheckout), confirm: scoped(confirmSupplierCheckoutWithTicket),
    pay: args => createSupplierPayment({ client, guildId, ...args, method: 'PAYOS' }),
    status: scoped(getSupplierCheckoutStatus), order: scoped(getSupplierOrderForCustomer), orders: scoped(listSupplierOrdersForCustomer),
    async cancel(args) {
      const { provider } = await getSupplierOrderForCustomer({ guildId, ...args });
      return cancelSupplierCheckout({ client, guildId, ...args, provider });
    },
    goods: scoped(getSupplierDeliveryForCustomer), delivered: scoped(acknowledgeSupplierDeliveryRetrieval), handOver: scoped(handOverTelegramOrder),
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
export const getTelegramShopHealth = () => shop?.health() ?? { status: state };
