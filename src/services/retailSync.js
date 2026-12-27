import { randomUUID } from 'node:crypto';
import { ChannelType } from 'discord.js';
import { db } from '../database/db.js';
import { config } from '../config.js';
import { STORE_FORUMS } from '../config/storeForums202611.js';
import { BOOST_PRODUCT_KEY } from '../config/boostCatalog.js';
import { isCapcutProduct } from '../config/capcutCatalog.js';
import { updateBoostPrice } from './boostPricingService.js';
import { updateCapcutPrice } from './capcutPricingService.js';
import { listForumPosts, resolveForumPost } from './forumPublicationService.js';
import { readWebCatalog } from './webCatalog.js';
import { canApprovePrice, entries, owned, priceFingerprint, sentFingerprint, withPriceLock,
  invalidatePriceScan, rescanPrices } from './priceSync.js';

const { guildId, priceForumId } = STORE_FORUMS;
const previews = new Map();
const ttl = 5 * 60_000;
const flatten = rows => rows.flatMap(row => [row, ...flatten(row.components || [])]);
const plain = rows => JSON.parse(JSON.stringify(rows));
const options = rows => flatten(plain(rows)).filter(x => x.custom_id === 'product:select').flatMap(x => x.options || []);
const hasProduct = (draft, id) => draft.payloads.some(p => options(p.components).some(x => x.value === String(id)));
const reject = (message, priceStatus = 409) => { throw Object.assign(Error(message), { priceStatus }); };
const expired = () => reject('Giá, bài Discord hoặc quyền duyệt đã thay đổi. Vui lòng xem lại bản mới.');
const threadUrl = id => 'https://discord.com/channels/' + guildId + '/' + id;
const quiet = {parse:[],users:[],roles:[],repliedUser:false};

export async function retailOwner(client, user) {
  if (config.guildId !== guildId || !client?.isReady()) reject('Chưa kết nối Cenar Store.',503);
  const guild = client.guilds.cache.get(guildId);
  const id = db.prepare("SELECT discord_id FROM web_users WHERE id=? AND role='admin'").get(user.id)?.discord_id;
  if (!guild || !id || user.role !== 'admin') reject('Cần tài khoản quản trị liên kết Discord của chủ shop.',403);
  const member = await guild.members.fetch({user:id,force:true}).catch(()=>null);
  if (!member || !canApprovePrice({guildId,guild,member,user:{id}})) reject('Cần quyền chủ shop trên Discord.',403);
  return {guild,actor:id};
}

// Use only a server-rendered active retail board. Never accept a channel, markup,
// button payload, guild or price assertion sent by the browser.
function target(drafts, id) {
  const found = drafts.filter(entry => hasProduct(entry,id));
  if (found.length!==1 || found[0].payloads.length!==1) reject('Gói chưa có đúng một bài giá thường. Kiểm tra bằng /product sync.');
  return found[0];
}
async function readBoard(guild, draft) {
  const forum = await guild.channels.fetch(priceForumId);
  if (forum?.id !== priceForumId || forum.type !== ChannelType.GuildForum) expired();
  const bot = guild.client.user.id;
  const resolved = resolveForumPost(await listForumPosts(forum),draft,bot,priceForumId);
  if (!resolved.thread) reject(resolved.reason);
  const thread = await resolved.thread.fetch(true);
  const message = await thread.messages.fetch({message:thread.id,force:true});
  if (!resolveForumPost([thread],draft,bot,priceForumId).thread || !owned(thread,message,bot,thread.name)) expired();
  return {thread,message};
}

function proposal(id, price, expected) {
  const products=readWebCatalog(db);
  const current=products.find(p=>p.id===id);
  if (!current || current.price!==expected || !current.product_key) expired();
  const draft=target(entries(products.map(p=>p===current?{...p,price}:p)),id);
  const components=plain(draft.payloads[0].components);
  const tree=flatten(components);
  const menu=options(components).filter(o=>o.value===String(id));
  const value=price.toLocaleString('vi-VN');
  if (menu.length!==1 || ![value+' VND',value+'đ'].some(s=>menu[0].description?.startsWith(s)) ||
      !tree.some(x=>x.type===10 && x.content.includes(value)) ||
      tree.some(x=>![1,2,3,10,14,17].includes(x.type)) ||
      /@everyone|@here|<@/.test(JSON.stringify(components))) reject('Không thể xác nhận đúng giá cả trong bài và menu.');
  return {draft,components,current,after:sentFingerprint(components)};
}
export async function previewRetail({guild,actor}, input) {
  const {id,price,expected}=input || {};
  if (![id,price,expected].every(Number.isSafeInteger) || id<=0 || price<1000 || price>99999999) {
    reject('Nhập số tiền đồng từ 1.000 đến 99.999.999.',400);
  }
  const {draft,components,current,after}=proposal(id,price,expected);
  const {thread,message}=await readBoard(guild,draft);
  const prior=options(message.components).find(o=>o.value===String(id))?.description || null;
  const before=priceFingerprint(message.components);
  if (before===after && price===expected) reject('Bài và menu đã khớp bảng giá web.');
  const token=randomUUID();
  const expires=Date.now()+ttl;
  for (const [key,p] of previews) if(p.actor===actor || p.expires<=Date.now()) previews.delete(key);
  previews.set(token,{token,actor,id,price,expected,expires,board:draft.key,title:draft.name,
    thread:thread.id,threadTitle:thread.name,before,after,sku:current.product_key,name:current.name});
  return {token,expires,price,expected,prior,title:thread.name,url:threadUrl(thread.id),components};
}

