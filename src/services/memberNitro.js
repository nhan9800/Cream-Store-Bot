import { db } from '../database/db.js';
import { STORE_ONE_GUILD_ID as store } from '../utils/locale.js';
import { addSubscriptionMonths } from './subscriptionService.js';
import { DAY, scanNitro, getSetting, putSetting } from './nitroCycles.js';

function inboxKey(guildId, id) {
  if (guildId !== store || !/^\d{17,20}$/.test(id)) throw Error('INVALID_MEMBER_CONTEXT');
  return 'inbox:' + id;
}

// This preference only controls cards requested by the member. It is never DM consent.
export function setNitroInbox(guildId, id, enabled) {
  const key = inboxKey(guildId, id);
  if (typeof enabled !== 'boolean') throw Error('INVALID_PREFERENCE');
  if (enabled && !memberNitro(guildId, id).plans.length) return false;
  if (getSetting(key) !== String(Number(enabled))) putSetting(key, String(Number(enabled)));
  return true;
}

function history(r) {
  // The subscription ledger already includes the staff board's updates.
  // Do not project notes, identities, account details, or scheduled dates as actual events.
  const entries = r.sub ? db.prepare(`SELECT fulfilled_months months, created_at at,
      CASE event_type WHEN 'RENEWED' THEN 'renewed' WHEN 'ACTIVATED' THEN 'started' ELSE 'checked' END kind
    FROM subscription_events WHERE subscription_id=? AND guild_id IN (?, 'WEB')
      AND event_type IN ('ACTIVATED','RENEWED','PROGRESS_ADJUSTED') ORDER BY id DESC LIMIT 12`)
    .all(r.sub.id,store).map(e=>({...e,at:Date.parse(e.at)}))
    : db.prepare('SELECT value FROM system_settings WHERE key GLOB ?').all('n12:event:'+r.id+':*')
      .map(e=>JSON.parse(e.value))
      .filter(e=>e.identity===r.identity && ['done','verify'].includes(e.action))
      .map(e=>({at:e.at,months:e.months,kind:e.action==='done'?'renewed':'checked'}));
  return entries.filter(e=>Number.isFinite(e.at) && [2,4,6,8,10,12].includes(e.months))
    .sort((a,b)=>b.at-a.at).slice(0,12);
}

export function memberNitro(guildId, id, now = Date.now()) {
  const enabled = getSetting(inboxKey(guildId, id)) === '1';
  const plans = scanNitro(now, id).rows.filter(r=>/^[A-Z0-9_-]{3,32}$/i.test(r.code)).map(r=>{
    const code = r.code;
    if (r.reason) return {code, state:'review', months:null, nextAt:null, expiresAt:null, history:[]};
    const expiresAt = Date.parse(addSubscriptionMonths(r.start,12));
    const state = r.stage === 'complete' ? (expiresAt<=now?'expired':'complete')
      : r.stage === 'issue' ? 'issue' : r.due<=now ? 'late' : r.due-now<=7*DAY ? 'soon' : 'active';
    const reminder = enabled && state==='soon' ? (r.due-now<=DAY?'24h':r.due-now<=3*DAY?'3d':'7d') : null;
    return {code, months:r.months, nextAt:r.due??null, expiresAt, state, reminder, history:history(r)};
  });
  const priority = ['late','issue','soon','review','active','complete','expired'];
  plans.sort((a,b)=>priority.indexOf(a.state)-priority.indexOf(b.state) || (a.nextAt??0)-(b.nextAt??0));
  return {enabled, plans};
}

export function upcomingNitro(guildId,id) {
  if (getSetting(inboxKey(guildId,id)) !== '1') return [];
  return memberNitro(guildId,id).plans.filter(p=>['late','issue','soon'].includes(p.state));
}
