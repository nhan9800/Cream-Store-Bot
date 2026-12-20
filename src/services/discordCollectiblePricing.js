import { NITRO_DECOR_TIERS } from '../config/nitroDecor.js';

const NITRO_SHOP_PRICES = new Map(NITRO_DECOR_TIERS);

const STANDARD_SHOP_PRICES = new Map([
  [79_000, 35_000],
  [105_000, 60_000],
  [131_000, 89_000],
  [141_000, 96_000],
  [146_000, 99_000],
  [189_000, 119_000],
]);

export function getDiscordCollectibleShopPrice(originalPrice, nitroEligible) {
  const price = Number(originalPrice);
  if (!Number.isSafeInteger(price)) return null;
  return (nitroEligible ? NITRO_SHOP_PRICES : STANDARD_SHOP_PRICES).get(price) ?? null;
}

export function getDiscordBundleQuote(components, nitroEligible) {
  if (!Array.isArray(components) || components.length < 2 || components.length > 12) return null;
  const seen = new Set();
  let originalPrice = 0;
  let shopPrice = 0;

  for (const component of components) {
    const { id, discordOriginalPrice } = component || {};
    if (typeof id !== 'string' || !/^\d{15,22}$/.test(id) || seen.has(id)) return null;
    const price = getDiscordCollectibleShopPrice(discordOriginalPrice, nitroEligible);
    if (price === null) return null;
    seen.add(id);
    originalPrice += Number(discordOriginalPrice);
    shopPrice += price;
  }

  return { originalPrice, shopPrice };
}

export function discordCollectibleUrl(skuId) {
  return `https://discord.com/shop#itemSkuId=${encodeURIComponent(String(skuId))}`;
}
