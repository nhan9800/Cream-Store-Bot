import { describe, expect, it } from 'vitest';
import { getDiscordBundleQuote, getDiscordCollectibleShopPrice } from '../src/services/discordCollectiblePricing.js';


const nitro = [
  [66_000, 25_000],
  [79_000, 35_000],
  [92_000, 50_000],
  [105_000, 60_000],
  [111_000, 65_000],
  [118_000, 73_000],
  [131_000, 85_000],
  [136_000, 89_000],
  [141_000, 92_000],
  [146_000, 100_000],
  [189_000, 130_000],
];
const standard = [[79_000, 35_000], [105_000, 60_000], [131_000, 89_000],
  [141_000, 96_000], [146_000, 99_000], [189_000, 119_000]];

describe('Discord collectible pricing', () => {
  it.each(nitro)('matches exact Nitro tier %d', (original, shop) => {
    expect(getDiscordCollectibleShopPrice(original, true)).toBe(shop);
  });
  it.each(standard)('matches exact standard tier %d', (original, shop) => {
    expect(getDiscordCollectibleShopPrice(original, false)).toBe(shop);
  });
  const parts = [
    { id: '100000000000000001', discordOriginalPrice: 79_000 },
    { id: '100000000000000002', discordOriginalPrice: 131_000 },
  ];
  it('recalculates the total from supported distinct component tiers', () => {
    expect(getDiscordBundleQuote(parts, false)).toEqual({ originalPrice: 210_000, shopPrice: 124_000 });
    expect(getDiscordBundleQuote(parts, true)).toEqual({ originalPrice: 210_000, shopPrice: 120_000 });
    expect(getDiscordCollectibleShopPrice(72_000, true)).toBeNull();
    expect(getDiscordBundleQuote([parts[0], parts[0]], false)).toBeNull();
    expect(getDiscordBundleQuote([parts[0]], false)).toBeNull();
    expect(getDiscordCollectibleShopPrice(65_999, true)).toBeNull();
  });
});
