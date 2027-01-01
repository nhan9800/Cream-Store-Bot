import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SPOTIFY_PRODUCTS } from '../src/config/spotifyIndividual.js';
import { YOUTUBE_PRODUCTS } from '../src/config/youtubePremiumPlans.js';
const mocks = vi.hoisted(() => ({ livePrice: 100000, product: {}, quote: vi.fn(), wallet: vi.fn(), createOrder: vi.fn(), pay: vi.fn(), ticket: vi.fn(), close: vi.fn(),
  qr: vi.fn(), openTicket: vi.fn(), flag: {}, ctv: false, locks: new Set() }));
vi.mock('../src/config.js', () => ({ config: { ticketOpenCooldownSeconds: 1 } }));
vi.mock('../src/database/db.js', () => ({ db: {} }));
vi.mock('../src/utils/emojiHelper.js', () => ({ createEmojiResolver: () => slot => slot, withButtonEmoji: button => button }));
vi.mock('../src/services/guildConfigService.js', () => ({ getGuildConfig: () => ({ ticket_category_id: 'category' }) }));
vi.mock('../src/services/blacklistService.js', () => ({ getCustomerFlag: () => mocks.flag, getTicketMuteStatus: () => ({ is_ticket_muted: false }) }));
vi.mock('../src/services/productCatalogService.js', () => ({ getProductById: () => mocks.product && ({ ...mocks.product }), isCatalogProductPaused: () => false, updateProduct: vi.fn(), addProduct: vi.fn(), getProductByName: vi.fn() }));
vi.mock('../src/services/shopPanelService.js', () => ({ refreshAllShopPanels: vi.fn() }));
vi.mock('../src/services/cenarHub.js', () => ({ getCenarHub: () => null }));
vi.mock('../src/services/ticketService.js', () => ({ createTicket: mocks.ticket, getOpenTicketByCustomer: mocks.openTicket, closeTicket: mocks.close }));
vi.mock('../src/services/orderService.js', () => ({ createOrder: mocks.createOrder, payOrderWithWallet: mocks.pay, saveOrderLogMessage: vi.fn() }));
vi.mock('../src/utils/embeds.js', () => ({ buildTicketWelcomeV2: () => ({ container: 'welcome', flags: 0 }), buildTicketControlComponents: () => [] }));
vi.mock('../src/services/abuseService.js', () => ({ ensureRateLimit: vi.fn() }));
vi.mock('../src/services/ctvService.js', () => ({ isCustomerCtv: () => mocks.ctv }));
vi.mock('../src/services/commissionService.js', () => ({ attachReferral: vi.fn() }));
vi.mock('../src/services/ctvOrderLogService.js', () => ({ buildCtvPriorityNotice: () => ({ content: 'ctv' }) }));
vi.mock('../src/services/walletService.js', () => ({ getWalletBalance: mocks.wallet }));
vi.mock('../src/services/paymentService.js', () => ({ sendOrRefreshPaymentQr: mocks.qr }));
vi.mock('../src/services/capcutPricingService.js', () => ({ assertCapcutPurchaseQuote: mocks.quote }));
vi.mock('../src/events/shared.js', () => ({ safeReply: (interaction, payload) => interaction.reply(payload), getTicketCategoryId: () => 'category', activeTicketCreations: mocks.locks }));
import { handleProductPurchaseFlow, handleProductSelect } from '../src/events/productHandlers.js';
import { handleCheckoutButton, startCheckout } from '../src/services/catalogCheckout.js';

const shown = payload => JSON.stringify(payload.components.map(part => part.toJSON()));
const last = fn => shown(fn.mock.lastCall[0]);
const buttons = payload => JSON.parse(shown(payload))[0].components.filter(part => part.type === 1).flatMap(row => row.components);

