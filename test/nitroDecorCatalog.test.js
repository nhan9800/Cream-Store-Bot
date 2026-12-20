import fs from 'node:fs';
import Database from 'better-sqlite3';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => Object.assign(process.env, {
  ENV_FILE: '.env.nitro-decor-test-not-present',
  DATABASE_PATH: `./data/test-nitro-decor-${process.pid}-${Date.now()}.sqlite`,
  ENCRYPTION_KEY: 'synthetic-nitro-decor-key',
}));

import { db, initDatabase, seedProductCatalog } from '../src/database/db.js';
import { buildPriceForumEntries } from '../src/services/autoSetupPriceBoardService.js';
import { NITRO_DECOR_TIERS } from '../src/config/nitroDecor.js';

beforeAll(() => initDatabase());
afterAll(() => {
  db.close();
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(process.env.DATABASE_PATH + suffix, { force: true });
});

describe('Nitro Decor and Nameplate', () => {
  it('upgrades the seven legacy rows in place, then publishes one sorted menu with no mentions', () => {
    const database = new Database(':memory:');
    try {
      database.exec(db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='product_catalog'").get().sql);
      const insert = database.prepare("INSERT INTO product_catalog(guild_id,name,price,duration_months,service_type,emoji,product_key,is_active,sort_order) VALUES('WEB',?,?,1,'decor','icon_sparkle',?,1,1)");
      const old = [25, 35, 50, 60, 70, 79, 88];
      for (const price of old) insert.run('Decor Discord (Acc Có Nitro) - Gói ' + price + 'k', price * 1000, 'legacy-' + price);
      const rows = () => database.prepare("SELECT * FROM product_catalog WHERE is_active=1 AND name LIKE 'Decor Discord (Acc Có Nitro)%' ORDER BY original_price").all();
      seedProductCatalog(database);
      const ids = rows().map(p => p.id);
      seedProductCatalog(database);
      const products = rows();
      expect(products.map(p => p.id)).toEqual(ids);
      expect(products.map(p => [p.original_price, p.price])).toEqual(NITRO_DECOR_TIERS);
      expect(products.filter(p => p.id <= old.length).map(p => p.price)).toEqual([25000,35000,50000,60000,65000,85000,92000]);
      const entry = buildPriceForumEntries('1282637033340403754', {}, [...products].reverse()).find(e => e.key === 'decor_nitro');
      expect(entry.payloads).toHaveLength(1);
      const [payload] = entry.payloads;
      expect(payload.allowedMentions.parse).toEqual([]);
      const menu = payload.components.at(-1).toJSON().components[0];
      expect(menu.custom_id).toBe('product:select');
      expect(menu.options.map(option => Number(option.value))).toEqual(ids);
      for (const [i, [original, price]] of NITRO_DECOR_TIERS.entries()) {
        expect(menu.options[i].label).toContain(original.toLocaleString('vi-VN'));
        expect(menu.options[i].description).toContain(price.toLocaleString('vi-VN'));
      }
    } finally { database.close(); }
  });
});
