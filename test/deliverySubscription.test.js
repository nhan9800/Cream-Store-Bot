import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SPOTIFY_PRODUCTS } from '../src/config/spotifyIndividual.js';
import { addOrderDuration } from '../src/utils/formatters.js';
import { db, initDatabase } from '../src/database/db.js';
import { decrypt, encrypt } from '../src/utils/crypto.js';
import {
  getSubscriptionProgress, deleteSubscription, findSubscriptions, getSubscriptionById, getSubscriptionHistory, markCustomerResponse,
} from '../src/services/subscriptionService.js';
import {
  backfillRecentDeliverySubscriptions,
  buildDeliverySubscriptionInput,
  syncDeliverySubscription,
} from '../src/services/deliverySubscriptionService.js';

const ORDER_CODE = `TEST_SUB_${Date.now()}`;
const BACKFILL_ORDER_CODE = `${ORDER_CODE}_BACKFILL`;
const BACKFILL_TICKET_CHANNEL = `${ORDER_CODE}_CHANNEL`;
const originalEncryptionKey = process.env.ENCRYPTION_KEY;

const netflixOrder = {
  guild_id: 'test_delivery_subscription',
  order_code: ORDER_CODE,
  customer_id: '123456789012345678',
  product_name: 'Netflix Premium 3 Tháng',
  service_type: 'netflix',
  duration_months: 3,
  delivered_at: '2026-08-08T12:00:00.000Z',
};