function interaction({ quantity = '1', userId = '1555555555555555555' } = {}) {
  const member = { permissions: { has: () => false }, roles: { cache: new Map() } };
  const channel = { id: 'created-channel', setName: vi.fn().mockResolvedValue(null), send: vi.fn().mockResolvedValue({}), delete: vi.fn() };
  return { guildId: '1282637033340403754', user: { id: userId, username: 'fixture' }, member,
    client: { user: { id: 'bot' } }, values: ['1'], fields: { getTextInputValue: () => quantity },
    guild: { roles: { everyone: { id: 'everyone' } }, members: { fetch: vi.fn().mockResolvedValue(member) },
      channels: { create: vi.fn().mockResolvedValue(channel), fetch: vi.fn().mockResolvedValue({ id: 'open' }) } },
    reply: vi.fn(), update: vi.fn(), deferReply: vi.fn(), editReply: vi.fn().mockResolvedValue({}), showModal: vi.fn().mockResolvedValue(null), channelFixture: channel };
}
const review = async (quote = '100000', options) => { // null: the form carried no price
  const user = interaction(options);
  await handleProductPurchaseFlow(user, '1', quote);
  return user;
};
const press = async (user, action) => {
  user.customId = buttons(user.editReply.mock.lastCall[0]).find(({ custom_id: id }) => id.endsWith(`:${action}`)).custom_id;
  await handleCheckoutButton(user);
  return user;
};
const untouched = () => { for (const fn of [mocks.ticket, mocks.createOrder, mocks.pay, mocks.qr]) expect(fn).not.toHaveBeenCalled(); };

beforeEach(() => {
  vi.clearAllMocks(); mocks.locks.clear(); mocks.livePrice = 100000; mocks.flag = {}; mocks.ctv = false;
  mocks.product = { id: 1, product_key: 'capcut-pro-1-thang-2-thiet-bi-cap-acc', name: 'CapCut Pro 1 Tháng',
    price: 100000, ctv_price: null, is_active: 1, service_type: 'AI', duration_months: 1, warranty_policy: 'Full 1 tháng' };
  mocks.wallet.mockReturnValue(1000000); mocks.openTicket.mockReturnValue(null); mocks.qr.mockResolvedValue({});
  mocks.ticket.mockReturnValue({ id: 99, ticket_code: 'FIXTURE', channel_id: 'created-channel' });
  mocks.createOrder.mockImplementation(input => ({ order_code: 'CN_123456', guild_id: input.guildId, customer_id: input.customerId, product_name: input.productName, quantity: input.quantity,
    total_amount: input.totalAmount, payment_status: 'UNPAID', status: 'PENDING_PAYMENT', note: input.note, duration_months: 1, warranty_text: input.warrantyText }));
  mocks.pay.mockImplementation(() => ({ order: { ...mocks.createOrder.mock.results.at(-1).value, payment_status: 'PAID', status: 'PROCESSING' } }));
  mocks.quote.mockImplementation((id, expected) => {
    if (Number(expected) !== mocks.livePrice) throw new Error(`Giá CapCut hiện tại là ${mocks.livePrice}đ; chưa tạo đơn hoặc trừ ví.`);
    return mocks.livePrice;
  });
});

describe('YouTube plan selection', () => {
  it.each(YOUTUBE_PRODUCTS)('keeps the complete tier and duration in the modal for $name', async product => {
    mocks.product = { ...product, id: 1, is_active: 1 };
    const user = interaction();
    await handleProductSelect(user);
    const modal = user.showModal.mock.calls[0][0].toJSON();
    const tier = { standard: 'Loại 1 · Tiết kiệm', priority: 'Loại 2 · Ưu tiên', renewal: 'Loại 3 · Family gia hạn' }[product.product_key.split('-')[2]];
    expect(modal.title).toBe(`YouTube · ${tier} · ${product.duration_months} tháng`);
    expect(modal.title.length).toBeLessThanOrEqual(45);
    expect(modal.custom_id).toBe('product:purchase:modal:1');
  });
});

