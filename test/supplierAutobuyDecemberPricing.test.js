import { readFileSync } from 'node:fs';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/database/db.js', () => ({ db: {} }));
vi.mock('../src/config.js', () => ({ config: {} }));
import { createSupplierAutobuyCatalog, priceSupplierProduct, watchSupplierPricing } from '../src/services/supplierAutobuyCatalogService.js';

const load = path => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const day = 86_400_000;
const source = (row, priceVnd = 1000) => ({
  productKey: row.productKey, name: row.expectedName, delivery: row.deliveryMode, priceVnd, stock: 3, locked: false,
});
afterEach(() => vi.useRealTimers());

describe.each([
  ['cdkvietnam', 'cdkVietnamAutobuy', 'cdk-20261114'],
  ['dopermind', 'supplierAutobuy', 'dopermind-20261115'],
])('%s December reference review', (provider, file, previous) => {
  const policy = load('../src/data/' + file + 'PricingPolicy.json');
  const historical = load('./fixtures/pricing-' + previous + '.json');
  const nowMs = Date.parse(policy.checkedAt);
  const approved = policy.products.filter(row => row.enabled);

  it('keeps excluded SKUs off, requires exact identities and documents every reviewed exception', () => {
    expect(policy.products.map(p => p.productKey)).toEqual(historical.products.map(p => p.productKey));
    expect(policy.pricingDefaults).toEqual(historical.pricingDefaults);
    expect(policy.referenceMaxAgeDays).toBe(30);
    for (const old of historical.products) {
      const row = policy.products.find(p => p.productKey === old.productKey);
      if (!old.enabled) expect(row).toEqual(old);
      if (old.productKey === 'cdkvietnam:6') {
        expect(row.enabled).toBe(false);
        expect(priceSupplierProduct(source(row), row, policy, { nowMs }).ok).toBe(false);
        continue;
      }
      if (old.productKey === 'cdkvietnam:15') {
        expect(row.expectedName).toBe('Nâng cấp Gemini Ultra (20x) 1 tháng BH Gói');
        expect(priceSupplierProduct(source(old), row, policy, { nowMs }).reason).toBe('SOURCE_CHANGED');
      } else expect(row.expectedName).toBe(old.expectedName);
      for (const key of ['enabled', 'deliveryMode', 'termLabel', 'warrantyLabel', 'accountForm', 'durationMonths', 'durationDays']) {
        expect(row[key]).toBe(old[key]);
      }
    }
  });

  it('matches the dated benchmark, rejects stale quotes and never accepts unsafe overrides', () => {
    for (const row of approved) {
      const r = policy.references[row.referenceId];
      const rate = { USD: policy.fx.vndPerUsd, EUR: policy.fx.vndPerEur, VND: 1 }[r.currency];
      const cap = Math.floor(Math.round(r.price * 100) * Math.round(rate * 100) * r.quantity / (10000 * r.divisor));
      expect(row.referenceCapVnd).toBe(Math.min(cap, r.localVnd ?? Infinity));
      expect(r.referenceCapVnd).toBe(row.referenceCapVnd);
      const sample = source(row);
      const price = priceSupplierProduct(sample, row, policy, { nowMs });
      if (price.ok) {
        expect(price.priceVnd).toBeLessThan(r.referenceCapVnd);
        expect(price.netProfitVnd).toBeGreaterThanOrEqual(20000);
        expect(price.netProfitVnd).toBe(price.priceVnd - price.unitCostVnd - price.reserveVnd - price.feeReserveVnd);
      } else expect(price.reason).toBe('NO_PROFITABLE_PRICE');
      expect(priceSupplierProduct(sample, row, policy, { nowMs, override: { price_vnd: r.referenceCapVnd } }).ok).toBe(false);
      expect(priceSupplierProduct(sample, row, policy, { nowMs, override: { price_vnd: 1000 } }).ok).toBe(false);
      expect(priceSupplierProduct(sample, { ...row, referenceCapVnd: r.referenceCapVnd + 1 }, policy, { nowMs }).ok).toBe(false);
      expect(priceSupplierProduct(sample, row, policy, { nowMs: nowMs + 30 * day }).reason).toBe('REFERENCE_STALE');
    }
  });

  it('warns once per transition and expires cached offers without any supplier or database read', async () => {
    vi.useFakeTimers();
    let time = nowMs;
    const database = new Database(':memory:');
    const getStock = vi.fn(async () => approved.map(row => source(row)));
    const catalog = createSupplierAutobuyCatalog({ database, enabled: () => true, policy, now: () => time, clientFactory: () => ({ getStock }) });
    const result = await catalog.getOffers();
    expect(result.offers.length).toBeGreaterThan(0);
    expect(catalog.getHealth().pricingStatus).toBe('READY');
    database.close();
    const warn = vi.fn();
    const stop = watchSupplierPricing(provider, catalog.getHealth, warn);
    time += 23 * day;
    vi.advanceTimersByTime(2 * 3600000);
    expect(catalog.getHealth().pricingStatus).toBe('EXPIRING');
    expect(warn).toHaveBeenCalledTimes(1);
    time += 7 * day;
    vi.advanceTimersByTime(2 * 3600000);
    expect(catalog.getHealth()).toMatchObject({ pricingStatus: 'NO_OFFERS', nextReferenceExpiry: null, availableCount: 0 });
    expect(warn).toHaveBeenCalledTimes(2);
    expect(getStock).toHaveBeenCalledOnce();
    stop();
  });
});
