import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { db, initDatabase } from '../src/database/db.js';
import { execute as thongke } from '../src/commands/thongke.js';
import { parseBoostDate } from '../src/events/boostHandlers.js';
import { addCalendarMonths, calculateFamilyProgress } from '../src/services/spotifyFamilyUtils.js';
import { addSubscriptionMonths } from '../src/services/subscriptionService.js';
import { addYoutubeCalendarMonths } from '../src/services/youtubeRenewalUtils.js';
import { addOrderDuration } from '../src/utils/formatters.js';
import { addVietnamMonths, startOfVietnamDay, startOfVietnamMonth } from '../src/utils/time.js';

const at = (time) => new Date(`${time}+07:00`);
const months = (time, count) => addOrderDuration(at(time), { duration_months: count }).toISOString();

describe('calendar in Vietnam', () => {
  it('ends a pack on the last day of a shorter month instead of running into the next one', () => {
    expect(months('2026-12-31T15:00:00', 2)).toBe(at('2027-02-28T15:00:00').toISOString());
    expect(months('2027-01-31T15:00:00', 1)).toBe(at('2027-02-28T15:00:00').toISOString());
    expect(months('2026-12-31T15:00:00', 1)).toBe(at('2027-01-31T15:00:00').toISOString());
    expect(months('2027-08-31T15:00:00', 6)).toBe(at('2028-02-29T15:00:00').toISOString());
    expect(months('2026-12-15T15:00:00', 12)).toBe(at('2027-12-15T15:00:00').toISOString());
  });

  it('counts from the day the buyer sees, also between midnight and 7 in the morning', () => {
    expect(months('2027-01-01T00:30:00', 1)).toBe(at('2027-02-01T00:30:00').toISOString());
    expect(months('2027-03-01T01:00:00', 1)).toBe(at('2027-04-01T01:00:00').toISOString());
    expect(months('2027-05-01T06:59:00', 1)).toBe(at('2027-06-01T06:59:00').toISOString());
  });

  it('keeps day packs and permanent packs as they were', () => {
    expect(addOrderDuration(at('2026-12-31T15:00:00'), { duration_days: 7 }).toISOString()).toBe(at('2027-01-07T15:00:00').toISOString());
    expect(addOrderDuration(at('2026-12-31T15:00:00'), { duration_months: 0 })).toBeNull();
    expect(addVietnamMonths(at('2026-12-31T15:00:00'), 0).toISOString()).toBe(at('2026-12-31T15:00:00').toISOString());
  });

  it('starts the day and the month at midnight in Vietnam', () => {
    expect(startOfVietnamDay(at('2027-01-01T00:05:00')).toISOString()).toBe('2026-12-31T17:00:00.000Z');
    expect(startOfVietnamMonth(at('2027-01-01T00:05:00')).toISOString()).toBe('2026-12-31T17:00:00.000Z');
    expect(startOfVietnamDay(at('2026-12-31T23:59:00')).toISOString()).toBe('2026-12-30T17:00:00.000Z');
    expect(startOfVietnamMonth(at('2026-12-31T23:59:00')).toISOString()).toBe('2026-11-30T17:00:00.000Z');
  });
});

describe('renewal dates of the packs', () => {
  const next = (add) => (time, count) => new Date(add(at(time).toISOString(), count)).toISOString();
  it.each([['Nitro and Netflix', addSubscriptionMonths], ['YouTube', addYoutubeCalendarMonths], ['Spotify Family', addCalendarMonths]])
  ('%s counts from the day seen in Vietnam', (_, add) => {
    const later = next(add);
    // Bought just after midnight on the 1st: the old sum ended up to three days early.
    expect(later('2027-03-01T01:00:00', 2)).toBe(at('2027-05-01T01:00:00').toISOString());
    expect(later('2027-05-01T00:00:00', 1)).toBe(at('2027-06-01T00:00:00').toISOString());
    expect(later('2026-12-31T06:00:00', 2)).toBe(at('2027-02-28T06:00:00').toISOString());
    expect(later('2026-12-15T15:00:00', 12)).toBe(at('2027-12-15T15:00:00').toISOString());
  });

  it('shows a whole month between two renewals of a family', () => {
    const progress = calculateFamilyProgress({ next_renewal_at: at('2027-06-01T00:00:00').toISOString() }, 0, at('2027-05-02T00:00:00'));
    expect(progress).toMatchObject({ cycleTotalDays: 31, daysRemaining: 30 });
  });

  it('reads a typed boost date as the end of that day in Vietnam', () => {
    expect(parseBoostDate('28/02/2027')).toBe(at('2027-02-28T23:59:00').toISOString());
    expect(parseBoostDate('31/02/2027')).toBeUndefined();
    expect(parseBoostDate('mai')).toBeUndefined();
    expect(parseBoostDate('')).toBeNull();
  });
});

describe('/thongke in the first hour of the year', () => {
  const guild = 'test_thongke_new_year';
  const add = (code, time) => {
    const created = at(time).toISOString().slice(0, 19).replace('T', ' ');
    const ticket = db.prepare(`INSERT INTO tickets (ticket_code, guild_id, channel_id, customer_id, opened_by_id, ticket_type, status)
      VALUES (?, ?, ?, 'buyer', 'buyer', 'ORDER', 'CLOSED')`).run(`T_${code}`, guild, `channel_${code}`).lastInsertRowid;
    db.prepare(`INSERT INTO orders (order_code, guild_id, ticket_id, ticket_channel_id, customer_id, product_name, order_log_channel_id, created_by_id,
      total_amount, amount_paid, payment_status, status, created_at) VALUES (?, ?, ?, 'x', 'buyer', 'Test', 'log', 'staff', 1000, 1000, 'PAID', 'COMPLETED', ?)`)
      .run(code, guild, ticket, created);
  };
  const clear = () => ['orders', 'tickets'].forEach((table) => db.prepare(`DELETE FROM ${table} WHERE guild_id = ?`).run(guild));
  beforeAll(() => { initDatabase(); clear(); });
  afterEach(() => vi.useRealTimers());
  afterAll(clear);

  it('leaves the orders of the old year out of today and this month', async () => {
    const count = async (range) => {
      let reply;
      await thongke({ guildId: guild, deferReply: async () => {}, editReply: async (value) => { reply = value; }, options: { getString: () => range } });
      return Number(/Tổng Đơn Hàng[^\d]*?(\d+) đơn/s.exec(JSON.stringify(reply, (_, v) => (typeof v === 'bigint' ? String(v) : v)))?.[1]);
    };
    vi.useFakeTimers({ toFake: ['Date'], now: at('2027-01-01T00:30:00') });
    const before = [await count('today'), await count('month')];
    add('CN_NAMCU1', '2026-12-31T23:40:00');
    add('CN_NAMMOI1', '2027-01-01T00:10:00');
    expect([await count('today'), await count('month')]).toEqual(before.map((value) => value + 1));
  });
});