describe('CapCut purchase quoted-price guard', () => {
  it('shows the current unit price in the modal, without a discount field that never worked', async () => {
    const user = interaction();
    await handleProductSelect(user);
    const modal = user.showModal.mock.calls[0][0].toJSON();
    expect(modal.custom_id).toBe('product:purchase:modal:1:100000');
    expect(modal.components.map(row => row.components[0].custom_id)).toEqual(['quantity']);
    expect(modal.components[0].components[0].label).toContain('100.000đ');
  });
  it.each([null, '100000'])('rejects an old/missing quote before ticket creation or any wallet charge (%s)', async quote => {
    mocks.product.price = mocks.livePrice = 120000;
    const user = await review(quote);
    untouched();
    expect(user.guild.channels.create).not.toHaveBeenCalled();
    expect(last(user.editReply)).toContain('chưa tạo đơn hoặc trừ ví');
  });
  it.each([['CapCut Pro 7 Ngày (2 Thiết Bị - Cấp Acc)', 7], ['CapCut Pro 1 Tháng', null]])('orders %s with its real length', async (name, durationDays) => {
    mocks.product.name = name;
    await press(await review(), 'wallet');
    expect(mocks.createOrder).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ productName: name, durationMonths: 1, durationDays, warrantyText: 'Full 1 tháng' }));
  });
  it('rechecks after Discord I/O, closes only its empty ticket record and preserves channel history', async () => {
    const user = await review();
    user.guild.channels.create.mockImplementation(async () => { mocks.livePrice = 120000; return user.channelFixture; });
    await press(user, 'wallet');
    expect(mocks.ticket).toHaveBeenCalledTimes(1);
    expect(mocks.close).toHaveBeenCalledExactlyOnceWith(99, 'bot');
    expect(mocks.createOrder).not.toHaveBeenCalled();
    expect(mocks.pay).not.toHaveBeenCalled();
    expect(user.channelFixture.delete).not.toHaveBeenCalled();
    expect(user.channelFixture.send).toHaveBeenCalledWith(expect.objectContaining({ allowedMentions: { parse: [] } }));
    expect(last(user.editReply)).toContain('120000đ');
    expect(mocks.locks.size).toBe(0);
  });
});

