import fs from 'node:fs';
import {afterAll,beforeAll,beforeEach,it,expect,vi} from 'vitest';
import {ActionRow,ChannelType} from 'discord.js';
vi.hoisted(()=>Object.assign(process.env,{
  ENV_FILE:'.env.retail-test-absent',DATABASE_PATH:'./data/test-retail-'+process.pid+'-'+Date.now()+'.sqlite',
  GUILD_ID:'1282637033340403754',PAUSED_CATALOG_SERVICES:''
}));
import {db,initDatabase,seedProductCatalog} from '../src/database/db.js';
import {STORE_FORUMS} from '../src/config/storeForums202611.js';
import {entries,priceFingerprint,sentFingerprint} from '../src/services/priceSync.js';
import {previewRetail,confirmRetail,processRetailJob,retailHistory,retailOwner} from '../src/services/retailSync.js';
import {readWebCatalog} from '../src/services/webCatalog.js';
import {normalizeMessagePresentation} from '../src/utils/discordEmojiBoundary.js';
import {requiresSystemAdmin} from '../src/utils/adminPermissions.js';

beforeAll(()=>initDatabase());
beforeEach(()=>{db.exec('DELETE FROM retail_price_jobs');seedProductCatalog(db)});
afterAll(()=>{
  db.close();
  for(const suffix of ['','-wal','-shm']) fs.rmSync(process.env.DATABASE_PATH+suffix,{force:true});
});
const raw = rows=>JSON.parse(JSON.stringify(rows)).map(row=>row.type===1 ? new ActionRow(row):row);
const actor='111111111111111111';
// What Discord stores after the live client rewrites spacing and emoji.
const sent = payload=>raw(normalizeMessagePresentation(payload,STORE_FORUMS.guildId).components);
function fixture() {
  const draft=entries().find(e=>e.key==='spotify');
  const rows=raw(draft.payloads[0].components);
  const id=Number(rows.at(-1).components[0].options[0].value);
  const read=()=>readWebCatalog(db).find(p=>p.id===id);
  const msg={id:STORE_FORUMS.pricePosts.spotify,author:{id:'bot'},flags:{has:()=>true},components:rows,
    edit:vi.fn(async payload=>{msg.components=sent(payload)})};
  const thread={id:msg.id,name:draft.name,ownerId:'bot',parentId:STORE_FORUMS.priceForumId,guildId:STORE_FORUMS.guildId,
    archived:true, setArchived:vi.fn(async v=>{thread.archived=v}),
    messages:{fetch:async()=>msg},fetch:async()=>thread};
  const forum={id:thread.parentId,type:ChannelType.GuildForum,threads:{
    fetchActive:async()=>({threads:new Map([[thread.id,thread]])}),fetchArchived:async()=>({threads:new Map()})}};
  const guild={id:thread.guildId,channels:{fetch:async()=>forum},client:{user:{id:'bot'}},ownerId:actor,
    members:{fetch:async()=>({})}};
  const owner={actor,guild};
  const input={id,price:360000,expected:read().price};
  return {msg,thread,guild,owner,input,read,preview:()=>previewRetail(owner,input)};
}
it('publishes only an exact owner-approved regular board, preserves other prices, archives and persists across boot',async()=>{
  const {owner,guild,input,read,preview,msg,thread}=fixture();
  const old=read();
  const p=await preview();
  expect(msg.edit).not.toHaveBeenCalled();
  expect(read().price).toBe(input.expected);
  expect(JSON.stringify(p.components).match(/360\.000đ/g)).toHaveLength(2);
  await expect(confirmRetail({...owner,actor:'other'},p.token)).rejects.toThrow();
  await confirmRetail(owner,p.token);
  await expect(confirmRetail(owner,p.token)).rejects.toThrow();
  expect(read()).toMatchObject({price:360000,ctv_price:old.ctv_price});
  seedProductCatalog(db);
  expect(read().price).toBe(360000);
  expect(await processRetailJob(guild)).toBe('verified');
  expect(await processRetailJob(guild)).toBeUndefined();
  expect(thread.archived).toBe(true);
  expect(msg.edit).toHaveBeenCalledTimes(1);
  expect(msg.edit.mock.calls[0][0].allowedMentions).toEqual({parse:[],users:[],roles:[],repliedUser:false});
  expect(priceFingerprint(msg.components)).toBe(sentFingerprint(p.components));
  expect(retailHistory()[0]).toMatchObject({state:'verified',price:360000});
});
it('stops on external edits at confirmation and during queued delivery',async()=>{
  const {owner,guild,read,preview,msg,input}=fixture();
  const first=await preview();
  msg.components[0].accent_color=99;
  await expect(confirmRetail(owner,first.token)).rejects.toThrow();
  expect(read().price).toBe(input.expected);
  await confirmRetail(owner,(await preview()).token);
  msg.components[0].accent_color=100;
  expect(await processRetailJob(guild)).toBe('review');
  expect(msg.edit).not.toHaveBeenCalled();
});
it('reconciles a lost acknowledgement without posting or repeating an edit',async()=>{
  const {owner,guild,preview,msg,thread}=fixture();
  await confirmRetail(owner,(await preview()).token);
  msg.edit.mockImplementationOnce(async data=>{msg.components=sent(data);throw Error('timeout')});
  expect(await processRetailJob(guild)).toBe('queued');
  expect(thread.archived).toBe(true);
  expect(await processRetailJob(guild,Date.now()+35000)).toBe('verified');
  expect(msg.edit).toHaveBeenCalledTimes(1);
});
it('does not retry over a newer catalog change, different store or revoked role',async()=>{
  const {owner,guild,preview,msg,input}=fixture();
  await confirmRetail(owner,(await preview()).token);
  expect(await processRetailJob({...guild,id:'store2'})).toBeUndefined();
  db.prepare('UPDATE product_catalog SET price=370000 WHERE id=?').run(input.id);
  expect(await processRetailJob(guild)).toBe('review');
  expect(msg.edit).not.toHaveBeenCalled();
  expect(requiresSystemAdmin('/api/bot/admin/retail-sync')).toBe(true);
  await expect(retailOwner({isReady:()=>true,guilds:{cache:new Map([[guild.id,guild]])}},{id:'unlinked',role:'admin'})).rejects.toThrow();
});
it('rejects invalid prices, stale product inputs and foreign starters before committing',async()=>{
  const {owner,input,read,thread,preview}=fixture();
  for(const price of [-1,1.1,0,'300000',1e10])await expect(previewRetail(owner,{...input,price})).rejects.toThrow();
  await expect(previewRetail(owner,{...input,expected:1})).rejects.toThrow();
  thread.ownerId='foreign';
  await expect(preview()).rejects.toThrow();
  expect(retailHistory()).toEqual([]);
  expect(read().price).toBe(input.expected);
});
