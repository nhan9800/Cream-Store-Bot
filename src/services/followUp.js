import { classifyProduct } from '../utils/serviceDetection.js';
import { reviewQueue } from './followUpReview.js';

const DAY = 86400000;
const day = ms => new Date(ms + 7 * 3600000).toISOString().slice(0, 10);
const endOfDay = date => Date.parse(date + 'T23:59:59.999+07:00');
const stages = ['open', 'working', 'customer', 'supplier'];
const start = Date.parse('2026-12-23T00:00:00+07:00');

export function planFor(name) {
  if (/\b(?:gemini(?:pro)?|antigravity)(?=\d|\b)/i.test(name)) return 'Gemini';
  return classifyProduct(name).serviceFamily === 'SPOTIFY' ? 'Spotify' : null;
}

// Internal targets, never extend an entitlement or trigger a refund.
function target(service, at) {
  if (!service) return day(at + DAY);
  if (service === 'Gemini') return day(Math.max(start, at) + 14 * DAY);
  return day(at) <= '2026-12-27' ? '2026-12-27' : day(at + 7 * DAY);
}

function roster(db) {
  return db.prepare(`SELECT id, role, discord_id,
    COALESCE(NULLIF(trim(display_name),''),NULLIF(trim(discord_username),'')) label
    FROM web_users u WHERE role IN ('admin','staff')
    AND NOT EXISTS (SELECT 1 FROM customer_flags WHERE guild_id='WEB'
      AND customer_id=u.id AND is_blacklisted=1) ORDER BY label,id`).all()
    .map(u => ({...u, label: u.label || (u.role==='admin'?'Admin':'Staff')+' · '+u.id.slice(-5)}));
}

// Same-customer links only. Preserve a live ticket even if the related order has
// already been marked completed. Never pull message bodies, account or payment data.
export function workRows(db, guild, now) {
  const rows = db.prepare(`SELECT o.id, o.order_code code, o.status, o.product_name product,
      o.claimed_by_id claim, unixepoch(o.created_at)*1000 created,
      unixepoch(o.status_changed_at)*1000 changed,
      t.id ticketId, t.ticket_code ticket, unixepoch(t.created_at)*1000 opened
    FROM orders o LEFT JOIN tickets t ON t.guild_id=o.guild_id AND t.customer_id=o.customer_id
      AND t.status='OPEN' AND (t.ticket_type='WARRANTY' OR (t.ticket_type='SUPPORT' AND
        (o.status IN ('WARRANTY','WARRANTY_OPEN') OR EXISTS
         (SELECT 1 FROM gemini_warranty_survey_responses s WHERE s.ticket_id=t.id AND s.order_code=o.order_code))))
      AND (t.related_order_code=o.order_code OR
        (NULLIF(t.related_order_code,'') IS NULL AND (t.id=o.ticket_id OR EXISTS
          (SELECT 1 FROM gemini_warranty_survey_responses s WHERE s.ticket_id=t.id AND s.order_code=o.order_code))))
    WHERE o.guild_id=? AND (o.status IN ('PROCESSING','WARRANTY','WARRANTY_OPEN') OR t.id IS NOT NULL)
    ORDER BY t.id DESC`).all(guild);
  const meta = new Map(db.prepare('SELECT * FROM admin_follow_up WHERE guild_id=?').all(guild).map(v=>[v.task,v]));
  const tasks = new Map();
  function add(row, service, at) {
    const key = (service?'w':'p') + row.id + '-' + (service ? row.ticketId || row.changed || 0 : row.changed || 0);
    if (tasks.has(key)) return;
    const v = meta.get(key);
    const due = v?.deadline || (at ? target(service, at) : null);
    const age = row.created ? Math.max(0,now-row.created) : null;
    tasks.set(key, {key, code:row.code, product:row.product, service, ticket:service?row.ticket:null,
      since:at, due, late:due ? now>endOfDay(due) : false, claim:row.claim,
      band:service?null:age===null?'unknown':age>=7*DAY?'7d':age>=3*DAY?'3d':age>=DAY?'24h':'new',
      owner:v?.owner || '', stage:v?.stage || 'open', version:v?.version || 0});
  }
  for (const row of rows) {
    if (row.status==='PROCESSING') add(row,null,row.created);
    if (row.ticketId || row.status!=='PROCESSING') {
      const service = planFor(row.product);
      if (service) add(row,service,row.opened || row.changed || row.created);
    }
  }
  // Ticket-only warranty requests can predate a valid order link. Show a
  // review task, not a guessed order for the same customer.
  const seen = new Set(rows.map(r=>r.ticketId));
  const tickets = db.prepare(`SELECT id,ticket_code ticket,ticket_subject subject,unixepoch(created_at)*1000 opened
    FROM tickets WHERE guild_id=? AND status='OPEN' AND ticket_type='WARRANTY'`).all(guild);
  for (const t of tickets) {
    if (seen.has(t.id)) continue;
    const service=planFor(t.subject||'');
    if (service) add({id:'t'+t.id,code:null,ticket:t.ticket,ticketId:t.id,product:service,claim:null},service,t.opened);
  }
  return [...tasks.values()].sort((a,b)=>Number(b.late)-Number(a.late) ||
    String(a.due||'').localeCompare(String(b.due||'')) || a.since-b.since || a.key.localeCompare(b.key));
}

