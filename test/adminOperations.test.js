import Database from 'better-sqlite3';
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { readProbeSummary } from '../src/services/operationsSnapshot.js';
import { listAdminOrders } from '../src/services/adminHistory.js';
import { bookingMessage, bookingOperations, connectBookingOperations, recentBookingOperations, relayBookingOperations } from '../src/services/bookingOperations.js';

let db;
beforeEach(() => { db = new Database(':memory:'); });
afterEach(() => db.close());

it('distinguishes unavailable and stale probes and only forwards fixed labels', async () => {
  const body = { sampledAt:123, stale:true, samples24h:78, gaps24h:2,
    trouble24h:{failed:1, recovered:2, slow:'internal detail', lastAt:99, note:'internal detail'},
    results:{live:'ok', ready:'ok', catalog:'ok', store1:'ok', store2:'internal detail'} };
  const request = async () => ({status:200, json:async()=>body});
  expect(await readProbeSummary(request,{})).toEqual({checkedAt:123, stale:true, samples:78, gaps:2, failed:['store2'],
    trouble:{failed:1, recovered:2, slow:null, lastAt:99}});
  expect((await readProbeSummary(async () => ({status:200, json:async()=>({...body, trouble24h:undefined})}),{})).trouble).toBeNull();
  expect(await readProbeSummary(async()=>({status:503}),{})).toBeNull();
});

it('filters before pagination, scopes tickets and counts from the Vietnam calendar day', () => {
  db.exec(`CREATE TABLE tickets(id,guild_id,customer_id,channel_id,related_order_code,last_activity_at,created_at);
    CREATE TABLE web_users(id,discord_id,display_name,discord_username,discord_avatar);
    CREATE TABLE orders(id,guild_id,order_code,product_name,quantity,customer_id,note,status,payment_status,
      payment_provider,total_amount,amount_paid,created_at,duration_months,duration_days,expiry_at,discord_product_url,
      claimed_by_id,ticket_id,ticket_channel_id);
    INSERT INTO tickets VALUES(9,'g','u','x','A','2026-04-17','2026-04-16'),
      (10,'z','u','x','A','2026-08-17',NULL),(11,'g','other','x','A','2026-10-15',NULL);
    INSERT INTO orders(id,guild_id,order_code,customer_id,claimed_by_id,status,created_at) VALUES
      (1,'g','A','u','staff','PROCESSING',datetime('now','-9 days')),
      (2,'g','B','u',NULL,'PROCESSING',datetime('now','-7 days')),
      (3,'g','C','u',NULL,'PROCESSING',datetime('now','-6 days')),
      (4,'z','D','u',NULL,'PROCESSING',datetime('now','-8 days')),
      (5,'g','E','u',NULL,'COMPLETED',datetime('now','-40 days'));`);
  const opts = { status:'PROCESSING', age:'7d', limit:1 };
  const result = listAdminOrders(db, 'g', opts);
  expect(result.total).toBe(2);
  expect(result.data[0]).toMatchObject({order_code:'A', claimed_by_id:'staff', ticket_last_activity_at:'2026-04-17 00:00:00'});
  expect(listAdminOrders(db, 'g', {...opts, offset:1}).data[0].order_code).toBe('B');
  expect(listAdminOrders(db, 'g', {status:'PROCESSING'}).total).toBe(3);
  expect(listAdminOrders(db, 'g', {age:'7d'}).total).toBe(4);
});

it('counts confirmed overlaps once, respects expired reservations, closed tickets and the guild', () => {
  db.exec(`CREATE TABLE tickets(id,status);
    CREATE TABLE booking_sessions(ticket_id,guild_id,customer_id,host_id,status,starts_at,ends_at,started_at);
    CREATE TABLE booking_invoices(ticket_id,kind,status);
    CREATE TABLE booking_auto_reservations(ticket_id,checkout_expires_at);
    INSERT INTO tickets VALUES(1,'OPEN'),(2,'OPEN'),(3,'OPEN'),(4,'OPEN'),(5,'CLOSED'),(6,'OPEN'),(7,'OPEN');
    INSERT INTO booking_sessions VALUES
      (1,'g','u1','h','ACTIVE',900,1500,950),
      (2,'g','u2','h','CONFIRMED',1200,1600,NULL),
      (3,'g','u3','h','CONFIRMED',1600,1700,NULL),
      (4,'g','u4',NULL,'REQUESTED',1900,2140,NULL),
      (5,'g','u5','h','CONFIRMED',1050,1600,NULL),
      (6,'g','u6','h','CONFIRMED',1250,1700,NULL),
      (7,'z','u7','h','CONFIRMED',1100,1700,NULL);
    INSERT INTO booking_invoices VALUES(1,'BASE','NEEDS_REVIEW'),(1,'EXTENSION','NEEDS_REVIEW'),(6,'BASE','PENDING');
    INSERT INTO booking_auto_reservations VALUES(6,999);`);
  expect(bookingOperations(db,'g',1000)).toEqual({ upcoming:2, waiting:1, active:1, conflicts:1, review:1, checkedAt:1000 });
});

it('forwards numeric fields only, ignores unrelated messages and expires stale samples', () => {
  const store = Object.assign(new EventEmitter(), {connected:true, env:{IS_CHILD_BOT:'true',ENV_FILE:'.env'}});
  store.send = vi.fn(msg => store.emit('message',msg));
  const booking = new EventEmitter();
  connectBookingOperations(db,'g',store);
  relayBookingOperations(booking,store);
  booking.emit('message','storefront-listening');
  const msg = {type:'cenar:booking-operations',data:{upcoming:0,waiting:1,active:2,conflicts:0,review:0,checkedAt:1000,secret:'private'}};
  expect(bookingMessage({...msg,data:{...msg.data,active:-1}})).toBeNull();
  booking.emit('message',msg);
  expect(store.send).toHaveBeenCalledTimes(1);
  expect(recentBookingOperations(1010)).toMatchObject({upcoming:0,waiting:1});
  expect(recentBookingOperations(1010)).not.toHaveProperty('secret');
  expect(recentBookingOperations(121000)).toBeNull();
});
