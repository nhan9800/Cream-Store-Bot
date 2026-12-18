import { createHash } from 'node:crypto';
import { db } from '../database/db.js';
import { annualNitroPlan } from '../utils/serviceDetection.js';
import { STORE_ONE_GUILD_ID as store } from '../utils/locale.js';
import { addSubscriptionMonths, markRenewed, setSubscriptionFulfilledMonths } from './subscriptionService.js';

export const DAY = 86400000;
export const channelId = '1583517053363429416';
export const hash = x => createHash('sha256').update(JSON.stringify(x)).digest('hex').slice(0,16);
export const getSetting = key => db.prepare('SELECT value FROM system_settings WHERE key=?').get('n12:'+key)?.value;
export const putSetting = (key,value) => db.prepare(`INSERT INTO system_settings(key,value) VALUES (?,?)
  ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=CURRENT_TIMESTAMP`).run('n12:'+key,value);

export function scanNitro(now = Date.now(), customerId = null) {
  // No date window or reminder LIMIT. Only order metadata, never credentials.
  const personal = customerId !== null;
  if (personal && !/^\d{17,20}$/.test(customerId)) throw Error('INVALID_CUSTOMER');
  const orders = db.prepare(`SELECT id,order_code code,customer_id,product_name,duration_months,quantity,
    delivered_at,completed_at,status,payment_status FROM orders WHERE guild_id IN (?, 'WEB')
    AND (lower(product_name) LIKE '%nich%' OR lower(product_name) LIKE '%nitro%')
    ${personal ? 'AND customer_id=?' : ''}`).all(...(personal ? [store,customerId] : [store]));
  const links = new Map();
  const linked = db.prepare(`SELECT id,related_order_code code,service_type,status,customer_id,renewal_mode,
      total_duration_months,renewal_cycle_months,times_renewed,progress_status,purchase_date,next_renewal_at,
      admin_claimed_by_id,admin_snoozed_until FROM subscription_accounts
      WHERE guild_id IN (?, 'WEB') AND related_order_code IS NOT NULL ${personal ? 'AND related_order_code=?' : ''}`);
  for (const s of personal ? [...new Set(orders.map(o=>o.code))].flatMap(code=>linked.all(store,code)) : linked.all(store)) {
    if (!links.has(s.code)) links.set(s.code,[]);
    links.get(s.code).push(s);
  }
  const notes = personal ? null : new Map(db.prepare("SELECT key,value FROM system_settings WHERE key LIKE 'n12:order:%'").all()
    .map(x=>[x.key,JSON.parse(x.value)]));
  const firstScan=Number(getSetting('firstScan')||Infinity);
  const rows = [], managed = new Set();
  let skipped=0, once=0, completed=0, matched=0;
  for (const o of orders) {
    const plan = annualNitroPlan(o.product_name,o.duration_months);
    if (!plan) continue;
    matched++;
    const attached=links.get(o.code)||[];
    const s=attached.length===1 ? attached[0] : null;
    if (s?.service_type==='nitro' && s.total_duration_months===12 && s.customer_id===o.customer_id
      && s.renewal_mode==='auto_cycle' && s.next_renewal_at) managed.add(s.id);
    if (!['COMPLETED','DELIVERED','WARRANTY_OPEN'].includes(o.status) || !['PAID','FREE'].includes(o.payment_status)) {
      skipped++; continue;
    }
    if (plan==='once') { once++; continue; }
    const note=personal ? JSON.parse(getSetting('order:'+o.id)||'{}') : notes.get('n12:order:'+o.id)||{};
    const start=s?.purchase_date || o.delivered_at || o.completed_at;
    const blocked = o.quantity!==1 || !o.code || !Number.isFinite(Date.parse(start))
      || attached.length>1 || (s && (s.service_type!=='nitro'||s.customer_id!==o.customer_id||
        s.total_duration_months!==12||s.status!=='ACTIVE'||s.renewal_mode!=='auto_cycle'));
    const identity=hash([o.code,o.customer_id,start,s?.id,o.product_name,o.duration_months]);
    const saved=note.identity===identity ? note : {};
    const explicit=saved.verified===true;
    if (saved.once) {once++;continue;}
    const delivered = Date.parse(o.delivered_at);
    const initial = plan==='cycle' && o.duration_months===12 && delivered>=firstScan && delivered<=now;
    const months=s ? (s.times_renewed+1)*2 : saved.months||(initial?2:0);
    const expected=months>0 && months<12 && !blocked ? addSubscriptionMonths(start,months) : null;
    let reason=blocked ? 'Kiểm tra hồ sơ gốc' :
      !explicit && (plan==='review' || o.duration_months!==12) ? 'Xác minh loại gói' :
      s && (s.progress_status!=='VERIFIED'||s.renewal_cycle_months!==2||months>12||months<2||
        (expected ? Date.parse(expected)!==Date.parse(s.next_renewal_at) : !!s.next_renewal_at)) ? 'Kiểm tra tiến độ' :
      !s && !explicit && !initial ? 'Thiếu lịch đã cấp' : '';
    if (!reason && months===12) {
      completed++;
      if(personal) rows.push({id:o.id,code:o.code,identity,start,months,stage:'complete',sub:s});
      continue;
    }
    const due=expected ? Date.parse(expected) : null;
    const cycle=hash([identity,months,s?.next_renewal_at,reason]);
    const task=saved.cycle===cycle ? saved : {};
    const owner=task.owner || s?.admin_claimed_by_id;
    const snoozed=Math.max(task.until||0,Date.parse(s?.admin_snoozed_until)||0)>now && (!due||due>now);
    const left=due-now;
    const stage=task.issue?'issue':reason?'review':left<=0?'late':left<=DAY?'urgent':left<=3*DAY?'soon':left<=7*DAY?'week':'active';
    const rev=hash([cycle,owner,saved.version,blocked,o.status,s?.progress_status]);
    rows.push({id:o.id,code:o.code,identity,cycle,rev,reason,blocked,start,months,due,owner,stage,snoozed,sub:s,version:saved.version||0});
  }
  const rank=['late','issue','urgent','soon','week','review','active'];
  rows.sort((a,b)=>Number(a.snoozed)-Number(b.snoozed)||rank.indexOf(a.stage)-rank.indexOf(b.stage)||a.due-b.due||a.id-b.id);
  return {rows,managed,matched,skipped,once,completed};
}

