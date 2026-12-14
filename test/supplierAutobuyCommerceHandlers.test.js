import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MessageFlags, PermissionsBitField } from 'discord.js';
import QRCode from 'qrcode';
const state = vi.hoisted(() => ({ snapshot: {}, panel: {} }));
vi.mock('../src/config.js', () => ({ config: { guildId: '1282637033340403754' } }));
vi.mock('../src/database/db.js', () => ({ db: { prepare: () => { throw new Error('No database in interaction test'); } } }));
vi.mock('../src/utils/emojiHelper.js', () => ({
  createEmojiResolver: () => { const E = name => '<:' + name + ':1382729296724099132>'; return E; },
  withButtonEmoji: (button, emoji) => button.setEmoji({ name: emoji.match(/^<:(\w+):/)?.[1] || 'test', id: '1382729296724099132' }),
}));
vi.mock('../src/services/supplierAutobuyRuntime.js', () => ({ supplierAutobuyRuntime: { getHealth: () => state.snapshot } }));
vi.mock('../src/services/supplierAutobuyPanelService.js', async importOriginal => ({ ...await importOriginal(), getSupplierAutobuyPanelHealth: () => state.panel }));
import { createSupplierAutobuyInteractionHandler } from '../src/events/supplierAutobuyHandlers.js';
import { supplierCategoryKey } from '../src/utils/supplierAutobuyCategory.js';

