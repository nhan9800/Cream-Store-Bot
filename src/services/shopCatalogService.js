import { db } from '../database/db.js';
import { isGeminiSalePaused } from '../config/geminiProAntigravity202611.js';
import { getPriceBoardProducts, priceBoardFacts } from './autoSetupPriceBoardService.js';
import { isCatalogProductPaused } from './productCatalogService.js';
import { readWebCatalog } from './webCatalog.js';

/** What the website and the Discord price board publish. Every storefront reads this list, so a price is only ever set once. */
export function readPublishedProducts(columns) {
  return getPriceBoardProducts(readWebCatalog(db, columns)).filter(product => !isCatalogProductPaused(product));
}

// Twin of the website's publicCatalog filter: old Decor packages stay for historical orders only.
const isLegacyDecor = product => /^(?:discord[-_\s]+)?decor$/i.test(String(product.service_type || '').trim())
  || /^decor-/i.test(product.product_key || '') || /^(?:discord\s+decor|decor\s+discord)\b/i.test(product.name || '');
const CATEGORY = { service: 'Dịch vụ', ai: 'AI & công cụ', game: 'Game', netflix: 'Giải trí', streaming: 'Giải trí', youtube: 'Giải trí', spotify: 'Giải trí' };

/** The price list for Telegram. Buying continues on the website, which owns sign-in, eligibility and terms. */
export function listShopProducts({ websiteUrl = null } = {}) {
  return readPublishedProducts()
    .filter(product => !isLegacyDecor(product) && !isGeminiSalePaused(product) && Number.isSafeInteger(product.price) && product.price > 0)
    .map(product => ({
      productKey: `shop:${product.id}`, name: product.name, unitPriceVnd: product.price,
      originalPriceVnd: product.original_price > product.price ? product.original_price : null,
      category: CATEGORY[String(product.service_type || '').toLowerCase()] ?? 'Tiện ích',
      ...priceBoardFacts(product), description: product.description || null, onWebsite: true,
      url: websiteUrl ? new URL(`/products/${product.id}`, websiteUrl).href : null,
    }));
}
