import fs from 'node:fs';

/** Byte-for-byte copy of the website's src/app/noel/offers.json, so both show the same prices and dates. */
const DATA = JSON.parse(fs.readFileSync(new URL('../data/noelOffers.json', import.meta.url), 'utf8'));
const PRODUCTS = DATA.groups.flatMap(group => group.products.map(product => ({
  id: product.id, name: product.title, note: product.note ?? null,
  variants: product.variants.map((variant, index) => ({ key: `noel:${product.id}:${index}`, label: variant.label, note: variant.note ?? null, unitPriceVnd: variant.price })),
})));

/** Null outside the sale, so every Noel button and price disappears by itself. */
export function noelSale(now = Date.now()) {
  if (now < Date.parse(DATA.startsAt) || now >= Date.parse(DATA.endsAt)) return null;
  return { title: DATA.title, datesLabel: DATA.datesLabel, security: DATA.security, products: PRODUCTS };
}

/** The pack behind a Noel price. Its conditions are checked by the owner before the buyer pays. */
export function noelPack(key, now = Date.now()) {
  for (const product of noelSale(now)?.products ?? []) {
    const variant = product.variants.find(item => item.key === key);
    if (variant) return { name: `${product.name} ${variant.label} · Giá Noel`, unitPriceVnd: variant.unitPriceVnd, needsOwner: true, warrantyLabel: null,
      termLabel: [variant.label, variant.note, product.note].filter(Boolean).join(' · '), durationMonths: Number(/(\d+) tháng/.exec(variant.label)?.[1]) || null };
  }
  return null;
}