export function updateNitro(id,rev,actor,action,months,now=Date.now()) {
  return db.transaction(()=>{
    const r=scanNitro(now).rows.find(x=>x.id===id);
    if (!r || r.rev!==rev) throw Error('STALE');
    if (r.owner && r.owner!==actor) throw Error('BUSY');
    const state={identity:r.identity,cycle:r.cycle,months:r.months,owner:actor,version:r.version+1,
      verified:!r.reason,issue:r.stage==='issue',actor,action,at:now};
    if (action==='issue') state.issue=true;
    else if (action==='release') state.owner=null;
    else if (action==='later') {
      if (r.due && r.due<=now) throw Error('STALE');
      state.until=Math.min(now+DAY,r.due||Infinity);
    } else if (action==='verify'||action==='done') {
      if (r.blocked || r.owner!==actor) throw Error('STALE');
      if (action==='verify') {
        if (!r.reason || ![0,2,4,6,8,10,12].includes(months)) throw Error('INVALID');
        if (months===0) state.once=true;
        else if (r.sub) setSubscriptionFulfilledMonths(r.sub.id,months,{actorId:actor,source:'NITRO_BOARD'});
      } else {
        if (r.reason || !r.due || r.due>now+7*DAY || r.months>=12) throw Error('STALE');
        months=r.months+2;
        if (r.sub) markRenewed(r.sub.id,{actorId:actor,source:'NITRO_BOARD',
          expectedTimesRenewed:r.sub.times_renewed,expectedActionAt:r.sub.next_renewal_at,now:new Date(now)});
      }
      Object.assign(state,{verified:true,months,issue:false,owner:null,cycle:null});
    } else if (action!=='claim') throw Error('INVALID');
    if (r.sub && ['claim','release'].includes(action)) db.prepare(
      'UPDATE subscription_accounts SET admin_claimed_by_id=?,admin_claimed_at=? WHERE id=?'
    ).run(state.owner,state.owner?new Date(now).toISOString():null,r.sub.id);
    putSetting('order:'+id,JSON.stringify(state));
    putSetting('event:'+id+':'+state.version,JSON.stringify(state));
  }).immediate();
}