export function followUpView(db, guild, actor, now=Date.now()) {
  return db.transaction(()=>readFollowUpView(db,guild,actor,now))();
}

function readFollowUpView(db,guild,actor,now) {
  const staff = roster(db);
  const rows = workRows(db,guild,now).map(({claim,...r})=>{
    const discord = claim && staff.find(s=>s.discord_id===claim);
    return {...r, claimed:claim ? discord?.label || 'Discord · …'+claim.slice(-4) : null};
  });
  const reviewReady=reviewQueue(db,guild,rows,actor.role==='admin');
  return {rows, reviewReady, now, me:actor.id, admin:actor.role==='admin', staff:staff.map(({id,label})=>({id,label}))};
}

export function saveFollowUp(db,guild,actor,body,now=Date.now()) {
  const fail = (error,status=400)=>({error,status});
  return db.transaction(()=>{
    const row = workRows(db,guild,now).find(r=>r.key===body?.key);
    if (!row || body.version!==row.version) return fail('Hồ sơ đã thay đổi. Tải lại để kiểm tra.',409);
    const {owner,stage,due} = body;
    if (typeof owner!=='string' || !stages.includes(stage) ||
      (due!==row.due && (typeof due!=='string' || !/^20\d\d-\d\d-\d\d$/.test(due) ||
        !Number.isFinite(endOfDay(due)) || day(endOfDay(due))!==due))) return fail('Kiểm tra lại người nhận, tiến độ và hạn xử lý.');
    if (actor.role!=='admin' && !(actor.role==='staff' && (!row.owner || row.owner===actor.id)
        && owner===actor.id && due===row.due)) return fail('Chỉ quản lý được bàn giao hoặc điều chỉnh thời hạn.',403);
    if (owner && !roster(db).some(u=>u.id===owner)) return fail('Nhân viên không còn quyền xử lý.',409);
    if (!owner && stage!=='open') return fail('Chọn người phụ trách trước khi cập nhật tiến độ.');
    db.prepare(`INSERT INTO admin_follow_up(guild_id,task,owner,stage,deadline,version,actor,updated_at)
      VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(guild_id,task) DO UPDATE SET
      owner=excluded.owner,stage=excluded.stage,deadline=excluded.deadline,
      version=excluded.version,actor=excluded.actor,updated_at=excluded.updated_at`)
      .run(guild,row.key,owner,stage,due,row.version+1,actor.id,now);
    return {version:row.version+1};
  }).immediate();
}

export function nitroMilestones(rows,now) {
  const counts = {d7:0,d3:0,d1:0,today:0,late:0,review:0};
  for (const r of rows) {
    if (r.reason || !Number.isFinite(r.due)) { counts.review++; continue; }
    if (r.snoozed && r.due>now) continue;
    const distance = (Date.parse(day(r.due))-Date.parse(day(now)))/DAY;
    if (r.due<=now) counts.late++;
    else if (distance===0) counts.today++;
    else if ([1,3,7].includes(distance)) counts['d'+distance]++;
  }
  return counts;
}

export function workSummary(db,guild,now,nitro) {
  const rows=workRows(db,guild,now);
  const count=fn=>rows.filter(fn).length;
  const ready=reviewQueue(db,guild,rows);
  const pending=new Map(rows.filter(r=>r.service==='Gemini' && r.review?.type==='refund'
    && r.review.state!=='recorded').map(r=>[r.code,r.review.state]));
  const states=[...pending.values()];
  const priority=ready?{
    closed:count(r=>r.review?.ticketState==='closed'), open:count(r=>r.review?.ticketState==='open'),
    needsLink:count(r=>['missing','multiple'].includes(r.review?.ticketState)),
    pending:states.length, confirmed:states.filter(s=>s==='confirmed').length,
    waiting:states.filter(s=>s==='waiting').length, check:states.filter(s=>s==='check').length,
  }:null;
  const hasCases=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='order_refund_cases'").get();
  const refunds=hasCases ? db.prepare(`SELECT count(*) total FROM orders o LEFT JOIN order_refund_cases c
    ON c.guild_id=o.guild_id AND c.order_code=o.order_code
    WHERE o.guild_id=? AND o.status='REFUND_PENDING'
      AND (c.id IS NULL OR o.status_changed_at IS NULL OR c.pending_status_at IS NOT o.status_changed_at)`).get(guild)
    : db.prepare("SELECT count(*) total FROM orders WHERE guild_id=? AND status='REFUND_PENDING'").get(guild);
  return {priority,day:count(r=>r.band==='24h'),three:count(r=>r.band==='3d'),week:count(r=>r.band==='7d'),
    gemini:count(r=>r.service==='Gemini'),spotify:count(r=>r.service==='Spotify'),
    warrantyLate:count(r=>r.service && r.late),unassigned:count(r=>!r.owner),refundReview:refunds.total,
    nitro:nitroMilestones(nitro,now)};
}
