import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { STORE_ONE_GUILD_ID as guildId } from '../src/utils/locale.js';
import { readSupplierOperations } from '../src/services/supplierAutobuyOperations.js';

const now = Date.parse('2026-12-14T05:00:00.000Z');
let db;
beforeEach(() => {
  db = new Database(':memory:');
  db.exec(`CREATE TABLE orders(order_code TEXT PRIMARY KEY,guild_id TEXT,customer_id TEXT,paid_at TEXT,
    fulfillment_mode TEXT,payment_status TEXT,status TEXT,total_amount INTEGER);
    CREATE TABLE supplier_autobuy_intents(order_code TEXT PRIMARY KEY,guild_id TEXT,customer_id TEXT,status TEXT,provider TEXT);`);
});
afterEach(() => db.close());
function add(n, { provider = 'cdkvietnam', status = 'PROCESSING', payment = 'PAID', state = 'PENDING',
  time = '2026-12-14T04:45:00.000Z', guild = guildId, owner = 'private', mode = 'SUPPLIER' } = {}) {
  const code = 'CN_' + (100000 + n);
  db.prepare('INSERT INTO orders VALUES (?,?,?,?,?,?,?,?)').run(code, guild, 'private', time, mode, payment, status, n * 1000);
  db.prepare('INSERT INTO supplier_autobuy_intents VALUES (?,?,?,?,?)').run(code, guild, owner, state, provider);
}
const read = (days = 1, page = 0) => readSupplierOperations(db, { guildId, days, page, now });
describe('manager-only AutoBuy snapshot', () => {
  it('uses Vietnam calendar boundaries and separates the all-time queue from period sales', () => {
    add(1, { time: '2026-12-13T17:00:00Z', status: 'COMPLETED', state: 'DELIVERED' });
    add(2, { time: '2026-12-13T16:59:59Z', state: 'WAITING_SUPPLIER_FUNDS' });
    add(3, { time: '2026-12-07T17:00:00Z', provider: 'dopermind', state: 'REVIEW' });
    add(4, { time: '2026-12-07T16:59:59Z', provider: 'dopermind', state: 'DELIVERY_PENDING' });
    add(5, { provider: 'dopermind', state: 'UNKNOWN' });
    add(6, { time: '2026-12-14T04:45:01Z' });
    db.pragma('query_only=ON');
    const day = read();
    expect(day.sources[0]).toMatchObject({ orders: 2, value: 7000, completed: 1, waiting: 2, funding: 1, overdue: 1 });
    expect(day.sources[1]).toMatchObject({ orders: 1, value: 5000, waiting: 3, review: 2, overdue: 3 });
    const week = read(7);
    expect(week.sources.map(s => s.value)).toEqual([9000,8000]);
    expect(day.queue).toEqual(week.queue);
    expect(day.queue[0].code).toBe('CN_100004');
    expect(JSON.stringify(day)).not.toContain('private');
  });
  it('excludes unconfirmed, other store, refund, non-supplier and mismatched rows', () => {
    add(1, { payment: 'UNPAID' }); add(2, { guild: 'other' }); add(3, { mode: 'MANUAL' });
    add(4, { status: 'REFUND_PENDING' }); add(5, { owner: 'other' }); add(6, { provider: 'other' });
    add(7, { status: 'CANCELLED' }); add(8, { status: 'REFUNDED' });
    expect(read().sources.map(s => [s.orders,s.waiting,s.value])).toEqual([[0,0,0],[0,0,0]]);
    expect(read().queue).toEqual([]);
    expect(() => read(2)).toThrow();
    expect(() => read(1,-1)).toThrow();
    expect(() => readSupplierOperations(db, { guildId: 'other', days: 1, page: 0 })).toThrow();
  });
  it('paginates deterministically and clamps once the queue shrinks', () => {
    for (let i=8; i>0; i--) add(i);
    expect(read().queue.map(x=>x.code)).toEqual([1,2,3,4,5,6].map(n=>'CN_'+(100000+n)));
    expect(read(1,1).queue.map(x=>x.code)).toEqual(['CN_100007','CN_100008']);
    db.exec("UPDATE orders SET status='COMPLETED' WHERE total_amount>=6000");
    expect(read(1,1)).toMatchObject({ page: 0, pages: 1, count: 5 });
  });
});
