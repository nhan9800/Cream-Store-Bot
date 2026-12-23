import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { ChannelType, PermissionFlagsBits as P, PermissionsBitField, MessageFlags } from 'discord.js';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const store = '1282637033340403754';
const original = { ...process.env };
let root, db, configDb, service, channel, client, time, read;
const at = Date.parse('2026-12-22T08:00:00+07:00');
beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'cenar-ops-'));
  process.env.ENV_FILE = path.join(root, 'no-env');
  process.env.DATABASE_PATH = path.join(root,'test.sqlite');
  process.env.GUILD_ID = store;
  process.env.ENCRYPTION_KEY = 'isolated-ops-test-only';
  const database = await import('../src/database/db.js');
  configDb = database.db;
  database.initDatabase();
  service = await import('../src/services/dailyOperations.js');
  db = new Database(':memory:');
  db.exec(configDb.prepare("SELECT sql FROM sqlite_master WHERE name='admin_daily_ops'").get().sql);
  db.exec('CREATE TABLE orders (guild_id TEXT,status TEXT,created_at TEXT)');
},30000);
afterAll(() => {
  service?.stopDailyCenter();
  db?.close(); configDb?.close(); process.env = original;
  if (root && path.dirname(root) === os.tmpdir()) fs.rmSync(root,{recursive:true,force:true});
});
beforeEach(() => {
  time = at;
  db.exec('DELETE FROM orders; DELETE FROM admin_daily_ops');
  const perms = bits => new PermissionsBitField(bits);
  channel = { id:'1514607032760799313', guildId:store, type:ChannelType.GuildText,
    permissionsFor:()=>perms([P.SendMessages,P.ViewChannel,P.ReadMessageHistory]),
    permissionOverwrites: {cache:new Map([[store,{id:store,allow:perms([]),deny:perms(P.ViewChannel)}]])},
    send:vi.fn(async()=>({id:'1'})) };
  const guild = {id:store,ownerId:'owner',roles:{cache:new Map()},channels:{fetch:vi.fn(async()=>channel)}};
  client = { user:{id:'bot'},guilds:{cache:new Map([[store,guild]])} };
  read = vi.fn(p=>({enabled:true,status:'READY',checkedAt:new Date(time).toISOString(),availableCount:3,
    changedCostCount:4,outOfStockCount:p==='dopermind'?17:1,blockedCount:p==='dopermind'?21:8,
    unreviewedCount:2,lockedCount:1,
    blockedReasons:{NO_PROFITABLE_PRICE:5,POLICY_EXCLUDED:p==='dopermind'?12:3},secret:'DO_NOT_LEAK'}));
});
it('builds the private action summary on the real migrated schema',()=>{
  const report=service.dailySnapshot(configDb,at,read);
  expect(report.work).toMatchObject({refundReview:0,gemini:0,spotify:0,nitro:{d1:0,d3:0,d7:0}});
  const payload=service.dailyMessage(report);
  expect(JSON.stringify(payload)).toContain('/admin/follow-up');
  expect(JSON.stringify(payload)).toContain('tổng tạm ẩn');
  expect(JSON.stringify(payload)).toContain('loại theo chính sách');
  expect(payload.allowedMentions.parse).toEqual([]);
});
const run = () => service.dailyRunner({db,client,read,now:()=>time,settings:()=>({manager_role_id:'admin'}),warn:vi.fn()});
it('uses the full guild queue and Vietnam date boundary, not a 150-row page',()=>{
  const add = db.prepare('INSERT INTO orders VALUES(?,?,?)');
  for (let i=0;i<160;i++) add.run(store,'PROCESSING','2026-12-15T16:59:59Z');
  add.run(store,'PROCESSING','2026-12-15T17:00:00Z');
  add.run(store,'REFUND_PENDING','2026-12-02');
  add.run(store,'CANCELLED','2026-12-01');
  add.run('foreign','PROCESSING','2025-12-10');
  const {current} = run().view();
  expect(current).toMatchObject({aged:160,processing:161,oldest:'2026-12-15',refunds:1});
  expect(current.sources.map(s=>s.stockouts)).toEqual([1,17]);
  expect(channel.send).not.toHaveBeenCalled();
});
it('does not post early, claims once across concurrent runs, restarts and an overnight rollover',async()=>{
  const first=run();
  time=at-1; await first.tick();
  expect(channel.send).not.toHaveBeenCalled();
  time=at;
  await Promise.all([first.tick(),run().tick(),first.tick()]);
  await run().tick();
  expect(channel.send).toHaveBeenCalledTimes(1);
  const card=channel.send.mock.calls[0][0];
  expect(card.allowedMentions).toMatchObject({parse:[],roles:[],users:[]});
  expect(card.flags & MessageFlags.SuppressNotifications).toBeTruthy();
  expect(JSON.stringify(card)).toContain('Dopermind');
  expect(JSON.stringify(card)).not.toMatch(/DO_NOT_LEAK|@everyone|@here/);
  expect(first.view().history[0]).toMatchObject({state:'SENT',day:'2026-12-22'});
  expect(first.view().nextAt).toBe(at+86400000);
  for(let i=1;i<=8;i++){time=at+i*86400000+60000;await first.tick();}
  expect(first.view().history).toHaveLength(7);
  expect(channel.send).toHaveBeenCalledTimes(9);
});
it('fails closed on public access and rechecks the private channel',async()=>{
  const runner = run();
  channel.permissionOverwrites.cache.set('staff',{id:'staff',allow:new PermissionsBitField(P.ViewChannel)});
  await runner.tick();
  expect(runner.view().route).toBe('NO_PRIVATE_CHANNEL');
  expect(channel.send).not.toHaveBeenCalled();
  channel.permissionOverwrites.cache.delete('staff'); time+=300001;
  await runner.tick();expect(channel.send).toHaveBeenCalledTimes(1);
});
it('will not resend after ambiguous delivery or a crash during a send',async()=>{
  channel.send.mockRejectedValueOnce(Error('timeout'));await run().tick();await run().tick();
  expect(run().view().history[0].state).toBe('CHECK');
  db.exec("UPDATE admin_daily_ops SET state='PENDING'");await run().tick();
  expect(channel.send).toHaveBeenCalledTimes(1);
});
it('keeps missing, stale and disabled sources distinct from zeroes',async()=>{
  read.mockImplementationOnce(()=>{throw Error('offline')}).mockReturnValueOnce({enabled:true,status:'READY',checkedAt:new Date(time-3600001).toISOString()});
  await run().tick();
  expect(run().view().history[0].sources).toEqual([{provider:'cdkvietnam',status:'UNAVAILABLE'},{provider:'dopermind',status:'STALE'}]);
  read.mockReturnValue({enabled:false});
  expect(run().view().current.sources[0]).toEqual({provider:'cdkvietnam',status:'DISABLED'});
});
it('exposes only admin aggregates for the store owning the scheduler',()=>{
  service.startDailyCenter(db,client);
  try {
    expect(service.readDailyCenter('other')).toBeNull();
    expect(service.readDailyCenter(store).current.processing).toBe(0);
    expect(channel.send).not.toHaveBeenCalled();
  } finally {service.stopDailyCenter();}
  expect(service.readDailyCenter(store)).toBeNull();
});