function validated(p) {
  const plan=proposal(p.id,p.price,p.expected);
  if (p.expires<=Date.now() || plan.draft.key!==p.board || plan.draft.name!==p.title ||
      plan.after!==p.after || plan.current.name!==p.name || plan.current.product_key!==p.sku) expired();
  return plan;
}
export async function confirmRetail({guild,actor}, token) {
  const p=previews.get(token);
  if(!p || p.actor!==actor || guild.id!==guildId) expired();
  const {thread,message}=await readBoard(guild,validated(p).draft);
  if(thread.id!==p.thread || thread.name!==p.threadTitle || priceFingerprint(message.components)!==p.before) expired();
  const result=db.transaction(()=>{
    const {current}=validated(p);
    if(db.prepare("SELECT 1 FROM retail_price_jobs WHERE board=? AND state='queued'").get(p.board))
      reject('Nhóm này đang đồng bộ. Đợi kiểm tra xong rồi thử lại.');
    if (p.price!==p.expected) {
      if (p.sku===BOOST_PRODUCT_KEY) updateBoostPrice(p.price,p.expected,actor);
      else if(isCapcutProduct(current)) updateCapcutPrice(p.id,p.price,p.expected,actor);
      else if(db.prepare("UPDATE product_catalog SET price=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND guild_id='WEB' AND is_active=1 AND price=?")
        .run(p.price,p.id,p.expected).changes!==1) expired();
    }
    const now=Date.now();
    db.prepare(`INSERT INTO retail_price_jobs(token,board,title,thread,thread_title,product_id,sku,product_name,
      old_price,price,actor,before_hash,after_hash,archived,state,created_ms,updated_ms,next_ms)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,'queued',?,?,?)`).run(token,p.board,p.title,p.thread,p.threadTitle,p.id,p.sku,
      p.name,p.expected,p.price,actor,p.before,p.after,Number(!!thread.archived),now,now,now);
    return {state:'queued',title:p.threadTitle,price:p.price};
  }).immediate();
  previews.delete(token);
  invalidatePriceScan();
  return result;
}

function checkSource(job) {
  const plan=proposal(job.product_id,job.price,job.price);
  if(plan.after!==job.after_hash || plan.draft.key!==job.board || plan.draft.name!==job.title ||
     plan.current.product_key!==job.sku || plan.current.name!==job.product_name) expired();
  return plan;
}
async function deliver(guild,job) {
  const {draft,components}=checkSource(job);
  const {thread,message}=await readBoard(guild,draft);
  if(thread.id!==job.thread || thread.name!==job.thread_title) expired();
  checkSource(job);
  const live=priceFingerprint(message.components);
  // A lost response or a restart after PATCH must not cause another write.
  if(live===job.after_hash) {
    if(job.archived && !thread.archived && job.attempts>0) await thread.setArchived(true);
    return;
  }
  if(live!==job.before_hash) expired();
  const archived=thread.archived;
  if(archived) await thread.setArchived(false);
  try {
    const fresh=await thread.messages.fetch({message:thread.id,force:true});
    checkSource(job);
    if(!owned(thread,fresh,guild.client.user.id,job.thread_title) || priceFingerprint(fresh.components)!==job.before_hash) expired();
    await fresh.edit({components,allowedMentions:quiet});
    const back=await thread.messages.fetch({message:thread.id,force:true});
    if(!owned(thread,back,guild.client.user.id,job.thread_title) || priceFingerprint(back.components)!==job.after_hash) expired();
    checkSource(job);
  } finally {
    if(archived || (job.archived && job.attempts>0)) await thread.setArchived(true);
  }
}

export function retailHistory() {
  return db.prepare(`SELECT title,thread,product_name AS name,old_price AS previous,price,state,attempts,
    updated_ms AS updatedAt,next_ms AS nextAt FROM retail_price_jobs
    ORDER BY (state='queued') DESC, updated_ms DESC, rowid DESC LIMIT 20`).all()
    .map(({thread,...row})=>({...row,url:threadUrl(thread)}));
}
export async function processRetailJob(guild,now=Date.now()) {
  if(guild?.id!==guildId) return;
  const job=db.prepare("SELECT * FROM retail_price_jobs WHERE state='queued' AND next_ms<=? ORDER BY next_ms,rowid LIMIT 1").get(now);
  if(!job) return;
  let state='verified';
  try {
    if(now-job.created_ms>30*60_000) expired();
    const member=await guild.members.fetch({user:job.actor,force:true});
    if(!canApprovePrice({guild,guildId,member,user:{id:job.actor}})) expired();
    await deliver(guild,job);
  } catch(e) {
    state=e.priceStatus || [403,404].includes(e.status) || job.attempts>=3 ? 'review' : 'queued';
  }
  db.prepare("UPDATE retail_price_jobs SET state=?,attempts=attempts+1,updated_ms=?,next_ms=? WHERE token=? AND state='queued'")
    .run(state,Date.now(),now+30000*(2**job.attempts),job.token);
  return state;
}
let worker;
export function startRetailWorker(client) {
  if(worker || config.guildId!==guildId) return;
  const run=async()=>{
    const guild=client.guilds.cache.get(guildId);
    if(!guild || !client.isReady()) return;
    try {
      const state=await withPriceLock(()=>processRetailJob(guild));
      if(state && state!=='queued') {
        invalidatePriceScan();
        await rescanPrices(guild);
      }
    } catch(e) { if(!e.priceStatus) console.warn('[RETAIL-SYNC] Queue unavailable'); }
  };
  worker=setInterval(run,10000);
  worker.unref();
}
