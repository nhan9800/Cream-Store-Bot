import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'cenar-queue-test-'));
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { followUpView, workSummary } from '../src/services/followUp.js';
let db;
const orig = {...process.env};
const now=Date.parse('2026-12-23T13:30:00+07:00');
const read=(role='admin')=>followUpView(db,'g',{id:'me',role},now);
beforeAll(async()=>{
  process.env.ENV_FILE=path.join(tmp,'no-env');
  process.env.DATABASE_PATH=path.join(tmp,'queue.sqlite');
  process.env.GUILD_ID='g';
  process.env.ENCRYPTION_KEY='isolated-review-test';
  const database=await import('../src/database/db.js');
  db=database.db;
  database.initDatabase();
  (await import('../src/services/geminiRefundService.js')).ensureRefundCases(db);
  (await import('../src/services/refundLedgerService.js')).ensureRefundLedger(db);
});
afterAll(()=>{db?.close();process.env=orig;fs.rmSync(tmp,{recursive:true,force:true});});
beforeEach(()=>{
  db.exec("DELETE FROM wallet_transactions; DELETE FROM order_refund_cases; DELETE FROM order_refunds; DELETE FROM payment_events; DELETE FROM orders; DELETE FROM tickets;");
});
function insert(i,status='PROCESSING'){
  const c='CN_'+(710000+i);
  db.prepare(`INSERT INTO tickets(id,ticket_code,guild_id,channel_id,customer_id,opened_by_id,status,ticket_type,related_order_code)
    VALUES(?,?,'g',?,'u','u',?,?,?)`).run(i,'TKT_'+i,'c'+i,status==='PROCESSING'?'CLOSED':'OPEN',status==='PROCESSING'?'ORDER':'WARRANTY',c);
  db.prepare(`INSERT INTO orders(order_code,guild_id,ticket_id,ticket_channel_id,customer_id,product_name,total_amount,amount_paid,payment_status,status,status_changed_at,created_at,created_by_id,order_log_channel_id)
    VALUES(?,'g',?,?,'u','gemini6m',200000,200000,'PAID',?,'2026-12-20','2026-11-30','staff','log')`).run(c,i,'c'+i,status);
  db.prepare("INSERT INTO payment_events(order_code,amount,provider,transaction_id) VALUES(?,200000,'test',?)").run(c,'tx'+i);
  if(status==='REFUND_PENDING') db.prepare(`INSERT INTO order_refund_cases(id,guild_id,order_code,customer_id,stage,quote_json,quote_revision,pending_status_at,created_at,updated_at)
    VALUES(?,'g',?,'u','AWAITING_DETAILS',?,2,'2026-12-20','2026-12-20','2026-12-20')`)
    .run('r'+i,c,JSON.stringify({paid:200000,usageDeduction:50000,fee:60000,refund:90000}));
}
it('groups the actual source tickets and never uses another buyer, another store or a different order as proof',()=>{
  [1,2,3,4,5].forEach(i=>insert(i));
  db.exec(`UPDATE tickets SET status='OPEN' WHERE id=2;
    UPDATE tickets SET customer_id='other' WHERE id=3;
    UPDATE tickets SET guild_id='other' WHERE id=4;
    UPDATE orders SET delivered_at='2026-12-21' WHERE ticket_id=5;
    UPDATE payment_events SET amount=1 WHERE transaction_id='tx2';`);
  const view=read();
  expect(view.reviewReady).toBe(true);
  const reviews=view.rows.sort((a,b)=>a.code.localeCompare(b.code)).map(r=>r.review);
  expect(reviews.map(r=>r.ticketState)).toEqual(['closed','open','missing','missing','closed']);
  expect(reviews[0]).toMatchObject({paymentMatched:true,deliveryTrace:false});
  expect(reviews[1].paymentMatched).toBe(false);
  expect(reviews[4].deliveryTrace).toBe(true);
  expect(workSummary(db,'g',now,[]).priority).toMatchObject({closed:2,open:1,needsLink:2});
});
it('checks the accepted revision, receipts, current pending state and previous refunds without exporting payment details',()=>{
  for(let i=1;i<=7;i++)insert(i,'REFUND_PENDING');
  db.exec(`UPDATE order_refund_cases SET stage='READY_TO_PAY',accepted_at='2026-12-20',bank_encrypted='PRIVATE_TEST',accepted_quote_revision=2 WHERE id IN ('r1','r3');
    UPDATE order_refund_cases SET accepted_quote_revision=1 WHERE id='r3';
    UPDATE order_refund_cases SET pending_status_at='old' WHERE id='r4';
    UPDATE payment_events SET amount=40000 WHERE transaction_id='tx5';
    UPDATE order_refund_cases SET quote_json='malformed' WHERE id='r6';
    INSERT INTO order_refunds(order_code,guild_id,paid_amount,refund_amount,retained_amount,reason_code,source,refunded_at,created_at)
      VALUES('CN_710007','g',200000,90000,110000,'OTHER','TEST','2026-12-21','2026-12-21');
    INSERT INTO tickets(id,ticket_code,guild_id,channel_id,customer_id,opened_by_id,status,ticket_type,related_order_code)
      VALUES(8,'TKT_8','g','c8','u','u','OPEN','WARRANTY','CN_710001');`);
  const changes=db.prepare('SELECT total_changes() n').get().n;
  const view=read();
  expect(view.reviewReady).toBe(true);
  const review=i=>view.rows.find(r=>r.code==='CN_'+(710000+i)).review;
  expect(review(1)).toMatchObject({state:'confirmed',quote:{paid:200000,refund:90000}});
  expect(review(2).state).toBe('waiting');
  expect([3,4,5,6,7].map(i=>review(i).issue)).toEqual(['revision','case','receipt','amount','ledger']);
  expect(workSummary(db,'g',now,[]).priority).toMatchObject({pending:6,waiting:1,confirmed:1,check:4});
  expect(JSON.stringify(view)).not.toContain('PRIVATE_TEST');
  expect(read('staff').rows.every(r=>!r.review.quote)).toBe(true);
  expect(db.prepare('SELECT total_changes() n').get().n).toBe(changes);
});

it('reconciles wallet debits separately, rejecting missing, ambiguous or unrelated receipts',()=>{
  for(let i=1;i<=7;i++) insert(i);
  db.exec(`UPDATE orders SET payment_provider='WALLET' WHERE order_code<>'CN_710007';
    DELETE FROM payment_events WHERE order_code NOT IN ('CN_710006','CN_710007');`);
  const debit=db.prepare("INSERT INTO wallet_transactions(guild_id,customer_id,amount,type,related_code,created_at) VALUES(?,?,?,?,?,'2026-12-01')");
  debit.run('g','u',-200000,'PAYMENT','CN_710001');
  debit.run('g','u',-200000,'PAY_ORDER','CN_710002');
  debit.run('g','u',-100000,'PAYMENT','CN_710003');
  debit.run('g','other',-200000,'PAYMENT','CN_710004');
  debit.run('other','u',-200000,'PAYMENT','CN_710005');
  debit.run('g','u',-200000,'PAYMENT','CN_710006');
  debit.run('g','u',-200000,'PAYMENT','CN_710007');
  const rows=read().rows.sort((a,b)=>a.code.localeCompare(b.code));
  expect(rows.map(r=>r.review.paymentMatched)).toEqual([true,true,false,false,false,false,false]);
});
