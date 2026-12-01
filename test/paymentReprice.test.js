import fs from 'node:fs';
import crypto from 'node:crypto';
import {beforeAll,afterAll,afterEach,describe,it,expect,vi} from 'vitest';
vi.hoisted(()=>Object.assign(process.env,{ENV_FILE:'.env.reprice-fixture-absent',DATABASE_PATH:`./data/test-qr-reprice-${process.pid}.sqlite`,
  PAYOS_CLIENT_ID:'synthetic',PAYOS_API_KEY:'synthetic',PAYOS_CHECKSUM_KEY:'synthetic-checksum',PUBLIC_BASE_URL:'https://fixture.example'}));
import {db,initDatabase} from '../src/database/db.js';
import {createTicket} from '../src/services/ticketService.js';
import {createOrder,getOrderByCode,markOrderPaid} from '../src/services/orderService.js';
import {repriceOrderPaymentQr,sendOrRefreshPaymentQr,sendVietQRPayment,createOrLoadPayOSLink,handlePayOSWebhook} from '../src/services/paymentService.js';
import {upsertGuildConfig} from '../src/services/guildConfigService.js';
import * as bookingLedger from '../src/services/bookingLedgerService.js';
let seq=0;
beforeAll(()=>initDatabase());
afterEach(()=>vi.restoreAllMocks());
afterAll(()=>{db.close();for(const suffix of ['','-wal','-shm'])fs.rmSync(process.env.DATABASE_PATH+suffix,{force:true});});
function fixture(){
 const code=`CN_${690000+ ++seq}`,guildId=`fixture-reprice-${seq}`;
 const ticket=createTicket({guildId,channelId:`ticket-${code}`,customerId:'fixture-customer',openedById:'fixture-customer',ticketType:'ORDER'});
 createOrder({orderCode:code,guildId,ticketId:ticket.id,ticketChannelId:ticket.channel_id,customerId:ticket.customer_id,
  createdById:'fixture-manager',productName:'Synthetic test package',quantity:1,totalAmount:99000,durationMonths:1,orderLogChannelId:'fixture-log'});
 const message={id:`message-${code}`,author:{id:'fixture-bot'},edit:vi.fn()};message.edit.mockResolvedValue(message);
 const channel={isTextBased:()=>true,messages:{fetch:vi.fn().mockResolvedValue(message)},send:vi.fn().mockResolvedValue(message)};
 const guild={id:guildId,client:{user:message.author},channels:{fetch:vi.fn().mockResolvedValue(channel)}};
 db.prepare(`UPDATE orders SET payment_link_id=?,payment_checkout_url=?,payment_qr_code=?,payment_message_id=?,payment_expired_at=? WHERE order_code=?`)
  .run(`old-${code}`,`https://pay.payos.vn/web/old-${code}`,'000201SYNTHETIC-OLD',message.id,new Date(Date.now()+3600000).toISOString(),code);
 return {order:getOrderByCode(code),message,channel,guild};
}
function provider(f,changes={}){
 const state={status:'PENDING',amountPaid:0,transactions:[],...changes};
 const fetch=vi.spyOn(globalThis,'fetch').mockImplementation(async(url,options)=>{
  if(url.endsWith('/cancel')){state.status='CANCELLED';state.afterCancel?.();return Response.json({code:'00',data:{id:f.order.payment_link_id,orderCode:f.order.payos_order_code,amount:99000,...state}});}
  if(options.method==='GET')return Response.json({code:'00',data:{id:f.order.payment_link_id,orderCode:f.order.payos_order_code,amount:99000,...state}});
  if(options.method==='POST'&&url.endsWith('/payment-requests')){const p=JSON.parse(options.body);return Response.json({code:'00',data:{id:`new-${p.orderCode}`,orderCode:p.orderCode,amount:p.amount,status:'PENDING',qrCode:'000201SYNTHETIC-NEW',checkoutUrl:`https://pay.payos.vn/web/new-${p.orderCode}`}});}
  throw new Error('Unexpected network operation');
 });return {fetch,state};
}
const change=(f,amount=70000,extra={})=>repriceOrderPaymentQr({guild:f.guild,orderCode:f.order.order_code,actorId:'fixture-manager',amount,...extra});
const noPaidEffects=f=>{expect(getOrderByCode(f.order.order_code)).toMatchObject({payment_status:'UNPAID',amount_paid:0});
 expect(db.prepare('SELECT count(*) n FROM payment_events WHERE order_code=?').get(f.order.order_code).n).toBe(0);};