describe('review before payment', () => {
  it('names the ticket after the service, not its shop category', async () => {
    mocks.product = { ...mocks.product, product_key: 'discord-nitro-boost-1-thang-login', name: 'Discord Nitro Boost 1 Tháng (Login)', service_type: 'GAME' };
    const user = await review();
    await press(user, 'qr');
    expect(user.channelFixture.setName).toHaveBeenCalledExactlyOnceWith('nitro-fixture');
  });

  it('shows product, duration, warranty, total and wallet without creating or charging anything', async () => {
    const user = await review('100000', { quantity: '3' });
    untouched();
    const text = last(user.editReply);
    for (const part of ['CapCut Pro 1 Tháng', '1 tháng', 'Full 1 tháng', '100.000đ × 3', 'Tổng thanh toán: 300.000đ', 'còn 700.000đ sau khi trả', '/terms']) expect(text).toContain(part);
  });

  it('charges the wallet once, even when the button is pressed twice', async () => {
    const user = await review();
    await press(user, 'wallet');
    expect(mocks.pay).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ orderCode: 'CN_123456', amount: 100000 }));
    expect(mocks.qr).not.toHaveBeenCalled();
    expect(last(user.editReply)).toContain('Đã trừ 100.000đ trong ví');
    expect(user.channelFixture.send.mock.calls.some(([payload]) => payload.components?.[0]?.toJSON && shown(payload).includes('Đã thanh toán 100.000đ bằng ví'))).toBe(true);
    await handleCheckoutButton(user);
    expect(last(user.update)).toContain('đã hết hạn hoặc đã dùng');
    expect(mocks.createOrder).toHaveBeenCalledTimes(1);
  });

  it('offers the QR when the wallet is short and never touches the wallet on that path', async () => {
    mocks.wallet.mockReturnValue(30000);
    const user = await review();
    expect(last(user.editReply)).toContain('thiếu 70.000đ');
    expect(buttons(user.editReply.mock.lastCall[0]).map(({ custom_id: id, disabled }) => [id.split(':').at(-1), Boolean(disabled)])).toEqual([['wallet', true], ['qr', false], ['cancel', false]]);
    await press(user, 'qr');
    expect(mocks.pay).not.toHaveBeenCalled();
    expect(mocks.qr).toHaveBeenCalledExactlyOnceWith({ guild: user.guild, orderCode: 'CN_123456' });
  });

  it('stops when the balance dropped after the review, and keeps the order payable when the debit itself fails', async () => {
    let user = await review();
    mocks.wallet.mockReturnValue(1000);
    await press(user, 'wallet');
    untouched();
    expect(last(user.editReply)).toContain('không còn đủ');
    mocks.wallet.mockReturnValue(1000000);
    mocks.pay.mockImplementation(() => { throw Object.assign(new Error('busy'), { code: 'SQLITE_BUSY' }); });
    user = await press(await review(), 'wallet');
    expect(last(user.editReply)).toContain('Ví chưa bị trừ');
    expect(mocks.qr).toHaveBeenCalledTimes(1);
  });

  it('cancels cleanly and never lets someone else use a review', async () => {
    const user = await review();
    const token = buttons(user.editReply.mock.lastCall[0])[0].custom_id;
    const other = interaction({ userId: '1666666666666666666' });
    other.customId = token;
    await handleCheckoutButton(other);
    expect(last(other.update)).toContain('hết hạn');
    await press(user, 'cancel');
    expect(last(user.update)).toContain('Chưa tạo đơn và chưa trừ tiền');
    untouched();
  });

  it.each(['0', '-1', '1.5', '2 cái', '1e3', '', '100'])('refuses "%s" as a quantity', async quantity => {
    const user = await review('100000', { quantity });
    expect(last(user.editReply)).toContain('số nguyên từ 1 đến 99');
    untouched();
  });

  it('asks for a quote instead of creating a free order when there is no price', async () => {
    mocks.product = { ...mocks.product, product_key: 'design', price: 0 };
    const user = await review(null);
    expect(last(user.editReply)).toContain('ticket:intake:open:order');
    untouched();
  });

  it('refuses blocked buyers, closed products, changed prices and a second open ticket', async () => {
    mocks.product = { ...mocks.product, product_key: 'other' };
    const text = async change => { change(); const user = interaction(); await startCheckout(user, { productId: 1, expectedPrice: 100000 }); return last(user.editReply); };
    expect(await text(() => { mocks.flag = { is_blacklisted: 1 }; })).toContain('bị chặn');
    expect(await text(() => { mocks.flag = {}; mocks.product.price = 110000; })).toContain('110.000đ');
    expect(await text(() => { mocks.product.price = 100000; mocks.openTicket.mockReturnValue({ id: 7, channel_id: 'open' }); })).toContain('<#open>');
    expect(await text(() => { mocks.product.is_active = 0; })).toContain('không còn mở bán');
    untouched();
  });

  it.each([[0, '270.000đ', 270000, 6], [1, '380.000đ', 380000, 13]])('lets a CTV buy Spotify pack %i at retail when no partner price is set', async (index, shown, totalAmount, durationMonths) => {
    mocks.ctv = true;
    mocks.product = { ...SPOTIFY_PRODUCTS[index], id: 1, is_active: 1 };
    const user = await review(null);
    expect(last(user.editReply)).toContain(`Tổng thanh toán: ${shown}`);
    await press(user, 'qr');
    expect(mocks.createOrder).toHaveBeenCalledWith(expect.objectContaining({
      productName: mocks.product.name, totalAmount, durationMonths,
    }));
  });

  it('uses the partner price only when one is set', async () => {
    mocks.ctv = true;
    mocks.product = { ...mocks.product, product_key: 'other', ctv_price: 80000 };
    expect(last((await review(null)).editReply)).toContain('Tổng thanh toán: 80.000đ');
    mocks.product.ctv_price = 0;
    expect(last((await review(null)).editReply)).toContain('Tổng thanh toán: 100.000đ');
  });

  it('keeps the order when a ticket message or the QR fails', async () => {
    mocks.qr.mockRejectedValue(new Error('secret provider detail'));
    const user = await press(await review(), 'qr');
    expect(last(user.editReply)).toContain('Đã tạo đơn **CN_123456**');
    expect(JSON.stringify(user.channelFixture.send.mock.calls)).not.toContain('secret provider detail');
    expect(mocks.close).not.toHaveBeenCalled();
  });

  it('shows a typed username exactly, to the customer and to staff', async () => {
    mocks.product = { ...mocks.product, product_key: 'other' };
    const user = interaction(), note = 'Username Locket: _nguyen_van*a_';
    await startCheckout(user, { productId: 1, note });
    expect(last(user.editReply)).toContain(`\`${note}\``);
    await press(user, 'wallet');
    expect(mocks.createOrder).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ note }));
    expect(user.channelFixture.send.mock.calls.map(([message]) => message.content).join('\n')).toContain(`\`${note}\``);
  });

  it('names the warranty once and cuts long form titles between words', async () => {
    mocks.product = { ...mocks.product, product_key: 'other', name: 'Adobe Creative Cloud 1 Tháng (Không AI Credits · Cấp Acc · Full BH)', warranty_policy: 'Bảo hành 12 tháng' };
    const user = interaction();
    await handleProductSelect(user);
    expect(user.showModal.mock.calls[0][0].toJSON().title).toBe('Mua: Adobe Creative Cloud 1 Tháng…');
    const review = interaction();
    await startCheckout(review, { productId: 1 });
    expect(last(review.editReply)).toContain('**Bảo hành:** 12 tháng');
  });
});
