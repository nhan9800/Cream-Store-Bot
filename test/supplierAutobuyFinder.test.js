import { describe, expect, it } from 'vitest';
import { createSupplierSearches, filterSupplierOffers, parseSupplierOrderCode, parseSupplierSearch } from '../src/utils/supplierAutobuyFinder.js';

const offers = [
  { name: 'ChatGPT Pro 100', termLabel: '1 tháng', priceVnd: 300000 },
  { name: 'Spotify Pre Acc 1 Tháng', termLabel: '1 tháng', priceVnd: 59000 },
  { name: 'Spotify 12T', termLabel: '12 tháng', priceVnd: 270000 },
  { name: 'CapCut Pro', termLabel: '30 ngày', priceVnd: 65000 },
  { name: 'Đăng ký Chat GPT', termLabel: '1 tháng', priceVnd: 180000 },
];
const prices = (term, budget) => filterSupplierOffers(offers, parseSupplierSearch(term, budget)).map(o => o.priceVnd);
describe('AutoBuy finder inputs', () => {
  it('matches Vietnamese with or without accents, spacing, synonyms and duration numbers', () => {
    expect(prices('spo 1t')).toEqual([59000]);
    expect(prices('spo1m')).toEqual([59000]);
    expect(prices('gpt1t')).toEqual([180000,300000]);
    expect(prices('chatgpt 100 tháng')).toEqual([]);
    expect(prices('capcut30d')).toEqual([65000]);
    expect(prices('SPOTIFY 1 tháng')).toEqual([59000]);
    expect(prices('chat gpt')).toEqual([180000,300000]);
    expect(prices('dang ky')).toEqual([180000]);
    expect(prices('CAP CUT 30 ngay')).toEqual([65000]);
    expect(prices('10 tháng')).toEqual([]);
    expect(prices('','65k')).toEqual([59000,65000]);
    expect(prices('','1.000.000đ')).toHaveLength(5);
    expect(offers[0].priceVnd).toBe(300000);
  });
  it('does not rank missing or invalid prices as the cheapest result', () => {
    const rows = [0, undefined, -5, NaN, 59000].map(unitPriceVnd => ({ name: 'Spotify', unitPriceVnd }));
    expect(filterSupplierOffers(rows, parseSupplierSearch())).toEqual([rows[4]]);
  });
  it.each(['59k','59 K','59.000','59,000','59 000đ','59000 VND'])('accepts an inclusive cap %s', input => {
    expect(prices('Spotify',input)).toEqual([59000]);
  });
  it.each(['5.5k','1.2.000','-100','free','0','999999999999','3e5','1,200.000'])('rejects ambiguous or invalid cap %s', input => {
    expect(() => parseSupplierSearch('', input)).toThrow('INVALID_BUDGET');
  });
  it('bounds saved searches by user, guild, provider, age and total size', () => {
    let time=1;
    const sessions=createSupplierSearches(()=>time);
    const ctx={ customerId:'a',provider:'dopermind',guildId:'store' };
    const search=sessions.save(ctx,parseSupplierSearch('gpt','200k'));
    expect(sessions.get(ctx,search.id)).toEqual(search);
    for (const field of Object.keys(ctx)) expect(()=>sessions.get({...ctx,[field]:'other'},search.id)).toThrow('SEARCH_EXPIRED');
    time+=900000;
    expect(()=>sessions.get(ctx,search.id)).toThrow('SEARCH_EXPIRED');
    const first=sessions.save(ctx,search);
    for (let n=0;n<500;n++) sessions.save(ctx,search);
    expect(()=>sessions.get(ctx,first.id)).toThrow('SEARCH_EXPIRED');
  });
  it('normalizes codes without dropping leading zeroes or accepting unrelated codes', () => {
    for(const code of ['CN_012345','cn-012345','CN 012345','012345','cn012345']) expect(parseSupplierOrderCode(code)).toBe('CN_012345');
    for(const input of ['CR_123456','CN_1','XX_012345','CN_01234523:wallet','CN_012345 @here']) expect(()=>parseSupplierOrderCode(input)).toThrow('INVALID_LOOKUP');
  });
});