describe('unpaid QR price correction',()=>{
 it('verifies cancellation, changes 99k to70k atomically and replaces the same QR card',async()=>{
  const f=fixture(),p=provider(f);const result=await change(f);
  expect(p.fetch.mock.calls.map(c=>c[1].method)).toEqual(['GET','POST','GET']);
  expect(result.order).toMatchObject({order_code:f.order.order_code,total_amount:70000,payment_link_id:null,payment_message_id:f.message.id,payment_expired_at:null});
  expect(result.order.payos_order_code).not.toBe(f.order.payos_order_code);
  expect(JSON.stringify(f.message.edit.mock.lastCall[0])).not.toContain('attachment://');
  await sendOrRefreshPaymentQr({guild:f.guild,orderCode:f.order.order_code,expectedOrder:result.order});
  const posted=JSON.stringify(f.message.edit.mock.lastCall[0]);expect(posted).toContain('70.000');expect(posted).not.toContain('99.000');
  expect(f.channel.send).not.toHaveBeenCalled();expect(p.fetch).toHaveBeenCalledTimes(4);
  expect(JSON.parse(p.fetch.mock.calls[3][1].body).amount).toBe(70000);
  expect(db.prepare('SELECT old_amount,new_amount FROM payment_amount_revisions WHERE order_code=?').get(f.order.order_code)).toEqual({old_amount:99000,new_amount:70000});
  expect(db.prepare("SELECT count(*) n FROM staff_logs WHERE related_order_code=? AND action='ORDER_PAYMENT_AMOUNT_CHANGED'").get(f.order.order_code).n).toBe(1);noPaidEffects(f);
 });
 it('reuses the same invoice for an equal-amount retry without more cancellation or revisions',async()=>{
  const f=fixture(),p=provider(f);await change(f);await sendOrRefreshPaymentQr({guild:f.guild,orderCode:f.order.order_code});
  const first=getOrderByCode(f.order.order_code),calls=p.fetch.mock.calls.length;
  const result=await change(f);await sendOrRefreshPaymentQr({guild:f.guild,orderCode:f.order.order_code,expectedOrder:result.order});
  expect(result.changed).toBe(false);expect(getOrderByCode(f.order.order_code).payment_link_id).toBe(first.payment_link_id);expect(p.fetch.mock.calls.length).toBe(calls);
 });
 it.each([{payment_status:'PAID'},{status:'REFUND_PENDING'},{status:'CANCELLED'},{status:'COMPLETED'},{amount_paid:1000},{fulfillment_mode:'SUPPLIER'}])('blocks protected order %j before contacting PayOS',async fields=>{
  const f=fixture(),p=provider(f);for(const [key,val] of Object.entries(fields))db.prepare(`UPDATE orders SET ${key}=? WHERE order_code=?`).run(val,f.order.order_code);
  await expect(change(f)).rejects.toBeTruthy();expect(p.fetch).not.toHaveBeenCalled();expect(getOrderByCode(f.order.order_code).total_amount).toBe(99000);
 });
 it('blocks an order from another guild',async()=>{const f=fixture(),p=provider(f);f.guild.id='other';await expect(change(f)).rejects.toMatchObject({code:'ORDER_NOT_FOUND'});expect(p.fetch).not.toHaveBeenCalled();});
 it.each([{amountPaid:1000},{amountPaid:null},{amountPaid:false},{transactions:[{amount:1000,reference:'partial'}]},{status:'PAID'},{status:'PROCESSING'},{id:'foreign-link'},{amount:98000}])('preserves old price and bill for unresolved provider state %j',async info=>{
  const f=fixture(),p=provider(f,info);await expect(change(f)).rejects.toBeTruthy();expect(getOrderByCode(f.order.order_code)).toEqual(f.order);expect(p.fetch).toHaveBeenCalledTimes(1);
 });
 it('does not treat a cancellation timeout as permission to clear the invoice',async()=>{
  const f=fixture(),p=provider(f);p.fetch.mockImplementationOnce(async()=>Response.json({code:'00',data:{id:f.order.payment_link_id,orderCode:f.order.payos_order_code,amount:99000,amountPaid:0,status:'PENDING'}})).mockRejectedValueOnce(new Error('timeout'));
  await expect(change(f)).rejects.toThrow('timeout');expect(getOrderByCode(f.order.order_code)).toEqual(f.order);
 });
 it('preserves payment received during cancellation instead of lowering the paid amount',async()=>{
  const f=fixture();provider(f,{afterCancel:()=>markOrderPaid(f.order.order_code,{amountPaid:99000,transactionId:'fixture-paid-during-cancel'})});
  await expect(change(f)).rejects.toMatchObject({code:'PAYMENT_RECONCILIATION_REQUIRED'});expect(getOrderByCode(f.order.order_code)).toMatchObject({total_amount:99000,payment_status:'PAID',amount_paid:99000});
 });
 it('detects concurrent changes after provider cancellation and never overwrites them',async()=>{
  const f=fixture();provider(f,{afterCancel:()=>db.prepare('UPDATE orders SET total_amount=80000 WHERE order_code=?').run(f.order.order_code)});
  await expect(change(f)).rejects.toMatchObject({code:'PAYMENT_REPRICE_CONFLICT'});expect(getOrderByCode(f.order.order_code).total_amount).toBe(80000);
 });
 it('serializes repeated corrections so the same70k request is applied once',async()=>{
  const f=fixture(),p=provider(f);const results=await Promise.all([change(f),change(f)]);expect(results.map(r=>r.changed)).toEqual([true,false]);expect(p.fetch).toHaveBeenCalledTimes(3);
 });
 it('cannot create a stale99k invoice from a queued pre-correction snapshot',async()=>{
  const f=fixture(),p=provider(f);await change(f);const calls=p.fetch.mock.calls.length;
  await expect(createOrLoadPayOSLink(f.order)).rejects.toMatchObject({code:'PAYMENT_IDENTITY_MISMATCH'});expect(p.fetch.mock.calls.length).toBe(calls);
 });
 it('rejects a stale expected price before sending another manager correction',async()=>{
  const f=fixture(),p=provider(f),old=(await change(f)).order;
  db.prepare('UPDATE orders SET total_amount=80000 WHERE order_code=?').run(f.order.order_code);
  await expect(sendOrRefreshPaymentQr({guild:f.guild,orderCode:f.order.order_code,expectedOrder:old})).rejects.toMatchObject({code:'PAYMENT_IDENTITY_MISMATCH'});expect(p.fetch).toHaveBeenCalledTimes(3);
 });
 it('keeps committed70k and retries retirement when Discord cannot edit the old card',async()=>{
  const f=fixture(),p=provider(f);f.message.edit.mockRejectedValueOnce(new Error('permission denied'));const result=await change(f);
  expect(result.deliveryWarning).toContain('chưa thay được');expect(getOrderByCode(f.order.order_code).total_amount).toBe(70000);
  const again=await change(f);expect(again.deliveryWarning).toBeUndefined();expect(again.changed).toBe(false);expect(p.fetch).toHaveBeenCalledTimes(3);noPaidEffects(f);
 });
 it('supports a manual VietQR70k replacement in the same card, never marking it paid',async()=>{
  const f=fixture();db.prepare("UPDATE orders SET payment_provider='VIETQR',payment_link_id=NULL,payment_checkout_url=NULL WHERE order_code=?").run(f.order.order_code);
  upsertGuildConfig({guild_id:f.guild.id,ticket_category_id:'fixture-cat',order_log_channel_id:'fixture-log',feedback_channel_id:'fixture-feedback',
    bank_alias:'FIXTURE',bank_bin:'970422',bank_account_no:'000000000',bank_account_name:'NONPAYABLE TEST'});
  const fetch=vi.spyOn(globalThis,'fetch').mockResolvedValue(new Response(new Uint8Array([137,80,78,71])));
  const result=await change(f,70000,{provider:'vietqr'});expect(fetch).not.toHaveBeenCalled();
  await sendVietQRPayment({guild:f.guild,orderCode:f.order.order_code,expectedOrder:result.order});
  expect(fetch.mock.calls[0][0]).toContain('amount=70000');expect(f.channel.send).not.toHaveBeenCalled();
  expect(getOrderByCode(f.order.order_code)).toMatchObject({total_amount:70000,payment_provider:'VIETQR'});noPaidEffects(f);
 });
 it.each(['missing-code','foreign-link'])('does not accept human CN_ fallback for a repriced %s receipt',async type=>{
  const f=fixture();provider(f);await change(f);await sendOrRefreshPaymentQr({guild:f.guild,orderCode:f.order.order_code});
  const saved=getOrderByCode(f.order.order_code);
  const data={...(type==='missing-code'?{}:{orderCode:saved.payos_order_code,paymentLinkId:'foreign'}),amount:70000,description:f.order.order_code,reference:`fixture-${type}-${seq}`,code:'00'};
  const canonical=Object.keys(data).sort().map(k=>`${k}=${data[k]}`).join('&');const signature=crypto.createHmac('sha256',process.env.PAYOS_CHECKSUM_KEY).update(canonical).digest('hex');
  const response=await handlePayOSWebhook({client:{},body:{success:true,code:'00',data,signature}});
  expect(response.body.message).toContain('manual reconciliation');noPaidEffects(f);
 });
 it('retains a late signed old-QR receipt for review without paying or delivering the new price',async()=>{
  const f=fixture();provider(f);await change(f);
  const data={orderCode:f.order.payos_order_code,amount:99000,description:f.order.order_code,paymentLinkId:f.order.payment_link_id,reference:'fixture-retired-transfer',code:'00'};
  const canonical=Object.keys(data).sort().map(k=>`${k}=${data[k]}`).join('&');const signature=crypto.createHmac('sha256',process.env.PAYOS_CHECKSUM_KEY).update(canonical).digest('hex');
  const request={client:{},body:{success:true,code:'00',data,signature}};
  const result=await handlePayOSWebhook(request);expect(result.body.message).toContain('manual reconciliation');await handlePayOSWebhook(request);
  expect(db.prepare('SELECT count(*) n FROM retired_qr_receipts WHERE order_code=?').get(f.order.order_code).n).toBe(1);noPaidEffects(f);
  await expect(change(f,60000)).rejects.toMatchObject({code:'PAYMENT_RECONCILIATION_REQUIRED'});
 });
 it('refuses an immutable Booking invoice before provider cancellation',async()=>{
  const f=fixture(),p=provider(f);vi.spyOn(bookingLedger,'getBookingInvoiceForOrder').mockReturnValue({id:1,amount:99000,status:'PENDING'});
  await expect(change(f)).rejects.toMatchObject({code:'PAYMENT_METHOD_LOCKED'});expect(p.fetch).not.toHaveBeenCalled();
 });
 it('accepts the correct new70k signed receipt and keeps the original CN_ order',async()=>{
  const f=fixture();provider(f);await change(f);await sendOrRefreshPaymentQr({guild:f.guild,orderCode:f.order.order_code});
  const saved=getOrderByCode(f.order.order_code);
  const data={orderCode:saved.payos_order_code,paymentLinkId:saved.payment_link_id,amount:70000,description:saved.payment_code,reference:'fixture-correct-new-transfer',code:'00'};
  const canonical=Object.keys(data).sort().map(k=>`${k}=${data[k]}`).join('&');const signature=crypto.createHmac('sha256',process.env.PAYOS_CHECKSUM_KEY).update(canonical).digest('hex');
  const response=await handlePayOSWebhook({client:{guilds:{fetch:vi.fn().mockResolvedValue(null)}},body:{success:true,code:'00',data,signature}});
  expect(response.status).toBe(200);expect(getOrderByCode(f.order.order_code)).toMatchObject({order_code:f.order.order_code,total_amount:70000,amount_paid:70000,payment_status:'PAID'});
  expect(db.prepare('SELECT count(*) n FROM retired_qr_receipts WHERE order_code=?').get(f.order.order_code).n).toBe(0);
 });
});
