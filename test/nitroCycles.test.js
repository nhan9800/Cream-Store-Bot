import {beforeAll,afterAll,it,expect,vi} from 'vitest';
import fs from 'node:fs';
import express from 'express';
import { registerBotApiRoutes } from '../src/services/botApiRoutes.js';
import { Collection, PermissionsBitField, PermissionFlagsBits as P } from 'discord.js';
const file=vi.hoisted(()=>{
  const path='./data/test-n12-'+process.pid+'-'+Date.now()+'.sqlite';
  Object.assign(process.env,{ENV_FILE:'.env.empty-test',DATABASE_PATH:path,ENCRYPTION_KEY:'test',
    GUILD_ID:'1282637033340403754',BOT_API_KEY:'test-key'});
  return path;
});
import {db,initDatabase} from '../src/database/db.js';
import {createTicket} from '../src/services/ticketService.js';
import {annualNitroPlan,classifyProduct} from '../src/utils/serviceDetection.js';
import {scanNitro,updateNitro,channelId,DAY} from '../src/services/nitroCycles.js';
import {handleNitroBoard,syncNitroBoard} from '../src/services/nitroBoard.js';
import {memberNitro,setNitroInbox,upcomingNitro} from '../src/services/memberNitro.js';
import {STORE_ONE_GUILD_ID as store} from '../src/utils/locale.js';
import {storefrontComponentEmoji} from '../src/utils/storefrontEmoji.js';
const old=global.discordClient;
beforeAll(()=>{
  initDatabase();
  createTicket({guildId:store,customerId:'customer',channelId:'test',openedById:'test'});
  const add=db.prepare(`INSERT INTO orders (guild_id,customer_id,ticket_id,ticket_channel_id,created_by_id,order_log_channel_id,
    product_name,duration_months,order_code,status,payment_status,delivered_at)
    VALUES (?,'customer',1,'test','test','test',?,12,?,?,'PAID','2026-01-31T00:00:00Z')`);
  add.run(store,'nichu12m','CN_000001','COMPLETED');
  add.run(store,'Nitro 12 tháng mua 1 lần','CN_000002','COMPLETED');
  add.run(store,'nichu12m','CN_000003','REFUNDED');
  add.run('elsewhere','nichu12m','CN_000004','COMPLETED');
});
afterAll(()=>{global.discordClient=old;db.close();fs.rmSync(file,{force:true});});
it('separates annual purchases, aliases, and unrelated products',()=>{
  expect(classifyProduct('<:a:12345678912345678> nichu12m','discord').serviceFamily).toBe('NITRO');
  expect(annualNitroPlan('Nitro Boost 12 Tháng (Login · Chính Chủ)',12)).toBe('once');
  expect(annualNitroPlan('Nicho 12 tháng gia hạn tự động 2 tháng/lần',12)).toBe('cycle');
  expect(annualNitroPlan('Server Boost Nitro 12 tháng',12)).toBeNull();
});
it('routes exact legacy annual aliases to staff review without assuming a first delivery',()=>{
  for(const name of ['nichugh','<:a:12345678912345678> NICHUBS']){
    expect(annualNitroPlan(name,12)).toBe('review');
    expect(annualNitroPlan(name,6)).toBeNull();
    expect(annualNitroPlan(name+' decor',12)).toBeNull();
  }
  db.exec('SAVEPOINT legacy');
  try {
    db.prepare("UPDATE orders SET product_name='nichugh' WHERE order_code='CN_000001'").run();
    const r = scanNitro().rows.find(x=>x.code==='CN_000001');
    expect(r).toMatchObject({stage:'review',reason:'Xác minh loại gói',months:0,due:null});
  } finally { db.exec('ROLLBACK TO legacy; RELEASE legacy'); }
});
it('requires reconciliation then advances only one verified cycle per click and stops at six',()=>{
  db.exec('SAVEPOINT n12');
  try{
    const now=Date.parse('2026-03-31T00:00:00Z');
    const user='112233445566778899';
    db.prepare("UPDATE orders SET customer_id=?").run(user);
    const view=()=>memberNitro(store,user,now);
    expect(view()).toEqual({enabled:false,plans:[{code:'CN_000001',state:'review',months:null,expiresAt:null,nextAt:null,history:[]}]});
    expect(memberNitro(store,'1122334455667788990').plans).toHaveLength(0);
    expect(()=>memberNitro('elsewhere',user)).toThrow();
    expect(()=>setNitroInbox(store,user,'true')).toThrow();
    const read=()=>scanNitro(now).rows[0];
    expect(scanNitro(now)).toMatchObject({matched:3,once:1,skipped:1});
    expect(read().stage).toBe('review');
    const act=(a,m,t=now)=>updateNitro(read().id,read().rev,'manager',a,m,t);
    act('claim');expect(()=>act('done')).toThrow();
    act('verify',2);
    expect(read().due).toBe(now);
    expect(view().plans[0]).toMatchObject({months:2,nextAt:now,state:'late',history:[{kind:'checked',months:2,at:now}]});
    expect(upcomingNitro(store,user)).toHaveLength(0);
    setNitroInbox(store,user,true);
    expect(memberNitro(store,user,now-7*DAY).plans[0].state).toBe('soon');
    for (const [days,reminder] of [[8,null],[7,'7d'],[3,'3d'],[1,'24h'],[0,null]]) {
      expect(memberNitro(store,user,now-days*DAY).plans[0].reminder).toBe(reminder);
    }
    expect(memberNitro(store,user,now-8*DAY).plans[0].state).toBe('active');
    expect(scanNitro(now-7*DAY).rows[0].stage).toBe('week');
    expect(scanNitro(now-DAY).rows[0].stage).toBe('urgent');
    for(let k=1;k<=5;k++){
      const t=read().due;
      act('claim',null,t);const prev=read();
      act('done',null,t);
      expect(()=>updateNitro(prev.id,prev.rev,'manager','done',null,t)).toThrow();
    }
    expect(scanNitro(now).completed).toBe(1);
    expect(view().plans[0]).toMatchObject({months:12,nextAt:null,state:'complete',expiresAt:Date.parse('2027-01-31T00:00:00Z')});
    expect(view().plans[0].history).toHaveLength(6);
    expect(JSON.stringify(view())).not.toMatch(/manager|actor|owner|identity|ticket/);
    expect(memberNitro(store,user,Date.parse('2027-02-01')).plans[0].state).toBe('expired');
  } finally {db.exec('ROLLBACK TO n12; RELEASE n12');}
});
it('authorizes web preferences only for the linked owner and the current session',async()=>{
  db.exec('SAVEPOINT web_n12');
  const user='112233445566778899';
  const app=express();
  app.use(express.json());
  registerBotApiRoutes(app);
  const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s))});
  try {
    db.prepare("UPDATE orders SET customer_id=?").run(user);
    db.prepare("INSERT INTO web_users (id,email,discord_id,role) VALUES ('web1','test@example.com',?,'member')").run(user);
    const request=(id,enabled,version='0')=>fetch('http://127.0.0.1:'+server.address().port+'/api/bot/customer/'+id+(enabled===null?'':'/nitro'),{
      method:enabled===null?'GET':'POST',headers:{'content-type':'application/json','x-bot-api-key':'test-key',
        'x-user-id':'web1','x-session-version':version,'x-discord-id':id},
      body:enabled===null?undefined:JSON.stringify({enabled})});
    expect((await request(user+'0',true)).status).toBe(403);
    expect((await request(user,true,'55')).status).toBe(403);
    expect((await request(user,'true')).status).toBe(400);
    expect((await request(user,true)).status).toBe(200);
    const response=await (await request(user,null)).json();
    expect(response.data.nitro).toEqual(memberNitro(store,user));
    expect(response.data.nitro.enabled).toBe(true);
    const headers = {'content-type':'application/json','x-bot-api-key':'test-key','x-user-id':'web1',
      'x-session-version':'0','x-discord-id':user};
    const base='http://127.0.0.1:'+server.address().port+'/api/bot';
    const save=key=>fetch(base+'/customer/'+key+'/rewards',{method:'POST',headers,body:'{"action":"birthMonth","month":3}'});
    expect((await save(user+'0')).status).toBe(403);
    expect((await save(user)).status).toBe(200);
    const rows = async path => (await (await fetch(base+'/orders?customer_id='+user+path,{headers})).json()).data.rows;
    expect((await rows('&code=CN_000001'))[0]?.care?.warranty).toBeNull();
    db.prepare("UPDATE orders SET status='WARRANTY_OPEN' WHERE order_code='CN_000001'").run();
    expect((await rows('&view=warranty'))[0].care.warranty).toBe('received');
    expect(await rows('&code=CN_000004')).toEqual([]);
    db.prepare("UPDATE orders SET customer_id='999999999999999999' WHERE order_code='CN_000001'").run();
    expect(await rows('&code=CN_000001')).toEqual([]);
    expect(await rows('&view=warranty')).toEqual([]);
    expect((await request(user,false)).status).toBe(200);
    expect(memberNitro(store,user).enabled).toBe(false);
  } finally {
    await new Promise(resolve=>server.close(resolve));
    db.exec('ROLLBACK TO web_n12; RELEASE web_n12');
  }
});
it('writes a single silent staff board with verified emoji and no account data',async()=>{
  const emojis=new Collection();
  for(const key of 'clock created scan receipt tracking folder refresh num1 num2 num3 num4 num5 shield tip reminder clipboard'.split(' ')){
    const e=storefrontComponentEmoji(key);emojis.set(e.id,e);
  }
  const bot={id:'bot'};
  const send=vi.fn(async payload=>({id:'msg',author:bot,...payload}));
  const c={id:channelId,guildId:store,client:{user:bot},send,permissionOverwrites:{cache:new Collection([[store,{id:store,allow:new PermissionsBitField(),deny:new PermissionsBitField(P.ViewChannel)}]])},
    messages:{fetch:async opts=>opts.limit?new Collection():send.mock.results[0].value}};
  global.discordClient={user:bot,guilds:{cache:new Collection([[store,{emojis:{cache:emojis}}]])},channels:{fetch:async()=>c}};
  await syncNitroBoard(global.discordClient);
  await syncNitroBoard(global.discordClient);
  expect(send).toHaveBeenCalledTimes(1);
  const payload=send.mock.calls[0][0];
  expect(payload.nonce.length).toBeLessThanOrEqual(25);
  expect(payload.enforceNonce).toBe(true);
  expect(payload.embeds[0].description).toContain('cenar_ui27_shield');
  expect(new Set(payload.components[0].toJSON().components.map(b=>b.emoji.id)).size).toBe(4);
  expect(payload.allowedMentions.parse).toEqual([]);
  expect(JSON.stringify(payload)).not.toContain('customer');
  expect(payload.embeds[0].description).toContain('CN_000001');
  const item=scanNitro().rows.find(r=>r.code==='CN_000001');
  const i={guildId:store,channel:c,user:{id:'manager'},customId:'n12:item:'+item.id,reply:vi.fn(),
    member:{permissions:new PermissionsBitField(P.ManageGuild)}};
  await handleNitroBoard(i);
  expect(i.reply).toHaveBeenCalledWith(expect.objectContaining({ephemeral:true,
    content:expect.stringContaining('https://cenarstore.xyz/admin/live-chat?order=CN_000001')}));
  expect(JSON.stringify(payload)).not.toContain('live-chat');
  const reply=vi.fn();
  await handleNitroBoard({...i,member:null,reply});
  expect(JSON.stringify(reply.mock.calls)).not.toContain('live-chat');
});
