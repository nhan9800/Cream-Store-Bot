import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { priceSupplierProduct } from '../src/services/supplierAutobuyCatalogService.js';

vi.mock('../src/database/db.js', () => ({ db: {} }));
vi.mock('../src/config.js', () => ({ config: {} }));
const policy = name => JSON.parse(readFileSync(new URL('../src/data/' + name + '.json', import.meta.url), 'utf8'));
const dop = policy('supplierAutobuyPricingPolicy');
const cdk = policy('cdkVietnamAutobuyPricingPolicy');
const nowMs = Date.parse(dop.references.wink_vip_month.checkedAt) + 60000;

it.each(['Wink Vip 30 Ngày (BHF)', 'Grok Super CDK 1T (BHF)'])('holds %s if the fee-adjusted price reaches the ceiling', name => {
  const rule = dop.products.find(row => row.expectedName === name);
  const { feeReserveBps, roundToVnd } = dop.pricingDefaults;
  const limit = Math.floor((rule.referenceCapVnd - 1) / roundToVnd) * roundToVnd;
  const maxCost = limit - Math.ceil(limit * feeReserveBps / 10000) - rule.markupVnd - rule.reserveVnd;
  const quote = changes => priceSupplierProduct({ productKey: rule.productKey, name, priceVnd: maxCost, ...changes }, rule, dop, { nowMs });
  const result = quote({});
  expect(result.priceVnd).toBe(limit);
  expect(result.netProfitVnd).toBeGreaterThanOrEqual(rule.markupVnd);
  expect(quote({ priceVnd: maxCost + 1 }).reason).toBe('NO_PROFITABLE_PRICE');
  expect(quote({ name: name + ' Plus' }).reason).toBe('SOURCE_CHANGED');
  expect(quote({ locked: true }).reason).toBe('SOURCE_LOCKED');
});

it('does not infer supplier activation from separately stocked Gemini plans', () => {
  for (const manifest of [cdk, dop]) {
    expect(new Set(manifest.products.map(p => p.productKey)).size).toBe(manifest.products.length);
    const held = manifest.products.filter(row => row.reviewNote && /Gemini (?:Pro )?5TB/i.test(row.expectedName));
    expect(held.length).toBeGreaterThan(0);
    for (const row of held) {
      expect(row.enabled).toBe(false);
      expect(priceSupplierProduct({ productKey: row.productKey, name: row.expectedName, priceVnd: 1000 },
        row, manifest, { nowMs })).toEqual({ ok: false, reason: row.reason });
    }
  }
  expect(priceSupplierProduct({}, undefined, cdk, { nowMs }).reason).toBe('NOT_REVIEWED');
});
