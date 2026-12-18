import {beforeAll,afterAll,it,expect,vi} from 'vitest';
import fs from 'node:fs';
import { Collection, PermissionsBitField, PermissionFlagsBits as P } from 'discord.js';
const file=vi.hoisted(()=>{
  const path='./data/test-n12-'+process.pid+'-'+Date.now()+'.sqlite';
  Object.assign(process.env,{ENV_FILE:'.env.empty-test',DATABASE_PATH:path,ENCRYPTION_KEY:'test'});
  return path;
});
import {db,initDatabase} from '../src/database/db.js';
import {createTicket} from '../src/services/ticketService.js';
import {annualNitroPlan,classifyProduct} from '../src/utils/serviceDetection.js';
import {scanNitro,updateNitro,channelId,DAY} from '../src/services/nitroCycles.js';
import {syncNitroBoard} from '../src/services/nitroBoard.js';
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
it('requires reconciliation then advances only one verified cycle per click and stops at six',()=>{
  db.exec('SAVEPOINT n12');
  try{
    const now=Date.parse('2026-03-31T00:00:00Z');
    const read=()=>scanNitro(now).rows[0];
    expect(scanNitro(now)).toMatchObject({matched:3,once:1,skipped:1});
    expect(read().stage).toBe('review');
    const act=(a,m,t=now)=>updateNitro(read().id,read().rev,'manager',a,m,t);
    act('claim');expect(()=>act('done')).toThrow();
    act('verify',2);
    expect(read().due).toBe(now);
    expect(scanNitro(now-7*DAY).rows[0].stage).toBe('week');
    expect(scanNitro(now-DAY).rows[0].stage).toBe('urgent');
    for(let k=1;k<=5;k++){
      const t=read().due;
      act('claim',null,t);const prev=read();
      act('done',null,t);
      expect(()=>updateNitro(prev.id,prev.rev,'manager','done',null,t)).toThrow();
    }
    expect(scanNitro(now).completed).toBe(1);
  } finally {db.exec('ROLLBACK TO n12; RELEASE n12');}
});
it('writes a single silent staff board with verified emoji and no account data',async()=>{
  const emojis=new Collection();
  for(const key of 'clock created scan receipt tracking folder refresh num1 num2 num3 num4 num5'.split(' ')){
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
  expect(payload.allowedMentions.parse).toEqual([]);
  expect(JSON.stringify(payload)).not.toContain('customer');
  expect(payload.embeds[0].description).toContain('CN_000001');
});
