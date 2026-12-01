import { beforeEach, afterEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ payos: vi.fn(), vietqr: vi.fn(), sync: vi.fn(), confirm: vi.fn(),reprice:vi.fn(),manager:true,order:null }));
vi.mock('../src/services/paymentService.js', () => ({ sendOrRefreshPaymentQr: mocks.payos,
  sendVietQRPayment: mocks.vietqr, syncPaymentStatusFromPayOS: mocks.sync,
  confirmOrderPaidManually: mocks.confirm,repriceOrderPaymentQr:mocks.reprice, getLatestOrderForTicket: () => mocks.order }));
vi.mock('../src/services/orderService.js', () => ({ getOrderByCode: () => mocks.order }));
vi.mock('../src/utils/emojiHelper.js', () => ({ createEmojiResolver: () => () => '' }));
vi.mock('../src/services/guildConfigService.js',()=>({getGuildConfig:()=>({})}));
vi.mock('../src/utils/permissions.js',()=>({assertStaffCapability:()=>mocks.manager}));
vi.mock('../src/services/notificationService.js',()=>({updateOrderLogMessage:vi.fn().mockResolvedValue(null)}));
vi.mock('../src/services/adminOrderCenterService.js',()=>({scheduleAdminOrderCenterRefresh:vi.fn()}));
import { execute,parseQrAmount } from '../src/commands/qr.js';
beforeEach(()=>{vi.clearAllMocks();mocks.manager=true;mocks.order={order_code:'CN_123456',guild_id:'fixture-guild',status:'PENDING_PAYMENT',payment_status:'UNPAID',total_amount:99000};
  mocks.payos.mockResolvedValue({});mocks.vietqr.mockResolvedValue({});mocks.reprice.mockResolvedValue({before:mocks.order,order:{...mocks.order,total_amount:70000},changed:true});});
afterEach(()=>vi.restoreAllMocks());
const interactionFor=(strings={},bools={})=>({guildId:'fixture-guild',channelId:'fixture',user:{id:'manager'},client:{},
 guild:{id:'fixture-guild',members:{fetch:vi.fn().mockResolvedValue({})}},deferReply:vi.fn(),editReply:vi.fn(),
 options:{getBoolean:n=>bools[n]??false,getString:n=>({provider:'payos',ma_don:'CN_123456',...strings})[n]??null}});

it('does not replace a valid PayOS invoice with VietQR when only Discord delivery failed', async () => {
  mocks.payos.mockRejectedValueOnce(Object.assign(new Error('Hóa đơn PayOS vẫn được giữ nguyên.'), { code: 'PAYMENT_DELIVERY_FAILED' }));
  const interaction = interactionFor();
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    await execute(interaction);
    expect(mocks.payos).toHaveBeenCalledTimes(1);
    expect(mocks.vietqr).not.toHaveBeenCalled();
    expect(mocks.confirm).not.toHaveBeenCalled();
    expect(interaction.editReply.mock.lastCall[0]).toContain('Hóa đơn PayOS vẫn được giữ nguyên');
  } finally { log.mockRestore(); }
});

it('applies 99k→70k before generating the QR without marking payment received',async()=>{
 const interaction=interactionFor({so_tien:'70k'});await execute(interaction);
 expect(mocks.reprice).toHaveBeenCalledWith({guild:interaction.guild,orderCode:'CN_123456',amount:70000,actorId:'manager',provider:'payos'});
 expect(mocks.payos).toHaveBeenCalledWith(expect.objectContaining({expectedOrder:expect.objectContaining({total_amount:70000})}));
 expect(mocks.reprice.mock.invocationCallOrder[0]).toBeLessThan(mocks.payos.mock.invocationCallOrder[0]);
 expect(mocks.confirm).not.toHaveBeenCalled();expect(mocks.vietqr).not.toHaveBeenCalled();
 expect(interaction.editReply.mock.lastCall[0]).toContain('99.000 VND');expect(interaction.editReply.mock.lastCall[0]).toContain('70.000 VND');
});
it('does not use VietQR fallback after a repriced invoice create fails',async()=>{
 const interaction=interactionFor({so_tien:'70000'});mocks.payos.mockRejectedValueOnce(new Error('provider timeout'));
 await execute(interaction);expect(mocks.vietqr).not.toHaveBeenCalled();expect(mocks.confirm).not.toHaveBeenCalled();
 expect(interaction.editReply.mock.lastCall[0]).toContain('Giá đã lưu **70.000 VND**');
});
it('does not create a new bill when retiring the old card fails',async()=>{
 mocks.reprice.mockResolvedValueOnce({before:mocks.order,order:{...mocks.order,total_amount:70000},changed:true,deliveryWarning:'old card unavailable'});
 const interaction=interactionFor({so_tien:'70k'});await execute(interaction);expect(mocks.payos).not.toHaveBeenCalled();expect(mocks.vietqr).not.toHaveBeenCalled();
});
it('rejects cross-guild orders and manager permission overrides at runtime',async()=>{
 const interaction=interactionFor({so_tien:'70k'});mocks.order.guild_id='other';await execute(interaction);expect(mocks.reprice).not.toHaveBeenCalled();
 mocks.order.guild_id='fixture-guild';mocks.manager=false;await execute(interaction);expect(mocks.reprice).not.toHaveBeenCalled();expect(mocks.payos).not.toHaveBeenCalled();
});
it.each(['0','-70k','abc70k','70.0000','7e4','9007199254740993',''])('rejects invalid amount %s without any financial operation',async value=>{
 const interaction=interactionFor({so_tien:value});await execute(interaction);expect(mocks.reprice).not.toHaveBeenCalled();expect(mocks.confirm).not.toHaveBeenCalled();expect(mocks.payos).not.toHaveBeenCalled();
});
it.each([['70k',70000],['70.5k',70500],['70000',70000],['70.000',70000],['70,000',70000],['70 000 đ',70000]])('parses explicit money format %s', (value,expected)=>expect(parseQrAmount(value)).toBe(expected));
it('keeps manual confirmation separate from price correction',async()=>{
 mocks.confirm.mockResolvedValueOnce(mocks.order);const interaction=interactionFor({so_tien:'99k'},{xac_nhan_tay:true});await execute(interaction);
 expect(mocks.confirm).toHaveBeenCalledWith(interaction.guild,'CN_123456',99000);expect(mocks.reprice).not.toHaveBeenCalled();
});
it('refuses an amount combined with PayOS sync',async()=>{
 const interaction=interactionFor({so_tien:'70k'},{dong_bo_payos:true});await execute(interaction);expect(mocks.sync).not.toHaveBeenCalled();expect(mocks.reprice).not.toHaveBeenCalled();
});
