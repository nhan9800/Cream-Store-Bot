import { readFileSync } from 'node:fs';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/database/db.js', () => ({ db: {} }));
vi.mock('../src/config.js', () => ({ config: {} }));
import { createSupplierAutobuyCatalog, priceSupplierProduct, watchSupplierPricing, watchSupplierStock } from '../src/services/supplierAutobuyCatalogService.js';

it('checks idle stock without a second flight, exposure of errors, or traffic on disabled sources', async () => {
  vi.useFakeTimers();
  const snapshot = {enabled:true,status:'READY',checkedAt:new Date().toISOString()};
  const refresh = vi.fn().mockRejectedValueOnce(Error('private')).mockResolvedValue({});
  const warn = vi.fn();
  const stop = watchSupplierStock('dopermind',{read:()=>snapshot,refresh,warn});
  try {
    await vi.advanceTimersByTimeAsync(15*60000);
    snapshot.checkedAt = new Date().toISOString();
    await vi.advanceTimersByTimeAsync(15*60000);
    expect(refresh).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60*60000);
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(refresh).toHaveBeenCalledWith({provider:'dopermind'});
    expect(warn.mock.calls.flat().join(' ')).not.toContain('private');
    snapshot.enabled = false;
    await vi.advanceTimersByTimeAsync(30*60000);
    expect(refresh).toHaveBeenCalledTimes(2);
  } finally {stop();vi.useRealTimers();}
});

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
  const approved = policy.products.filter(row => row.enabled);
  const nowMs = Math.max(Date.parse(policy.checkedAt),
    ...approved.map(row => Date.parse(policy.references[row.referenceId].checkedAt)));

  it('keeps excluded SKUs off, requires exact identities and documents every reviewed exception', () => {
    const previousCount = historical.products.length;
    expect(policy.products.slice(0, previousCount).map(p => p.productKey)).toEqual(historical.products.map(p => p.productKey));
    const added = policy.products.slice(previousCount);
    expect(added).toHaveLength(provider === 'cdkvietnam' ? 3 : 25);
    expect(added.filter(p => p.enabled).map(p => p.expectedName)).toEqual(
      provider === 'cdkvietnam' ? [] : ['Wink Vip 30 Ngày (BHF)']);
    for (const row of added.filter(p => !p.enabled)) {
      expect(row.reviewNote).toBeTruthy();
      expect(row.reason).toBeTruthy();
      expect(priceSupplierProduct(source(row), row, policy, { nowMs })).toEqual({ ok: false, reason: row.reason });
    }
    expect(policy.pricingDefaults).toEqual(historical.pricingDefaults);
    expect(policy.referenceMaxAgeDays).toBe(30);
    for (const old of historical.products) {
      const row = policy.products.find(p => p.productKey === old.productKey);
      if (!old.enabled) expect(row).toEqual(old);
      if (old.productKey === 'desc_5337258b-66aa-45bd-8315-7d0eea969324') {
        expect(row.enabled).toBe(false);
        expect(priceSupplierProduct(source(row), row, policy, { nowMs })).toEqual({ ok: false, reason: 'SPOTIFY_OWN_ACCOUNT_ONLY' });
        continue;
      }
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
      const expiry = Date.parse(r.checkedAt) + 30 * day;
      expect(priceSupplierProduct(sample, row, policy, { nowMs: expiry - 1 })).toEqual(price);
      expect(priceSupplierProduct(sample, row, policy, { nowMs: expiry }).reason).toBe('REFERENCE_STALE');
    }
  });

  it('shows admins product names with stock, margin and cost alerts, without raw costs or client calls', async () => {
    let time = nowMs;
    const database=new Database(':memory:');
    const getStock=vi.fn(async()=>approved.map(row=>({...source(row,time===nowMs?1000:1200),stock:0})));
    const catalog=createSupplierAutobuyCatalog({database,enabled:()=>true,policy,now:()=>time,clientFactory:()=>({getStock})});
    try {
      await catalog.getOffers();
      time+=60000;
      await catalog.getOffers();
      const alerts=catalog.alerts();
      expect(alerts.some(a=>a.changed&&a.stockout)).toBe(true);
      expect(Object.keys(alerts[0]).sort()).toEqual(['blocked','changed','name','stockout']);
      expect(getStock).toHaveBeenCalledTimes(2);
      expect(JSON.stringify(catalog.getHealth())).not.toContain(alerts[0].name);
    } finally {database.close();}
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