describe('/giaohang subscription synchronization', () => {
  beforeAll(() => {
    process.env.ENCRYPTION_KEY = originalEncryptionKey || 'test-delivery-subscription-encryption-key';
    initDatabase();
    db.prepare('DELETE FROM subscription_accounts WHERE related_order_code IN (?, ?)').run(ORDER_CODE, BACKFILL_ORDER_CODE);
    db.prepare('DELETE FROM orders WHERE order_code = ?').run(BACKFILL_ORDER_CODE);
    db.prepare('DELETE FROM tickets WHERE channel_id = ?').run(BACKFILL_TICKET_CHANNEL);
  });

  afterAll(() => {
    db.prepare('DELETE FROM subscription_accounts WHERE related_order_code IN (?, ?)').run(ORDER_CODE, BACKFILL_ORDER_CODE);
    db.prepare('DELETE FROM orders WHERE order_code = ?').run(BACKFILL_ORDER_CODE);
    db.prepare('DELETE FROM tickets WHERE channel_id = ?').run(BACKFILL_TICKET_CHANNEL);
    if (originalEncryptionKey === undefined) delete process.env.ENCRYPTION_KEY;
    else process.env.ENCRYPTION_KEY = originalEncryptionKey;
  });

  it.each([[0, 6, '2027-07-31T12:00:00.000Z'], [1, 13, '2028-02-29T12:00:00.000Z']])('tracks email-only Spotify Family pack %i through all %i months even after redelivery', (index, months, expiry) => {
    const order = { ...netflixOrder, order_code: ORDER_CODE + '_FAMILY', product_name: SPOTIFY_PRODUCTS[index].name,
      service_type: 'spotify', duration_months: months, delivered_at: '2027-01-31T12:00:00.000Z' };
    const input = { order, gmailEmail: 'family@example.test' };
    expect(() => buildDeliverySubscriptionInput({ order })).toThrow(/email/i);
    expect(() => buildDeliverySubscriptionInput({ ...input, order: netflixOrder })).toThrow(/mật khẩu/);
    expect(addOrderDuration(order.delivered_at, order).toISOString()).toBe(expiry);
    try {
      const sub = syncDeliverySubscription(input);
      expect(sub).toMatchObject({ service_type: 'spotify_family', gmail_password: '', renewal_mode: 'full_paid',
        total_duration_months: months, renewal_cycle_months: 0, next_renewal_at: null, expiry_at: expiry });
      expect(getSubscriptionProgress(sub)).toMatchObject({ nextAction: 'DISCONNECT', nextActionAt: expiry });
      expect(syncDeliverySubscription(input)).toMatchObject({ id: sub.id, gmail_password: '', expiry_at: expiry });
    } finally {
      db.prepare('DELETE FROM subscription_accounts WHERE related_order_code = ?').run(order.order_code);
    }
  });

  it('tracks Individual renewals without assigning old Family data', () => {
    const build = product_name => buildDeliverySubscriptionInput({
      order: { ...netflixOrder, product_name, service_type: 'spotify', duration_months: 6 },
      profile: 'Family A', gmailEmail: 'test@example.com', gmailPassword: 'mock-password',
    });
    expect(build('<:spotify:123456789012345678> Spotify Premium Individual 6 Tháng')).toMatchObject({
      serviceType: 'spotify', spotifyFamilyName: null, renewalCycleMonths: 1, totalDurationMonths: 6,
    });
    expect(build('Spotify Premium 6 Tháng')).toMatchObject({ serviceType: 'spotify_family', spotifyFamilyName: 'Family A' });
    expect(build('spo3m').serviceType).toBe('spotify_family');
  });

  it('builds the Netflix renewal schedule from the delivered order', () => {
    const input = buildDeliverySubscriptionInput({
      order: netflixOrder,
      gmailEmail: 'customer@example.com',
      gmailPassword: 'first-password',
      profile: 'Cenar 01',
      customerDiscordName: 'customer',
    });

    expect(input).toMatchObject({
      serviceType: 'netflix',
      renewalMode: 'auto_cycle',
      renewalCycleMonths: 1,
      totalDurationMonths: 3,
      relatedOrderCode: ORDER_CODE,
      note: 'Profile: Cenar 01',
    });
  });

  it('uses the required two-month renewal cycle for a long Nitro order', () => {
    const input = buildDeliverySubscriptionInput({
      order: {
        ...netflixOrder,
        order_code: `${ORDER_CODE}_NITRO`,
        service_type: 'discord',
        product_name: 'Discord Nitro 12 Tháng',
        duration_months: 12,
      },
      gmailEmail: 'nitro@example.com',
      gmailPassword: 'nitro-password',
    });
    expect(input).toMatchObject({
      serviceType: 'nitro',
      renewalMode: 'auto_cycle',
      renewalCycleMonths: 2,
      totalDurationMonths: 12,
    });
  });

  it('does not convert a day-based order into an incorrect one-month subscription', () => {
    const input = buildDeliverySubscriptionInput({
      order: {
        ...netflixOrder,
        order_code: `${ORDER_CODE}_7D`,
        duration_months: 0,
        duration_days: 7,
      },
      gmailEmail: 'seven-days@example.com',
      gmailPassword: 'seven-days-password',
    });
    expect(input).toBeNull();
  });

  it('upserts by order code instead of creating duplicate website records', () => {
    const first = syncDeliverySubscription({
      order: netflixOrder,
      gmailEmail: 'customer@example.com',
      gmailPassword: 'first-password',
      profile: 'Cenar 01',
      customerDiscordName: 'customer',
    });
    db.prepare(`
      UPDATE subscription_accounts
      SET purchase_date = '2026-07-01T12:00:00.000Z',
          next_renewal_at = '2026-09-01T12:00:00.000Z',
          expiry_at = '2026-10-01T12:00:00.000Z',
          times_renewed = 1,
          renewal_remind_sent_at = '2026-08-29T12:00:00.000Z',
          admin_reminder_stage = 'UPCOMING_3D',
          admin_reminder_sent_at = '2026-08-29T12:00:00.000Z',
          admin_reminder_for_at = '2026-09-01T12:00:00.000Z',
          admin_reminder_message_id = '123456789012345678',
          admin_reminder_channel_id = '234567890123456789',
          admin_last_completed_for_at = '2026-08-01T12:00:00.000Z'
      WHERE id = ?
    `).run(first.id);
    const second = syncDeliverySubscription({
      order: netflixOrder,
      gmailEmail: 'updated@example.com',
      gmailPassword: 'updated-password',
      profile: 'Cenar 02',
      customerDiscordName: 'customer',
    });

    const rows = db.prepare('SELECT * FROM subscription_accounts WHERE related_order_code = ?').all(ORDER_CODE);
    expect(rows).toHaveLength(1);
    expect(second.id).toBe(first.id);
    expect(rows[0].gmail_email).toBe('updated@example.com');
    expect(decrypt(rows[0].gmail_password)).toBe('updated-password');
    expect(rows[0].note).toBe('Profile: Cenar 02');
    expect(rows[0]).toMatchObject({
      purchase_date: '2026-07-01T12:00:00.000Z',
      next_renewal_at: '2026-09-01T12:00:00.000Z',
      expiry_at: '2026-10-01T12:00:00.000Z',
      times_renewed: 1,
      renewal_remind_sent_at: '2026-08-29T12:00:00.000Z',
      admin_reminder_stage: 'UPCOMING_3D',
      admin_reminder_sent_at: '2026-08-29T12:00:00.000Z',
      admin_reminder_for_at: '2026-09-01T12:00:00.000Z',
      admin_reminder_message_id: '123456789012345678',
      admin_reminder_channel_id: '234567890123456789',
      admin_last_completed_for_at: '2026-08-01T12:00:00.000Z',
    });
  });

  it('requires both credentials for a tracked subscription', () => {
    expect(() => buildDeliverySubscriptionInput({
      order: netflixOrder,
      gmailEmail: 'customer@example.com',
      gmailPassword: '',
    })).toThrow(/Gmail và mật khẩu/);
  });

  it('backfills a missing Netflix renewal but never recreates it after an admin archives it', () => {
    const timestamp = new Date().toISOString();
    const ticket = db.prepare(`
      INSERT INTO tickets (
        guild_id, channel_id, customer_id, opened_by_id,
        ticket_type, status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      'test_delivery_subscription',
      BACKFILL_TICKET_CHANNEL,
      '123456789012345678',
      'test_staff',
      'ORDER',
      'CLOSED',
      timestamp,
    );

    db.prepare(`
      INSERT INTO orders (
        order_code, guild_id, ticket_id, ticket_channel_id, customer_id,
        product_name, quantity, total_amount, amount_paid, payment_provider,
        payment_status, status, order_log_channel_id, created_by_id,
        duration_months, service_type, delivered_at,
        credential_email, credential_password, credential_profile,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      BACKFILL_ORDER_CODE,
      'test_delivery_subscription',
      Number(ticket.lastInsertRowid),
      BACKFILL_TICKET_CHANNEL,
      '123456789012345678',
      'Netflix Premium 1 Tháng',
      1,
      50000,
      50000,
      'PAYOS',
      'PAID',
      'COMPLETED',
      'test_order_log_channel',
      'test_staff',
      1,
      'netflix',
      timestamp,
      encrypt('backfill@example.com'),
      encrypt('backfill-password'),
      encrypt('Cenar Backfill'),
      timestamp,
      timestamp,
    );

    const result = backfillRecentDeliverySubscriptions({ lookbackDays: 14 });
    const row = db.prepare('SELECT * FROM subscription_accounts WHERE related_order_code = ?').get(BACKFILL_ORDER_CODE);

    expect(result.created).toBeGreaterThanOrEqual(1);
    expect(result.failed).toHaveLength(0);
    expect(row.service_type).toBe('netflix');
    expect(row.note).toBe('Profile: Cenar Backfill');
    expect(decrypt(row.gmail_password)).toBe('backfill-password');

    const original = db.prepare('SELECT * FROM orders WHERE order_code = ?').get(BACKFILL_ORDER_CODE);
    const history = getSubscriptionHistory(row.id);
    expect(deleteSubscription(row.id, { actorId: 'test_staff', source: 'ADMIN_API' }).changes).toBe(1);
    expect(deleteSubscription(row.id, { actorId: 'test_staff', source: 'ADMIN_API' }).changes).toBe(0);
    expect(getSubscriptionById(row.id)).toBeNull();
    expect(findSubscriptions(original.guild_id, BACKFILL_ORDER_CODE)).toEqual([]);
    expect(markCustomerResponse(row.id, 'NO')).toBeNull();
    const [archive, ...retainedHistory] = getSubscriptionHistory(row.id);
    expect(archive).toMatchObject({ event_type: 'ARCHIVED', actor_id: 'test_staff', source: 'ADMIN_API', note: row.status });
    expect(retainedHistory).toEqual(history);

    expect(syncDeliverySubscription({ order: original, gmailEmail: 'retry@example.com', gmailPassword: 'retry-secret' })).toBeNull();
    expect(backfillRecentDeliverySubscriptions({ lookbackDays: 14 }).created).toBe(0);
    expect(db.prepare('SELECT * FROM subscription_accounts WHERE related_order_code = ?').all(BACKFILL_ORDER_CODE))
      .toEqual([expect.objectContaining({ id: row.id, status: 'ARCHIVED', gmail_password: row.gmail_password })]);
    expect(db.prepare('SELECT * FROM orders WHERE order_code = ?').get(BACKFILL_ORDER_CODE)).toEqual(original);
  });
});