const guildId = '1282637033340403754', customerId = '111111111111111111', otherId = '222222222222222222';
const botId = '1382729296724099132', channelId = '1569729564115206214', messageId = '1569729568695255211';
const quoteId = 'b9d30c1d-cb9a-4321-95dc-2994ac587ac1';
const productKey = 'desc_12345678-abcd-abcd-abcd-123456789012';
const quote = { quoteId, productKey, productName: 'Capcut Pro', quantity: 1, unitPriceVnd: 55000, totalPriceVnd: 55000, termLabel: '30 ngày', warrantyLabel: 'Bảo hành full', accountForm: 'Cấp tài khoản', expiresAt: '2026-11-10T17:00:00Z' };
const order = { orderCode: 'CN_123456', productName: 'Capcut Pro', totalPriceVnd: 55000, paymentStatus: 'UNPAID', status: 'PENDING_PAYMENT' };
function fixture(customId = 'supplier-autobuy:catalog', patch = {}) {
  const privateAction = customId !== 'supplier-autobuy:catalog' && customId !== 'supplier-autobuy:status';
  return {
    customId, guildId, channelId, user: { id: customerId },
    client: { user: { id: botId } },
    message: { id: privateAction ? '1569999999999999999' : messageId, author: { id: botId }, flags: privateAction ? MessageFlags.Ephemeral : 0,
      components: privateAction ? [{ type: 17, components: [{ type: 10, content: '**Thanh toán trước:** Chỉ tiếp tục nếu đồng ý chờ nguồn.' }] }] : [],
      ...(privateAction ? { interactionMetadata: { user: { id: customerId } } } : {}) },
    isButton: () => true, isStringSelectMenu: () => false, isModalSubmit: () => false,
    deferReply: vi.fn().mockResolvedValue(undefined), reply: vi.fn().mockResolvedValue(undefined),
    editReply: vi.fn().mockResolvedValue({ id: '1569999999999999998' }), showModal: vi.fn().mockResolvedValue(undefined),
    followUp: vi.fn(), update: vi.fn(), ...patch,
  };
}
function dependencies(patch = {}) {
  return {
    getCatalog: vi.fn().mockResolvedValue({ offers: [{ productKey, name: 'Capcut Pro', priceVnd: 55000, available: true, category: 'Sáng tạo' }] }),
    prepareCheckout: vi.fn().mockResolvedValue(quote), confirmCheckout: vi.fn().mockResolvedValue(order),
    createPayment: vi.fn().mockResolvedValue({ orderCode: order.orderCode, method: 'payos', paid: false, checkoutUrl: 'https://pay.payos.vn/web/test' }),
    getOrder: vi.fn().mockResolvedValue(order), listOrders: vi.fn().mockResolvedValue([order]),
    getDelivery: vi.fn().mockResolvedValue({ orderCode: order.orderCode, items: ['secret-account|secret-password'] }),
    prepareDeliveryPublication: vi.fn(async () => () => ({ orderCode: order.orderCode, items: ['secret-account|secret-password'] })),
    acknowledgeDelivery: vi.fn().mockResolvedValue({ status: 'COMPLETED' }),
    setPrice: vi.fn().mockResolvedValue(undefined), canManage: vi.fn().mockResolvedValue(false), ...patch,
  };
}
const privateId = (action, suffix = '') => 'supplier-autobuy:' + action + ':' + customerId + (suffix ? ':' + suffix : '');
const context = { guildId, customerId, provider: 'cdkvietnam' };
beforeEach(() => {
  vi.stubEnv('ENV_FILE', '.env');
  state.snapshot = { status: 'CONNECTED', provider: 'cdkvietnam', purchasesEnabled: true, productCount: 12, checkedAt: '2026-11-10T15:57:34.914Z' };
  state.panel = { status: 'READY', channelId, messageId };
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('supplier autobuy customer commerce interactions', () => {
  function modal(action, inputs) {
    return fixture(privateId(action), { isButton: () => false, isModalSubmit: () => true,
      fields: { getTextInputValue: key => inputs[key] ?? '' } });
  }
  it('opens private search, filters live data on each page and never asks for payment', async () => {
    const offers = Array.from({length: 13}, (_, i) => ({ productKey: 'cdkvietnam:' + (i+1),
      name: 'Spotify ' + (i+1), priceVnd: (i+1)*10000, available: i !== 0, termLabel: '1 tháng' }));
    const deps = dependencies({ getCatalog: vi.fn(async () => ({ offers })) });
    const handle = createSupplierAutobuyInteractionHandler(deps);
    const open = fixture(privateId('find'));
    await handle(open);
    expect(open.showModal.mock.calls[0][0].toJSON().custom_id).toBe(privateId('findmodal'));
    const search = modal('findmodal', { term: 'spo 1 thang', budget: '110k' });
    await handle(search);
    const wire = JSON.stringify(search.editReply.mock.calls);
    expect(wire).toContain('10 gói đã duyệt còn hàng');
    expect(wire).not.toContain('Spotify 12');
    const next = wire.match(/supplier-autobuy:result:\d+:[a-f0-9-]+:1/)[0];
    expect(next.length).toBeLessThanOrEqual(100);
    offers[10].available = false;
    const second = fixture(next);
    await handle(second);
    expect(JSON.stringify(second.editReply.mock.calls)).toContain('9 gói đã duyệt còn hàng');
    expect(JSON.stringify(second.editReply.mock.calls)).not.toContain('Spotify 11');
    await handle(fixture(next, { user: { id: otherId } }));
    await handle(modal('findmodal',{ budget: '-20000' }));
    expect(deps.getCatalog).toHaveBeenCalledTimes(2);
    expect(deps.prepareCheckout).not.toHaveBeenCalled();
    expect(deps.createPayment).not.toHaveBeenCalled();
  });
  it.each(['ORDER_NOT_FOUND', 'PROVIDER_MISMATCH'])('offers the same private retry without disclosing an order for %s', async code => {
    const deps = dependencies({ getOrder: vi.fn().mockRejectedValue(Object.assign(new Error('secret'), { code })) });
    const lookup = modal('lookupmodal', { code: 'CN_123456' });
    await createSupplierAutobuyInteractionHandler(deps)(lookup);
    const wire = JSON.stringify(lookup.editReply.mock.calls);
    expect(wire).toContain('Chưa tìm thấy đơn trong kênh này');
    expect(wire).toContain('kênh AutoBuy khác');
    expect(wire).toContain(privateId('lookup'));
    expect(wire).toContain('Tra lại');
    expect(wire).not.toMatch(/secret|CN_123456|PROVIDER_MISMATCH|ORDER_NOT_FOUND|thanh toán/);
    expect(deps.createPayment).not.toHaveBeenCalled();
    expect(deps.getDelivery).not.toHaveBeenCalled();
  });
  it('reopens search from a budget warning without repeating private input', async () => {
    const deps = dependencies();
    const search = modal('findmodal', { term: 'secret', budget: '25kk' });
    await createSupplierAutobuyInteractionHandler(deps)(search);
    const wire = JSON.stringify(search.editReply.mock.calls);
    expect(wire).toContain('Tìm lại');
    expect(wire).toContain(privateId('find'));
    expect(wire).not.toMatch(/secret|25kk/);
    expect(deps.getCatalog).not.toHaveBeenCalled();
  });
  it('keeps history filters and direct code lookups scoped and usable during a sales pause', async () => {
    state.snapshot.purchasesEnabled = false;
    const deps = dependencies(), handle = createSupplierAutobuyInteractionHandler(deps);
    const open = fixture(privateId('lookup'));
    await handle(open);
    expect(open.showModal.mock.calls[0][0].toJSON().custom_id).toBe(privateId('lookupmodal'));
    await handle(modal('lookupmodal',{code:'CN_123456:wallet'}));
    expect(deps.getOrder).not.toHaveBeenCalled();
    await handle(modal('lookupmodal',{code:'cn-123456'}));
    expect(deps.getOrder).toHaveBeenCalledOnce();
    expect(deps.getOrder.mock.calls[0][0]).toMatchObject({ ...context, orderCode: 'CN_123456' });
    await handle(fixture(privateId('filter'), { isButton:()=>false, isStringSelectMenu:()=>true, values:['unpaid'] }));
    expect(deps.listOrders).toHaveBeenLastCalledWith({ ...context, filter:'unpaid', offset:0, limit:11 });
    await handle(fixture(privateId('history','completed:2')));
    expect(deps.listOrders).toHaveBeenLastCalledWith({ ...context, filter:'completed', offset:20, limit:11 });
    await handle(fixture(privateId('history','constructor:0')));
    expect(deps.listOrders).toHaveBeenCalledTimes(2);
    expect(deps.createPayment).not.toHaveBeenCalled();
    expect(deps.getDelivery).not.toHaveBeenCalled();
  });
  it.each(['catalog','status'])('shows the manager shortcut privately only for eligible %s viewers', async action => {
    const deps = dependencies({ getOperations: vi.fn() }), handler = createSupplierAutobuyInteractionHandler(deps);
    const regular = fixture('supplier-autobuy:' + action);
    const admin = fixture('supplier-autobuy:' + action, { memberPermissions: new PermissionsBitField(['Administrator']) });
    await handler(regular); await handler(admin);
    expect(JSON.stringify(regular.editReply.mock.calls)).not.toContain('Quản lý AutoBuy');
    expect(JSON.stringify(admin.editReply.mock.calls)).toContain(privateId('ops','1:0'));
    expect(deps.getOperations).not.toHaveBeenCalled();
    expect(deps.canManage).not.toHaveBeenCalled();
  });
  it('checks fresh permissions on every report even when sales pause and never runs a provider operation', async () => {
    state.snapshot.purchasesEnabled = false;
    const getOperations = vi.fn().mockResolvedValue({ days: 7, now: Date.now(), page: 0, pages: 1, sources: [],
      queue: [], count: 0, monitor: 'READY', workerRunning: true });
    const canManage = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const deps = dependencies({ getOperations, canManage }), handler = createSupplierAutobuyInteractionHandler(deps);
    const first = fixture(privateId('ops','7:0'), { deferUpdate: vi.fn() });
    await handler(first);
    expect(first.deferUpdate).toHaveBeenCalledOnce();
    expect(getOperations).toHaveBeenCalledWith({ guildId, days: 7, page: 0 });
    expect(JSON.stringify(first.editReply.mock.calls)).toContain('7 ngày qua');
    const revoked = fixture(privateId('ops','7:0'), { memberPermissions: new PermissionsBitField(['Administrator']) });
    await handler(revoked);
    expect(JSON.stringify(revoked.editReply.mock.calls)).toContain('Chỉ quản lý');
    expect(canManage).toHaveBeenCalledTimes(2);
    expect(getOperations).toHaveBeenCalledOnce();
    expect(deps.getCatalog).not.toHaveBeenCalled();
    expect(deps.createPayment).not.toHaveBeenCalled();
  });
  it('refuses invalid periods, wrong owners, public copies and unbound manager buttons', async () => {
    const deps = dependencies({ canManage: vi.fn().mockResolvedValue(true), getOperations: vi.fn() });
    const handler = createSupplierAutobuyInteractionHandler(deps);
    const id = privateId('ops','1:0');
    const noSource = fixture(id); delete noSource.message.interactionMetadata;
    const publicCopy = fixture(id); publicCopy.message.flags = 0;
    for (const event of [noSource, publicCopy, fixture(privateId('ops','8:0')), fixture(privateId('ops','1:-2')),
      fixture(id, { user: { id: '123456789123456789' } }), fixture(id, { guildId: 'another' })]) await handler(event);
    expect(deps.canManage).not.toHaveBeenCalled();
    expect(deps.getOperations).not.toHaveBeenCalled();
  });
  it('allows checking and voiding an owned unpaid invoice while new sales are paused', async () => {
    state.snapshot.purchasesEnabled = false;
    const deps = dependencies({ cancelOrder: vi.fn().mockResolvedValue({ ...order, status: 'CANCELLED' }) });
    const handle = createSupplierAutobuyInteractionHandler(deps);
    const cancel = fixture(privateId('cancel',order.orderCode));
    await handle(cancel);
    expect(JSON.stringify(cancel.editReply.mock.calls)).toContain('Xác nhận hủy');
    expect(deps.cancelOrder).not.toHaveBeenCalled();
    await handle(fixture(privateId('void',order.orderCode)));
    expect(deps.cancelOrder).toHaveBeenCalledOnce();
    expect(deps.cancelOrder.mock.calls[0][0]).toMatchObject({ ...context, orderCode: order.orderCode });
    expect(deps.createPayment).not.toHaveBeenCalled();
  });
  it('opens the live catalog only after a private acknowledgement and never buys on browsing', async () => {
    const deps = dependencies(), interaction = fixture();
    await createSupplierAutobuyInteractionHandler(deps)(interaction);
    expect(interaction.deferReply).toHaveBeenCalledExactlyOnceWith({ flags: MessageFlags.Ephemeral });
    expect(interaction.deferReply.mock.invocationCallOrder[0]).toBeLessThan(deps.getCatalog.mock.invocationCallOrder[0]);
    expect(deps.getCatalog).toHaveBeenCalledTimes(1);
    expect(deps.confirmCheckout).not.toHaveBeenCalled();
    expect(deps.createPayment).not.toHaveBeenCalled();
    expect(interaction.editReply.mock.calls[0][0]).toMatchObject({ flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [], users: [], roles: [], repliedUser: false } });
    expect(interaction.reply).not.toHaveBeenCalled();
  });
  it('keeps public status cache-only while exposing owned history access', async () => {
    const deps = dependencies(), interaction = fixture('supplier-autobuy:status');
    await createSupplierAutobuyInteractionHandler(deps)(interaction);
    expect(deps.getCatalog).not.toHaveBeenCalled();
    expect(JSON.stringify(interaction.editReply.mock.calls)).toContain('Đơn của tôi');
    expect(JSON.stringify(interaction.editReply.mock.calls)).toContain('Autobuy đã sẵn sàng');
  });
  it('prepares a server-priced quote from a selected opaque product identity', async () => {
    const deps = dependencies(), interaction = fixture(privateId('select'), { isButton: () => false, isStringSelectMenu: () => true, values: [productKey] });
    await createSupplierAutobuyInteractionHandler(deps)(interaction);
    expect(deps.prepareCheckout).toHaveBeenCalledExactlyOnceWith({ ...context, productKey, quantity: 1 });
    expect(JSON.stringify(interaction.editReply.mock.calls)).toContain(quoteId);
    expect(deps.confirmCheckout).not.toHaveBeenCalled();
    expect(deps.createPayment).not.toHaveBeenCalled();
  });
  it.each(['category', 'page'])('keeps stable category identity on %s controls across a source reorder', async action => {
    const key = supplierCategoryKey('Z Creative');
    const offers = [
      { productKey: 'cdkvietnam:1', name: 'Wrong AI', priceVnd: 55000, available: true, category: 'AI' },
      { productKey: 'cdkvietnam:2', name: 'Wrong Business', priceVnd: 55000, available: true, category: 'Business' },
      ...Array.from({ length: 10 }, (_, index) => ({ productKey: `cdkvietnam:${100 + index}`, name: `Z package ${index}`,
        priceVnd: 55000, available: true, category: 'Z Creative' })),
    ];
    const deps = dependencies({ getCatalog: vi.fn(async () => ({ offers })) });
    const click = fixture(privateId(action, action === 'page' ? key + ':1' : ''), {
      isButton: () => action === 'page', isStringSelectMenu: () => action === 'category', values: [key],
    });
    await createSupplierAutobuyInteractionHandler(deps)(click);
    const output = JSON.stringify(click.editReply.mock.calls[0][0]);
    expect(output).not.toMatch(/Wrong AI|Wrong Business/); expect(output).toContain('Z package');
    expect(deps.getCatalog).toHaveBeenCalledExactlyOnceWith({ provider: 'cdkvietnam' });
    expect(deps.prepareCheckout).not.toHaveBeenCalled(); expect(deps.createPayment).not.toHaveBeenCalled();
  });
  it.each(['category', 'page'])('recovers legacy numeric %s identity from its original menu instead of a refreshed index', async action => {
    const deps = dependencies({ getCatalog: vi.fn(async () => ({ offers: [
      { productKey: 'cdkvietnam:1', name: 'Wrong AI', priceVnd: 55000, available: true, category: 'AI' },
      { productKey: 'cdkvietnam:2', name: 'Wrong Business', priceVnd: 55000, available: true, category: 'Business' },
      { productKey: 'cdkvietnam:3', name: 'Right creative', priceVnd: 55000, available: true, category: 'Z Creative' },
    ] })) });
    const click = fixture(privateId(action, action === 'page' ? '2:0' : ''), {
      isButton: () => action === 'page', isStringSelectMenu: () => action === 'category', values: ['2'],
    });
    click.message.components = [{ type: 1, components: [{ type: 3, custom_id: privateId('category'),
      options: [{ label: 'AI', value: '1' }, { label: 'Z Creative', value: '2' }] }] }];
    await createSupplierAutobuyInteractionHandler(deps)(click);
    const output = JSON.stringify(click.editReply.mock.calls[0][0]);
    expect(output).toContain('Right creative'); expect(output).not.toMatch(/Wrong AI|Wrong Business/);
    expect(deps.createPayment).not.toHaveBeenCalled();
  });
  it('resets an unreadable old category rather than silently assigning the same index to another group', async () => {
    const deps = dependencies(), click = fixture(privateId('page', '2:0'));
    await createSupplierAutobuyInteractionHandler(deps)(click);
    const output = JSON.stringify(click.editReply.mock.calls[0][0]);
    expect(output).toContain('Nhóm vừa chọn'); expect(output).toContain(privateId('page', '0:0'));
    expect(output).not.toContain('Capcut Pro'); expect(deps.prepareCheckout).not.toHaveBeenCalled();
  });
  it('carries the namespaced CDK identity through select, quantity and manager price modals', async () => {
    const key = 'cdkvietnam:6';
    const deps = dependencies({ prepareCheckout: vi.fn().mockResolvedValue({ ...quote, productKey: key }), canManage: vi.fn().mockResolvedValue(true) });
    const handler = createSupplierAutobuyInteractionHandler(deps);
    const selected = fixture(privateId('select'), { isButton: () => false, isStringSelectMenu: () => true, values: [key] });
    await handler(selected);
    expect(deps.prepareCheckout).toHaveBeenLastCalledWith({ ...context, productKey: key, quantity: 1 });
    const qty = fixture(privateId('qty', encodeURIComponent(key)));
    await handler(qty);
    expect(qty.showModal.mock.calls[0][0].data.custom_id).toBe(privateId('qtymodal', encodeURIComponent(key)));
    const submitted = fixture(privateId('qtymodal', encodeURIComponent(key)), {
      isButton: () => false, isModalSubmit: () => true, fields: { getTextInputValue: () => '2' },
    });
    await handler(submitted);
    expect(deps.prepareCheckout).toHaveBeenLastCalledWith({ ...context, productKey: key, quantity: 2 });
    const edit = fixture(privateId('editprice', encodeURIComponent(key)));
    await handler(edit);
    expect(edit.showModal.mock.calls[0][0].data.custom_id).toBe(privateId('pricemodal', encodeURIComponent(key)));
    const price = fixture(privateId('pricemodal', encodeURIComponent(key)), {
      isButton: () => false, isModalSubmit: () => true, fields: { getTextInputValue: () => '75000' },
    });
    await handler(price);
    expect(deps.setPrice).toHaveBeenCalledExactlyOnceWith({ client: price.client, guildId, provider: 'cdkvietnam', productKey: key, priceVnd: 75000, actorId: customerId });
    expect(deps.confirmCheckout).not.toHaveBeenCalled();
    expect(deps.createPayment).not.toHaveBeenCalled();
  });
  it.each(['other%3A6', 'cdkvietnam%3A0', 'cdkvietnam%3A01', 'cdkvietnam%3A9007199254740992', '%E0%A4%A'])('rejects malformed encoded product arguments %s', async key => {
    const deps = dependencies(), interaction = fixture(privateId('qty', key));
    await createSupplierAutobuyInteractionHandler(deps)(interaction);
    expect(interaction.reply).toHaveBeenCalledOnce();
    expect(interaction.showModal).not.toHaveBeenCalled();
    expect(deps.prepareCheckout).not.toHaveBeenCalled();
    expect(deps.createPayment).not.toHaveBeenCalled();
  });
  it.each([
    { user: { id: otherId } },
    { message: { id: '1569999999999999999', author: { id: botId }, flags: 0 } },
    { message: { id: '1569999999999999999', author: { id: otherId }, flags: MessageFlags.Ephemeral } },
    { message: { id: '1569999999999999999', author: { id: botId }, flags: MessageFlags.Ephemeral, interactionMetadata: { user: { id: otherId } } } },
    { guildId: '1070676180103086132' }, { channelId: '1569999999999999997' },
  ])('rejects forged or cross-customer controls before durable work %j', async patch => {
    const deps = dependencies(), interaction = fixture(privateId('confirm', quoteId), patch);
    await createSupplierAutobuyInteractionHandler(deps)(interaction);
    expect(interaction.reply).toHaveBeenCalledOnce();
    expect(interaction.deferReply).not.toHaveBeenCalled();
    expect(deps.confirmCheckout).not.toHaveBeenCalled();
    expect(deps.createPayment).not.toHaveBeenCalled();
  });
  it.each(['supplier-autobuy:confirm:' + customerId + ':not-a-uuid', 'supplier-autobuy:pay:' + customerId + ':CN_123456:arbitrary', 'supplier-autobuy:order:' + customerId + ':../../private', 'supplier-autobuy:select:' + customerId + ':forged-price'])('rejects malformed action identities %s', async customId => {
    const deps = dependencies(), interaction = fixture(customId);
    await createSupplierAutobuyInteractionHandler(deps)(interaction);
    expect(interaction.reply).toHaveBeenCalledOnce();
    expect(deps.confirmCheckout).not.toHaveBeenCalled();
    expect(deps.createPayment).not.toHaveBeenCalled();
  });
  it('routes confirmation to the ticket-owning facade with only the bound quote ID', async () => {
    const deps = dependencies(), interaction = fixture(privateId('confirm', quoteId));
    await createSupplierAutobuyInteractionHandler(deps)(interaction);
    expect(deps.confirmCheckout).toHaveBeenCalledExactlyOnceWith({ client: interaction.client, ...context, quoteId });
    expect(deps.createPayment).not.toHaveBeenCalled();
    expect(JSON.stringify(interaction.editReply.mock.calls)).toContain('Dùng ví Cenar');
    expect(JSON.stringify(interaction.editReply.mock.calls)).toContain('CN_123456');
  });
  it.each(['wallet', 'payos'])('routes payment once with no customer-controlled price (%s)', async method => {
    const deps = dependencies(), interaction = fixture(privateId('pay', 'CN_123456:' + method));
    await createSupplierAutobuyInteractionHandler(deps)(interaction);
    expect(deps.createPayment).toHaveBeenCalledExactlyOnceWith({ client: interaction.client, ...context, orderCode: 'CN_123456', method });
    expect(deps.getOrder).toHaveBeenCalledExactlyOnceWith({ ...context, orderCode: 'CN_123456' });
    expect(deps.confirmCheckout).not.toHaveBeenCalled();
    expect(interaction.editReply).toHaveBeenCalledOnce();
  });
  it('shows a newly created invoice without waiting for an immediate PayOS status poll', async () => {
    let releasePoll;
    const poll = new Promise(resolve => { releasePoll = resolve; });
    const deps = dependencies({ getOrder: vi.fn(async input => { if (input.client) await poll; return order; }) });
    const click = fixture(privateId('pay', 'CN_123456:payos'));
    const pending = createSupplierAutobuyInteractionHandler(deps)(click);
    let renderedBeforePoll = false;
    try {
      await vi.waitFor(() => expect(click.editReply).toHaveBeenCalledOnce(), { timeout: 300 });
      renderedBeforePoll = true;
    } catch { /* Release the synthetic poll before reporting a failed latency regression. */ }
    finally { releasePoll(); await pending; }
    expect(renderedBeforePoll).toBe(true);
    expect(JSON.stringify(click.editReply.mock.calls)).toContain('https://pay.payos.vn/web/test');
    expect(deps.createPayment).toHaveBeenCalledOnce();
  });
  it.each(['wallet', 'payos'])('refreshes stale private %s payment buttons before creating an invoice or debit, then accepts the next click', async method => {
    const deps = dependencies(), handler = createSupplierAutobuyInteractionHandler(deps);
    const stale = fixture(privateId('pay', 'CN_123456:' + method));
    stale.message.components = [{ type: 17, components: [{ type: 10, content: 'Thanh toán để nhận hàng ngay.' }] }];
    await handler(stale);
    expect(deps.createPayment).not.toHaveBeenCalled();
    expect(deps.getOrder).toHaveBeenCalledExactlyOnceWith({ client: stale.client, ...context, orderCode: order.orderCode });
    expect(JSON.stringify(stale.editReply.mock.calls[0][0].components)).toContain('Thanh toán trước');
    expect(JSON.stringify(stale.editReply.mock.calls[0][0].components)).toContain('chỉ tiếp tục nếu bạn đồng ý chờ');
    const next = fixture(privateId('pay', 'CN_123456:' + method));
    next.message.components = stale.editReply.mock.calls[0][0].components;
    await handler(next);
    expect(deps.createPayment).toHaveBeenCalledExactlyOnceWith({ client: next.client, ...context, orderCode: order.orderCode, method });
    expect(next.editReply).toHaveBeenCalledOnce();
  });
  it('attaches a locally rendered PayOS QR to the same private receipt after successful payment creation', async () => {
    const deps = dependencies({ createPayment: vi.fn().mockResolvedValue({ orderCode: order.orderCode, method: 'PAYOS', paid: false,
      status: 'PENDING_PAYMENT', totalAmount: 55000, checkoutUrl: 'https://pay.payos.vn/web/test',
      qrCode: '00020100000000000000000000000000000000000000', expiresAt: new Date(Date.now() + 3600000).toISOString() }) });
    const interaction = fixture(privateId('pay', 'CN_123456:payos'));
    await createSupplierAutobuyInteractionHandler(deps)(interaction);
    const payload = interaction.editReply.mock.calls[0][0];
    expect(payload.files).toHaveLength(1);
    expect(payload.files[0].name).toBe('payos-CN_123456.png');
    expect(payload.files[0].attachment.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    expect(JSON.stringify(payload.components)).toContain('attachment://payos-CN_123456.png');
    expect(JSON.stringify(payload.components)).toContain('55.000đ');
    expect(JSON.stringify(payload.components)).toContain('Hạn thanh toán');
    expect(interaction.deferReply).toHaveBeenCalledExactlyOnceWith({ flags: MessageFlags.Ephemeral });
    expect(payload.allowedMentions.parse).toEqual([]);
    expect(deps.createPayment).toHaveBeenCalledTimes(1);
    expect(deps.acknowledgeDelivery).not.toHaveBeenCalled();
    expect(interaction.followUp).not.toHaveBeenCalled();
  });
  it('keeps the successful invoice and QR even if the subsequent order-status refresh fails', async () => {
    const deps = dependencies({ createPayment: vi.fn().mockResolvedValue({ orderCode: order.orderCode, method: 'PAYOS', paid: false,
      status: 'PENDING_PAYMENT', totalAmount: 55000, checkoutUrl: 'https://pay.payos.vn/web/test' }),
      getOrder: vi.fn().mockRejectedValue(new Error('private-provider-error')) });
    const interaction = fixture(privateId('pay', 'CN_123456:payos'));
    await createSupplierAutobuyInteractionHandler(deps)(interaction);
    const payload = interaction.editReply.mock.calls[0][0];
    expect(payload.files).toHaveLength(1);
    expect(JSON.stringify(payload.components)).toContain('attachment://payos-CN_123456.png');
    expect(JSON.stringify(payload.components)).toContain('55.000đ');
    expect(JSON.stringify(payload.components)).not.toContain('private-provider-error');
    expect(deps.createPayment).toHaveBeenCalledTimes(1);
    expect(deps.confirmCheckout).not.toHaveBeenCalled();
  });
  it('locally removes an invoice that expires while its private edit is queued, without another status poll or PNG', async () => {
    let now = Date.UTC(2026, 10, 14), finishFirst;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    const qr = vi.spyOn(QRCode, 'toBuffer').mockResolvedValue(Buffer.from('89504e470d0a1a0a', 'hex'));
    try {
      const deps = dependencies({ getOrder: vi.fn(async () => ({ ...order, provider: 'cdkvietnam',
        payment: { method: 'PAYOS', paid: false, expiresAt: new Date(now + 100).toISOString(), checkoutUrl: 'https://pay.payos.vn/web/queue-expiry' } })) });
      const handler = createSupplierAutobuyInteractionHandler(deps);
      const first = fixture(privateId('page', '0:0'), { deferUpdate: vi.fn().mockResolvedValue(undefined),
        editReply: vi.fn(() => new Promise(resolve => { finishFirst = resolve; })) });
      const a = handler(first); await vi.waitFor(() => expect(first.editReply).toHaveBeenCalledOnce());
      const next = fixture(privateId('order', order.orderCode), { client: first.client, deferUpdate: vi.fn().mockResolvedValue(undefined) });
      const b = handler(next); await vi.waitFor(() => expect(qr).toHaveBeenCalledOnce());
      for (let step = 0; step < 10; step++) await Promise.resolve();
      now += 1000; finishFirst({ id: first.message.id }); await Promise.all([a, b]);
      const payload = next.editReply.mock.calls[0][0];
      const all = payload.components.flatMap(function visit(node) { return [node, ...(node.components || []).flatMap(visit)]; });
      expect(payload.files).toBeUndefined(); expect(payload.attachments).toEqual([]);
      expect(all.some(node => node.type === 12 || node.url || node.custom_id?.includes(':pay:'))).toBe(false);
      expect(JSON.stringify(payload.components)).toContain('Hóa đơn đã hết hạn');
      expect(qr).toHaveBeenCalledOnce(); expect(deps.getOrder).toHaveBeenCalledOnce();
      expect(deps.createPayment).not.toHaveBeenCalled(); expect(deps.confirmCheckout).not.toHaveBeenCalled();
    } finally { qr.mockRestore(); clock.mockRestore(); }
  });
  it.each(['PAYOS', 'WALLET'])('preserves the authoritative Dopermind source and paid amount in a %s fallback receipt', async method => {
    state.panel = { ...state.panel, provider: 'dopermind' };
    state.snapshot = { ...state.snapshot, provider: 'dopermind' };
    const deps = dependencies({ createPayment: vi.fn().mockResolvedValue({ provider: 'dopermind', orderCode: order.orderCode,
      method, paid: method === 'WALLET', status: method === 'WALLET' ? 'PROCESSING' : 'PENDING_PAYMENT', totalAmount: 55000,
      ...(method === 'PAYOS' ? { checkoutUrl: 'https://pay.payos.vn/web/owned-dopermind' } : {}) }),
      getOrder: vi.fn().mockRejectedValue(new Error('private-status-read-failure')) });
    const click = fixture(privateId('pay', 'CN_123456:' + method.toLowerCase()));
    await createSupplierAutobuyInteractionHandler(deps)(click);
    const output = JSON.stringify(click.editReply.mock.calls[0][0]);
    expect(output).toContain('Dopermind'); expect(output).not.toContain('CDK Việt Nam'); expect(output).toContain('55.000đ');
    expect(output).not.toContain('private-status-read-failure');
    expect(deps.getOrder).toHaveBeenCalledExactlyOnceWith({ guildId, customerId, provider: 'dopermind', orderCode: order.orderCode });
    expect(deps.createPayment).toHaveBeenCalledOnce();
  });
  it('shows paid preorders waiting for source funding with automatic resumption and no second payment action', async () => {
    const deps = dependencies({ createPayment: vi.fn().mockResolvedValue({ orderCode: order.orderCode, method: 'WALLET', paid: true, status: 'PROCESSING' }),
      getOrder: vi.fn().mockResolvedValue({ ...order, paymentStatus: 'PAID', status: 'PROCESSING', deliveryStatus: 'WAITING_SUPPLIER_FUNDS' }) });
    const interaction = fixture(privateId('pay', 'CN_123456:wallet'));
    await createSupplierAutobuyInteractionHandler(deps)(interaction);
    const payload = interaction.editReply.mock.calls[0][0];
    const text = JSON.stringify(payload.components);
    expect(text).toContain('Đã thanh toán · Chờ shop bổ sung nguồn');
    expect(text).toContain('không cần thanh toán lại hoặc tạo đơn mới');
    expect(text).toContain('Hệ thống tự mua và giao khi shop bổ sung nguồn');
    expect(text).not.toContain('supplier-autobuy:pay:');
    expect(text).not.toContain('chưa tạo mã QR');
    expect(payload.files).toBeUndefined();
    expect(deps.createPayment).toHaveBeenCalledTimes(1);
    expect(deps.acknowledgeDelivery).not.toHaveBeenCalled();
  });
  it.each(['order', 'orderselect'])('restores a persisted owned PayOS invoice on %s without requesting a new invoice', async action => {
    const deps = dependencies({ getOrder: vi.fn().mockResolvedValue({ ...order, payment: {
      method: 'PAYOS', paid: false, checkoutUrl: 'https://pay.payos.vn/web/existing', expiresAt: new Date(Date.now() + 3600000).toISOString(),
    } }) });
    const interaction = action === 'order' ? fixture(privateId('order', order.orderCode))
      : fixture(privateId('orderselect'), { isButton: () => false, isStringSelectMenu: () => true, values: [order.orderCode] });
    await createSupplierAutobuyInteractionHandler(deps)(interaction);
    const payload = interaction.editReply.mock.calls[0][0];
    expect(payload.files).toHaveLength(1);
    expect(JSON.stringify(payload.components)).toContain('attachment://payos-CN_123456.png');
    expect(JSON.stringify(payload.components)).toContain('https://pay.payos.vn/web/existing');
    expect(deps.createPayment).not.toHaveBeenCalled();
    expect(deps.getOrder).toHaveBeenCalledExactlyOnceWith({ client: interaction.client, ...context, orderCode: order.orderCode });
  });
  it('does not repeat a payment when the private acknowledgement or notification fails', async () => {
    const deps = dependencies(), interaction = fixture(privateId('pay', 'CN_123456:wallet'), { editReply: vi.fn().mockRejectedValue(new Error('raw-private-data')) });
    await createSupplierAutobuyInteractionHandler(deps)(interaction);
    expect(deps.createPayment).toHaveBeenCalledTimes(1);
    expect(interaction.followUp).not.toHaveBeenCalled();
    const failedAck = fixture(privateId('pay', 'CN_123456:wallet'), { deferReply: vi.fn().mockRejectedValue(new Error('expired')) });
    await createSupplierAutobuyInteractionHandler(deps)(failedAck);
    expect(deps.createPayment).toHaveBeenCalledTimes(1);
  });
  it('turns quote changes into a safe reselect notice without making an invoice or charge', async () => {
    const deps = dependencies({ confirmCheckout: vi.fn().mockRejectedValue(Object.assign(new Error('provider-key-private'), { code: 'SUPPLIER_QUOTE_CHANGED' })) });
    const interaction = fixture(privateId('confirm', quoteId));
    await createSupplierAutobuyInteractionHandler(deps)(interaction);
    const output = JSON.stringify(interaction.editReply.mock.calls);
    expect(output).toContain('Báo giá đã hết hạn hoặc thay đổi');
    expect(output).not.toContain('provider-key-private');
    expect(deps.createPayment).not.toHaveBeenCalled();
  });
  it.each([
    ['SUPPLIER_UNFUNDED', 'không thanh toán lại'],
    ['PAYMENT_METHOD_LOCKED', 'Đơn đã chọn một phương thức thanh toán'],
    ['PAYMENT_RECONCILIATION_REQUIRED', 'không thanh toán lại bằng QR cũ'],
  ])('shows a safe payment preflight notice for %s without retrying another method', async (code, message) => {
    const deps = dependencies({ createPayment: vi.fn().mockRejectedValue(Object.assign(new Error('provider-secret-private'), { code })) });
    const interaction = fixture(privateId('pay', 'CN_123456:wallet'));
    await createSupplierAutobuyInteractionHandler(deps)(interaction);
    const output = JSON.stringify(interaction.editReply.mock.calls);
    expect(output).toContain(message);
    if (code === 'SUPPLIER_UNFUNDED') expect(output).not.toMatch(/chưa tạo mã QR|chưa trừ|chưa mở bán/);
    expect(output).not.toContain('provider-secret-private');
    expect(deps.createPayment).toHaveBeenCalledOnce();
    expect(deps.getOrder).not.toHaveBeenCalled();
    expect(deps.confirmCheckout).not.toHaveBeenCalled();
  });
  it('previews cancellation privately and only mutates the owned order on confirmation', async () => {
    const deps = dependencies({ getOrder: vi.fn(async () => order), cancelOrder: vi.fn(async () => ({ ...order, status: 'CANCELLED' })) });
    const handle = createSupplierAutobuyInteractionHandler(deps);
    const ask = fixture(privateId('cancel', order.orderCode));
    await handle(ask);
    expect(JSON.stringify(ask.editReply.mock.calls)).toContain('Xác nhận hủy');
    expect(deps.cancelOrder).not.toHaveBeenCalled();
    const wrongOwner = fixture(privateId('void', order.orderCode), { user: { id: otherId } });
    await handle(wrongOwner);
    expect(deps.cancelOrder).not.toHaveBeenCalled();
    const approve = fixture(privateId('void', order.orderCode));
    await handle(approve);
    expect(deps.cancelOrder).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ guildId, customerId, provider: 'cdkvietnam', orderCode: order.orderCode }));
    expect(JSON.stringify(approve.editReply.mock.calls)).toContain('Đã hủy');
    expect(deps.createPayment).not.toHaveBeenCalled();
  });
  it('permits existing owned history and delivery while new sales are paused', async () => {
    state.snapshot.purchasesEnabled = false;
    const deps = dependencies(), handler = createSupplierAutobuyInteractionHandler(deps);
    const history = fixture(privateId('orders'));
    await handler(history);
    expect(deps.listOrders).toHaveBeenCalledExactlyOnceWith({ ...context, limit: 11, offset: 0, filter: 'all' });
    const pay = fixture(privateId('pay', 'CN_123456:wallet'));
    await handler(pay);
    expect(deps.createPayment).not.toHaveBeenCalled();
    expect(pay.reply).toHaveBeenCalledOnce();
  });
  it('retrieves credentials only as a private attachment and acknowledges delivery after a successful edit', async () => {
    const deps = dependencies(), interaction = fixture(privateId('delivery', 'CN_123456'));
    await createSupplierAutobuyInteractionHandler(deps)(interaction);
    expect(deps.getDelivery).toHaveBeenCalledOnce();
    expect(deps.prepareDeliveryPublication).toHaveBeenCalledExactlyOnceWith({ ...context, orderCode: 'CN_123456' });
    expect(deps.getDelivery).toHaveBeenLastCalledWith({ ...context, orderCode: 'CN_123456' });
    const payload = interaction.editReply.mock.calls[0][0];
    expect(JSON.stringify(payload.components)).not.toMatch(/secret-account|secret-password/);
    expect(JSON.stringify(payload.components)).toContain('BẮT ĐẦU SỬ DỤNG');
    expect(JSON.stringify(payload.components)).toContain('Nhận mã chưa đồng nghĩa đã kích hoạt thành công');
    expect(payload.files).toHaveLength(1);
    expect(payload.files[0].attachment.toString()).toBe('secret-account|secret-password');
    expect(deps.acknowledgeDelivery).toHaveBeenCalledExactlyOnceWith({ ...context, orderCode: 'CN_123456', messageId: '1569999999999999998', channelId });
    expect(interaction.editReply.mock.invocationCallOrder[0]).toBeLessThan(deps.acknowledgeDelivery.mock.invocationCallOrder[0]);
    expect(deps.createPayment).not.toHaveBeenCalled();
  });
  it('never acknowledges blocked private delivery and never exposes payload on an ownership rejection', async () => {
    const deps = dependencies(), interaction = fixture(privateId('delivery', 'CN_123456'), { editReply: vi.fn().mockRejectedValue(new Error('blocked')) });
    await createSupplierAutobuyInteractionHandler(deps)(interaction);
    expect(deps.acknowledgeDelivery).not.toHaveBeenCalled();
    const second = dependencies({ getDelivery: vi.fn().mockRejectedValue(Object.assign(new Error('raw-payload'), { code: 'OWNER_MISMATCH' })) });
    const forbidden = fixture(privateId('delivery', 'CN_123456'));
    await createSupplierAutobuyInteractionHandler(second)(forbidden);
    expect(forbidden.editReply.mock.calls[0][0]).not.toHaveProperty('files');
    expect(JSON.stringify(forbidden.editReply.mock.calls)).not.toContain('raw-payload');
    expect(second.acknowledgeDelivery).not.toHaveBeenCalled();
  });
  it('opens a bounded quantity modal without acknowledging a purchase or charge', async () => {
    const deps = dependencies(), interaction = fixture(privateId('qty', productKey));
    await createSupplierAutobuyInteractionHandler(deps)(interaction);
    expect(interaction.showModal).toHaveBeenCalledOnce();
    expect(JSON.stringify(interaction.showModal.mock.calls)).toContain('qtymodal');
    expect(interaction.deferReply).not.toHaveBeenCalled();
    expect(deps.prepareCheckout).not.toHaveBeenCalled();
  });
  it.each(['0', '11', '100', '-1', '1e2', '', 'nan'])('rejects invalid quantities before preparing a quote (%s)', async value => {
    const deps = dependencies(), interaction = fixture(privateId('qtymodal', productKey), { message: undefined, isButton: () => false, isModalSubmit: () => true, fields: { getTextInputValue: () => value } });
    await createSupplierAutobuyInteractionHandler(deps)(interaction);
    expect(deps.prepareCheckout).not.toHaveBeenCalled();
    expect(JSON.stringify(interaction.editReply.mock.calls)).toContain('Số lượng hợp lệ');
  });
  it('prepares the exact selected quantity after modal submission', async () => {
    const deps = dependencies(), interaction = fixture(privateId('qtymodal', productKey), { message: undefined, isButton: () => false, isModalSubmit: () => true, fields: { getTextInputValue: () => '10' } });
    await createSupplierAutobuyInteractionHandler(deps)(interaction);
    expect(deps.prepareCheckout).toHaveBeenCalledExactlyOnceWith({ ...context, productKey, quantity: 10 });
  });
  it('requires fresh Admin permissions on both price modal opening and submission', async () => {
    const deps = dependencies(), handler = createSupplierAutobuyInteractionHandler(deps);
    const opening = fixture(privateId('editprice', productKey));
    await handler(opening);
    expect(opening.showModal).not.toHaveBeenCalled();
    expect(opening.reply).toHaveBeenCalledOnce();
    const submission = fixture(privateId('pricemodal', productKey), { message: undefined, isButton: () => false, isModalSubmit: () => true, fields: { getTextInputValue: () => '65000' } });
    await handler(submission);
    expect(deps.setPrice).not.toHaveBeenCalled();
    expect(deps.canManage).toHaveBeenCalledTimes(2);
  });
  it('persists an approved Admin price through the server-side guard and passes no client quote cost', async () => {
    const deps = dependencies({ canManage: vi.fn().mockResolvedValue(true) });
    const interaction = fixture(privateId('pricemodal', productKey), { message: undefined, isButton: () => false, isModalSubmit: () => true, fields: { getTextInputValue: () => '65000' } });
    await createSupplierAutobuyInteractionHandler(deps)(interaction);
    expect(deps.setPrice).toHaveBeenCalledExactlyOnceWith({ client: interaction.client, guildId, provider: 'cdkvietnam', productKey, priceVnd: 65000, actorId: customerId });
    expect(JSON.stringify(interaction.editReply.mock.calls)).toContain('Đã cập nhật giá');
  });
  it('uses a forced fresh guild member lookup for the default Admin guard', async () => {
    const deps = dependencies(); delete deps.canManage;
    const interaction = fixture(privateId('editprice', productKey), { guild: { members: { fetch: vi.fn().mockResolvedValue({ id: customerId, permissions: new PermissionsBitField(['ManageGuild']) }) } } });
    await createSupplierAutobuyInteractionHandler(deps)(interaction);
    expect(interaction.guild.members.fetch).toHaveBeenCalledExactlyOnceWith({ user: customerId, force: true });
    expect(interaction.showModal).toHaveBeenCalledOnce();
  });
});
