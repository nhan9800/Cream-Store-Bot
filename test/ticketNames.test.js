import { describe, expect, it } from 'vitest';
import { buildTicketChannelName, isStaffNamedNitroTicket, ticketPrefixForProduct } from '../src/utils/formatters.js';

describe('order ticket names', () => {
  it.each([
    ['Discord Nitro Boost 2 Tháng (Login · Xong Trong 20–30 Phút)', 'nitro'],
    ['Discord Nitro Boost Trial 3 Tháng (Ưu Đãi Lần Đầu)', 'nitro'],
    ['Discord Server Boost 14 Boosts (3 Tháng)', 'boost-server'],
    ['Decor Discord (Acc Không Nitro) - Gói 35k', 'decor'],
    ['ChatGPT Plus Chính Chủ 1 Tháng (Thanh Toán Trực Tiếp · Full BH)', 'chatgpt'],
    ['Claude Pro Chính Chủ 1 Tháng (Full BH · Trừ Khóa Acc)', 'claude'],
    ['API Codex/Claude AI $100 Credit', 'api'],
    ['Gemini Pro 3 Tháng + 5 TB Google One (Antigravity · Full BH)', 'gemini'],
    ['Adobe Creative Cloud 1 Năm (Không AI Credits · Cấp Acc · Full BH)', 'adobe'],
    ['CapCut Pro 7 Ngày (2 Thiết Bị - Cấp Acc)', 'capcut'],
    ['Office 365 & 1 TB OneDrive (12 Tháng)', 'office'],
    ['Netflix Premium 4K · Profile Private (1 Tháng)', 'netflix'],
    ['Spotify Premium 13 Tháng (Family riêng theo quốc gia)', 'spotify'],
    ['YouTube Premium 12 Tháng (Loại 3 · Family gia hạn)', 'youtube'],
    ['Locket Gold — 1 năm', 'locket'],
    ['Gearup Booster 12 Tháng (1 Năm)', 'gearup'],
    ['ExitLag (12 tháng · Gói ghép 5 người)', 'exitlag'],
    ['<:cenar_nitro:1535618654358736926> Discord Nitro Boost 1 Tháng \\(Login\\)', 'nitro'],
    ['Setup Discord Store + Bot Custom + Hosting 3 Tháng', 'ticket'],
    [undefined, 'ticket'],
  ])('names a ticket for %s after the service', (product, prefix) => {
    expect(ticketPrefixForProduct(product)).toBe(prefix);
    expect(buildTicketChannelName('TKT_AB12CD', ticketPrefixForProduct(product))).toBe(`${prefix}-ab12cd`);
  });

  it('keeps the 2-month Gmail guide out of tickets the bot itself named after Nitro', () => {
    expect(isStaffNamedNitroTicket('nitro-ab12cd', 'TKT_AB12CD')).toBe(false);
    expect(isStaffNamedNitroTicket('boost-server-ab12cd', 'TKT_AB12CD')).toBe(false);
    expect(isStaffNamedNitroTicket('nitro-2m-khach-quen', 'TKT_AB12CD')).toBe(true);
    expect(isStaffNamedNitroTicket('ticket-ab12cd', 'TKT_AB12CD')).toBe(false);
  });
});
