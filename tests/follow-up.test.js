import {it,expect,beforeEach,afterEach} from 'vitest';
import Database from 'better-sqlite3';
import {workRows,followUpView,saveFollowUp,nitroMilestones,workSummary} from '../src/services/followUp.js';

const now = Date.parse('2026-12-23T01:00:00Z'), hr=3600000;
const manager={id:'a',role:'admin'}, staff={id:'b',role:'staff'};
let db;
function insert(id,status,product,hours=72,guild='g') {
  db.prepare('INSERT INTO orders VALUES(?,?,?,?,?,?,?,?,?,?)').run(id,'CN_'+id,product,guild,status,
    new Date(now-hours*hr).toISOString(),null,'u',99,'1010');
}
beforeEach(()=>{
  db=new Database(':memory:');
  db.exec(`CREATE TABLE orders(id,order_code,product_name,guild_id,status,created_at,status_changed_at,customer_id,ticket_id,claimed_by_id);
    CREATE TABLE tickets(id,ticket_code,ticket_subject,guild_id,customer_id,status,ticket_type,related_order_code,created_at);
    CREATE TABLE gemini_warranty_survey_responses(ticket_id,order_code);
    CREATE TABLE web_users(id,role,discord_id,display_name,discord_username);
    CREATE TABLE customer_flags(customer_id,guild_id,is_blacklisted);
    CREATE TABLE admin_follow_up(guild_id,task,owner,stage,deadline,version,actor,updated_at,PRIMARY KEY(guild_id,task));
    INSERT INTO web_users VALUES ('a','admin','1010','Manager',NULL),('b','staff',NULL,'Colleague',NULL),
      ('c','staff',NULL,'Blocked',NULL),('d','member',NULL,'Customer',NULL);
    INSERT INTO customer_flags VALUES('c','WEB',1);`);
});
afterEach(()=>db.close());
it('counts elapsed hours once across VN day boundaries and ignores closed orders and other stores',()=>{
  [23,24,71,72,167,168].forEach((h,i)=>insert(i,'PROCESSING','Product',h));
  insert(7,'COMPLETED','Product'); insert(8,'PROCESSING','Product',99,'other');
  const rows=workRows(db,'g',now);
  expect(rows.map(r=>r.band).sort()).toEqual(['24h','24h','3d','3d','7d','new']);
  expect(workSummary(db,'g',now,[])).toMatchObject({day:2,three:2,week:1,unassigned:6});
});
it('tracks only matching warranty cases, without confusing the buyer or duplicating open orders',()=>{
  insert(1,'WARRANTY_OPEN','<:ok:234> spo3m');
  insert(2,'COMPLETED','gemini6m');insert(3,'WARRANTY','Netflix');
  db.exec(`INSERT INTO tickets VALUES (1,'TKT_1','','g','u','OPEN','WARRANTY','CN_1','2026-12-01'),
   (2,'TKT_2','','g','u','OPEN','SUPPORT','CN_2','2026-12-04'),
   (3,'TKT_3','','g','x','OPEN','WARRANTY','CN_2','2026-12-04'),
   (4,'TKT_4','Gemini','g','z','OPEN','WARRANTY',NULL,'2026-12-04');
   INSERT INTO gemini_warranty_survey_responses VALUES(2,'CN_2');`);
  const rows=workRows(db,'g',now);
  expect(rows).toHaveLength(3);
  expect(rows[0]).toMatchObject({service:'Spotify',ticket:'TKT_1',due:'2026-12-27'});
  expect(rows.find(r=>r.code==='CN_2')).toMatchObject({service:'Gemini',ticket:'TKT_2',due:'2027-01-06'});
  expect(rows.find(r=>!r.code)?.ticket).toBe('TKT_4');
  expect(workRows(db,'g',Date.parse('2026-12-27T17:00:00Z'))[0].late).toBe(true);
});
it('recognizes compact Gemini Pro warranty SKUs in orders and unlinked tickets without matching unrelated names',()=>{
  insert(1,'WARRANTY_OPEN','geminipro12m');
  insert(2,'WARRANTY','<:icon:123> GEMINIPRO6M');
  insert(3,'WARRANTY_OPEN','geminiproject');
  insert(4,'WARRANTY_OPEN','notgeminipro12m');
  insert(5,'COMPLETED','geminipro12m');
  db.exec("INSERT INTO tickets VALUES (6,'TKT_6','Bảo hành GeminiPro18m','g','u','OPEN','WARRANTY',NULL,'2026-12-05')");
  const rows=workRows(db,'g',now);
  expect(rows.map(r=>r.code || r.ticket).sort()).toEqual(['CN_1','CN_2','TKT_6']);
  expect(rows.every(r=>r.service==='Gemini' && r.due==='2027-01-06')).toBe(true);
  expect(workSummary(db,'g',now,[])).toMatchObject({gemini:3,spotify:0,unassigned:3});
});
it('blocks role escalation, stale edits and invalid deadlines, never changes a commercial claim',()=>{
  insert(1,'PROCESSING','Product');
  const view=followUpView(db,'g',manager,now);
  expect(view.staff.map(s=>s.id).sort()).toEqual(['a','b']);
  expect(view.rows[0].claimed).toBe('Manager');
  const body={...view.rows[0],owner:'b',stage:'working'};
  const write=(actor,patch={})=>saveFollowUp(db,'g',actor,{...body,...patch},now);
  expect(write(staff,{owner:'a'}).status).toBe(403);
  expect(write(manager,{owner:'c'}).status).toBe(409);
  expect(write(manager,{due:'2026-02-30'}).status).toBe(400);
  expect(write(staff)).toEqual({version:1});
  expect(write(manager).status).toBe(409);
  expect(write(manager,{version:1,owner:'a',due:'2026-12-26'})).toEqual({version:2});
  expect(write(staff,{version:2}).status).toBe(403);
  expect(db.prepare('SELECT claimed_by_id FROM orders').get().claimed_by_id).toBe('1010');
  db.exec("UPDATE orders SET status='COMPLETED'");
  expect(write(manager,{version:2}).status).toBe(409);
});
it('uses VN dates for reminders, respects snooze, tracks stale and missing refunds',()=>{
  const rows=[-1,0,1,2,3,7,8].map(d=>({due:now+hr*(d*24+1)}));
  rows.push({due:now+hr*24,snoozed:true},{reason:'review'});
  expect(nitroMilestones(rows,now)).toEqual({d7:1,d3:1,d1:1,today:1,late:1,review:1});
  for(const i of [1,2,3]) insert(i,'REFUND_PENDING','Gemini');
  db.exec(`UPDATE orders SET status_changed_at='current';
    CREATE TABLE order_refund_cases(id,guild_id,order_code,pending_status_at);
    INSERT INTO order_refund_cases VALUES(1,'g','CN_1','current'),(2,'g','CN_2','old');`);
  expect(workSummary(db,'g',now,rows).refundReview).toBe(2);
});
