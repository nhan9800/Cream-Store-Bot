import { SPOTIFY_PRODUCTS } from '../src/config/spotifyIndividual.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';

let tempRoot;
let db;
let orderLinks;
let orderService;
let spotify;
let youtube;
let createSubscriptionHandler;
const previousEnv = {
  ENV_FILE: process.env.ENV_FILE,
  DATABASE_PATH: process.env.DATABASE_PATH,
  ENCRYPTION_KEY: process.env.ENCRYPTION_KEY,
  GUILD_ID: process.env.GUILD_ID,
};

function insertOrder({ code, channel, product, serviceType = 'other', customerId, customerName = null, customerGmail = null, months, amount }) {
  const expiryAt = new Date(Date.UTC(2026, 7 + months, 1)).toISOString();
  const ticket = db.prepare(`
    INSERT INTO tickets (ticket_code, guild_id, channel_id, customer_id, opened_by_id, created_at)
    VALUES (?, 'TEST_GUILD', ?, ?, ?, ?)
  `).run(`T-${code}`, `ticket-${channel}`, customerId, customerId, '2026-08-01T00:00:00.000Z');
  db.prepare(`
    INSERT INTO orders (
      order_code, guild_id, ticket_id, ticket_channel_id, customer_id,
      product_name, service_type, customer_name, customer_gmail, quantity,
      total_amount, amount_paid, payment_status, status,
      duration_months, order_log_channel_id, created_by_id,
      paid_at, completed_at, expiry_at, created_at, updated_at,
      credential_email, credential_password
    ) VALUES (
      ?, 'TEST_GUILD', ?, ?, ?,
      ?, ?, ?, ?, 1,
      ?, ?, 'PAID', 'COMPLETED',
      ?, 'ORDER_LOG', 'ADMIN',
      '2026-08-01T00:00:00.000Z', '2026-08-01T00:10:00.000Z', ?,
      '2026-08-01T00:00:00.000Z', '2026-08-01T00:10:00.000Z',
      'encrypted-delivery-email', 'encrypted-delivery-password'
    )
  `).run(code, Number(ticket.lastInsertRowid), `order-${channel}`, customerId, product, serviceType, customerName, customerGmail, amount, amount, months, expiryAt);
}

beforeAll(async () => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cenar-order-link-'));
  process.env.ENV_FILE = path.join(tempRoot, '.env.test');
  process.env.DATABASE_PATH = path.join(tempRoot, 'order-link.sqlite');
  process.env.ENCRYPTION_KEY = 'order-link-service-test-key';
  process.env.GUILD_ID = 'TEST_GUILD';
  const database = await import('../src/database/db.js');
  db = database.db;
  database.initDatabase();
  orderLinks = await import('../src/services/orderLinkService.js');
  orderService = await import('../src/services/orderService.js');
  spotify = await import('../src/services/spotifyFamilyService.js');
  youtube = await import('../src/services/youtubeRenewalService.js');
  const adminRoutes = await import('../src/services/adminApiRoutes.js');
  const app = {
    get() {},
    put() {},
    delete() {},
    post(pathname, ...handlers) {
      if (pathname === '/api/bot/admin/subscriptions') {
        createSubscriptionHandler = handlers.at(-1);
      }
    },
  };
  adminRoutes.registerAdminRoutes(app);

  db.prepare(`
    INSERT INTO web_users (id, email, display_name, discord_id, discord_username, google_email, role)
    VALUES ('web-1', 'login@example.com', 'Web Customer', '123456789012345678', 'discord.customer', 'spotify@gmail.com', 'member')
  `).run();
  insertOrder({
    code: 'CN_SPOTIFY_01',
    channel: 'spotify',
    product: 'Spotify Premium 3 Tháng',
    customerId: '123456789012345678',
    customerName: 'Discord 123456789012345678',
    months: 3,
    amount: 150_000,
  });
  insertOrder({
    code: 'CN_YOUTUBE_01',
    channel: 'youtube',
    product: 'YouTube Premium 6 Tháng (Đổi Family Mỗi Tháng)',
    customerId: '987654321098765432',
    customerName: 'Khách YouTube',
    customerGmail: 'youtube@gmail.com',
    months: 6,
    amount: 300_000,
  });
  insertOrder({
    code: 'CN_LEGACY_SPOTIFY_01',
    channel: 'legacy-spotify',
    product: 'Sờ Pót Ti Fy 12 Tháng',
    serviceType: 'other',
    customerId: '123456789012345678',
    customerName: 'Discord 123456789012345678',
    months: 12,
    amount: 320_000,
  });
  insertOrder({
    code: 'CN_SPOTIFY_SHORT_01',
    channel: 'spotify-short',
    product: '<:S_:1208731645339762738> spo3m',
    customerId: '123456789012345678',
    months: 3,
    amount: 100_000,
  });
});

afterAll(() => {
  if (db?.open) db.close();
  if (tempRoot && tempRoot.startsWith(os.tmpdir())) fs.rmSync(tempRoot, { recursive: true, force: true });
  for (const [key, value] of Object.entries(previousEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe('Order link service', () => {
  test('returns a safe normalized bot order and resolves customer identity', () => {
    const order = orderLinks.resolveOrderLink(' cn_spotify_01 ', {
      expectedService: 'SPOTIFY',
      guildId: 'TEST_GUILD',
    });
    expect(order).toMatchObject({
      orderCode: 'CN_SPOTIFY_01',
      serviceFamily: 'SPOTIFY',
      customerName: 'discord.customer',
      discordId: '123456789012345678',
      customerEmail: 'spotify@gmail.com',
      durationMonths: 3,
      totalAmount: 150_000,
    });
    expect(order).not.toHaveProperty('credentialEmail');
    expect(order).not.toHaveProperty('credentialPassword');
  });

  test('only exposes delivery credentials when an admin lookup explicitly requests them', () => {
    const order = orderLinks.resolveOrderLink('CN_SPOTIFY_01', {
      expectedService: 'SPOTIFY',
      guildId: 'TEST_GUILD',
      includeCredentials: true,
    });
    expect(order).toMatchObject({
      credentialEmail: 'encrypted-delivery-email',
      credentialPassword: 'encrypted-delivery-password',
      startedAt: '2026-08-01T00:10:00.000Z',
    });
  });

  test.each([
    ['Netflix Premium 4K', 'netflix', 'NETFLIX', 'netflix'],
    ['<:nf:1234> nf1m', 'netflix', 'NETFLIX', 'netflix'],
    ['spo3m', 'spotify', 'SPOTIFY', 'spotify_family'],
    ['x1 <:S_:123456789012345678> spo3m · 3 tháng', 'spotify', 'SPOTIFY', 'spotify_family'],
    ['Spo 3 tháng (chính chủ)', 'spotify', 'SPOTIFY', 'spotify_family'],
    ['Spotify Premium • SPO3M', 'spotify', 'SPOTIFY', 'spotify_family'],
    ['nf1m Private 4K · 1 tháng', 'netflix', 'NETFLIX', 'netflix'],
    ['<a:spotify:9999> YTP6M • ổn định', 'youtube', 'YOUTUBE', 'youtube'],
    ['x1 Nitro2m (gia hạn)', 'discord', 'NITRO', 'nitro'],
    ['x1 adobe1m · cấp acc', 'ai', 'OTHER', null],
    ['yt3m + Netflix', 'other', 'OTHER', null],
    ['YouTube + spo3m', 'other', 'OTHER', null],
    ['internet3m', 'other', 'OTHER', null],
    ['<:spo3m:1234> mã nội bộ', 'other', 'OTHER', null],
    ['<a:youtube:1234> yt12m', 'youtube', 'YOUTUBE', 'youtube'],
    ['YouTube Premium 6 Tháng', 'youtube', 'YOUTUBE', 'youtube'],
    ['Discord Nitro Boost 12 tháng', 'discord', 'NITRO', 'nitro'],
    ['Discord Server Boost 14 Boosts', 'discord', 'OTHER', null],
    ['Decor Discord (Acc Có Nitro)', 'decor', 'OTHER', null],
    ['Gearup Booster 12 tháng', 'gearup', 'OTHER', null],
    ['Bot Booking / Bảng Giá / Store Custom', 'service', 'OTHER', null],
    ['Fix Bot Lỗi & Nâng Cấp Giao Diện', 'service', 'OTHER', null],
    ['Duy trì bot', 'service', 'OTHER', null],
    ['Locket Gold', 'premium', 'OTHER', null],
    ['Adobe Premium', 'ai', 'OTHER', null],
    ['<:spotify:4321> adobe1m', 'ai', 'OTHER', null],
    ['Gemini Pro + 5 TB', 'ai', 'OTHER', null],
    ['Office 365', 'ai', 'OTHER', null],
    ['Chat GPT Plus', 'ai', 'OTHER', null],
    ['Claude Pro', 'ai', 'OTHER', null],
    ['CapCut Premium', 'ai', 'OTHER', null],
    ['Internet Premium', 'other', 'OTHER', null],
    ['<:spotify:4321>', 'other', 'OTHER', null],
    ['YouTube + Netflix', 'other', 'OTHER', null],
    ['', 'other', 'OTHER', null],
  ])('agrees across creation, linking and delivery for %s', async (name, type, family, renewal) => {
    const { detectDeliverySubscriptionService } = await import('../src/services/deliverySubscriptionService.js');
    expect(orderService.detectServiceType(name)).toBe(type);
    expect(orderLinks.detectLinkedOrderService(name, 'other')).toBe(family);
    expect(detectDeliverySubscriptionService({ product_name: name, service_type: type })).toBe(renewal);
  });

  test('uses expression indexes on all three code lookups', () => {
    for (const [table, expression, key] of [
      ['orders', 'UPPER(TRIM(order_code))', 'idx_orders_link_code'],
      ['spotify_family_members', 'UPPER(related_order_code)', 'idx_spotify_link_code'],
      ['youtube_memberships', 'UPPER(related_order_code)', 'idx_youtube_link_code'],
    ]) {
      const plan = db.prepare('EXPLAIN QUERY PLAN SELECT 1 FROM ' + table + ' WHERE ' + expression + ' = ?').all('CN_TEST');
      expect(plan.some(row => row.detail.includes('SEARCH') && row.detail.includes(key))).toBe(true);
    }
  });

  test('does not depend on Discord REST when a verified name is already available', async () => {
    const order = orderLinks.resolveOrderLink('CN_SPOTIFY_01');
    const client = { users: { fetch: vi.fn() } };
    expect(await orderLinks.hydrateOrderDiscordCustomer(client, order)).toBe(order);
    expect(client.users.fetch).not.toHaveBeenCalled();
  });

  test('limits optional name lookups without sharing orders or performing delayed writes', async () => {
    vi.useFakeTimers();
    try {
      const row = orderLinks.resolveOrderLink('CN_SPOTIFY_01');
      const order = { ...row, customerName: 'Discord ' + row.discordId };
      const other = { ...order, orderId: -1, orderCode: 'CN_OTHER' };
      let finish;
      const client = { users: { fetch: vi.fn(() => new Promise(resolve => { finish = resolve; })) } };
      const run = value => orderLinks.hydrateOrderDiscordCustomer(client, value);
      const waiting = Promise.all([run(order), run(other)]);
      await vi.advanceTimersByTimeAsync(800);
      const result = await waiting;
      expect(result[0]).toBe(order);
      expect(result[1]).toBe(other);
      expect(client.users.fetch).toHaveBeenCalledOnce();
      finish({ username: 'too-late' });
      await vi.advanceTimersByTimeAsync(1);
      expect(orderLinks.resolveOrderLink(row.orderCode).customerName).toBe(row.customerName);
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });

  test('rejects stale YouTube metadata for positively identified non-YouTube orders', () => {
    expect(orderLinks.detectLinkedOrderService('Adobe Premium', 'youtube')).toBe('OTHER');
    expect(orderLinks.detectLinkedOrderService('Netflix Premium', 'youtube')).toBe('NETFLIX');
    expect(orderLinks.detectLinkedOrderService('Decor Discord (Acc Có Nitro)', 'discord')).toBe('OTHER');
  });

  test('detects every service supported by the subscription dashboard', () => {
    expect(orderLinks.detectLinkedOrderService('Discord Nitro Boost 6 Tháng')).toBe('NITRO');
    expect(orderLinks.detectLinkedOrderService('Netflix Premium 4K')).toBe('NETFLIX');
    expect(orderLinks.detectLinkedOrderService('CapCut Pro 1 Tháng')).toBe('OTHER');
  });

  test('recognizes phonetic Spotify labels used by legacy Discord products', () => {
    expect(orderLinks.detectLinkedOrderService('Sờ Pót Ti Fy 12 Tháng', 'other')).toBe('SPOTIFY');
    expect(orderService.detectServiceType('Sờ Pót Ti Fy 12 Tháng')).toBe('spotify');
    expect(orderService.detectServiceType('Gói Premium 12 Tháng', 'spotify')).toBe('spotify');
    expect(orderLinks.resolveOrderLink('CN_LEGACY_SPOTIFY_01', {
      expectedService: 'SPOTIFY',
      guildId: 'TEST_GUILD',
    }).serviceFamily).toBe('SPOTIFY');
  });

  test('recognizes Spotify SKU labels with custom emojis and autofills the matching Family member', () => {
    expect(orderLinks.resolveOrderLink('CN_SPOTIFY_SHORT_01', {
      expectedService: 'SPOTIFY',
      guildId: 'TEST_GUILD',
    })).toMatchObject({ serviceFamily: 'SPOTIFY', serviceType: 'other', durationMonths: 3 });
    expect(orderService.detectServiceType('<a:music:123456789012345678> SPO12M')).toBe('spotify');
    expect(orderLinks.detectLinkedOrderService('CapCut Pro spo3m')).toBe('OTHER');
    expect(orderLinks.detectLinkedOrderService('<:spo3m:1208731645339762738>')).toBe('OTHER');
    const family = spotify.createSpotifyFamily({
      guildId: 'TEST_GUILD',
      name: 'Spotify Test Family',
      loginEmail: 'owner@spotify.test',
      loginPassword: 'secret',
      cycleStartedAt: '2026-08-01T00:00:00.000Z',
      nextRenewalAt: '2026-09-01T00:00:00.000Z',
    });
    const member = spotify.createSpotifyFamilyMember(family.id, {
      spotifyUsername: 'student-profile',
      relatedOrderCode: 'cn_spotify_short_01',
    });
    expect(member).toMatchObject({
      relatedOrderCode: 'CN_SPOTIFY_SHORT_01',
      spotifyEmail: 'spotify@gmail.com',
      customerName: 'discord.customer',
      discordId: '123456789012345678',
      purchasedMonths: 3,
    });
  });

  test.each([[6, '2027-02-01T00:00:00.000Z'], [13, '2027-09-01T00:00:00.000Z']])('links the %i-month plan to Spotify Family with the order expiry', (months, expiry) => {
    const plan = SPOTIFY_PRODUCTS.find(item => item.duration_months === months);
    const code = `CN_SPOTIFY_${months}`;
    insertOrder({ code, channel: `spotify-${months}`, product: plan.name, serviceType: plan.service_type,
      customerId: 'web-1', months: plan.duration_months, amount: plan.price });
    db.prepare('UPDATE orders SET credential_password = NULL WHERE order_code = ?').run(code);
    const result = responseRecorder();
    createSubscriptionHandler({ body: { relatedOrderCode: code, serviceType: 'spotify_family' } }, result);
    expect(result.statusCode).toBe(200);
    expect(result.payload.data).toMatchObject({
      service_type: 'spotify_family', total_duration_months: months, renewal_mode: 'full_paid',
      gmail_password: '', next_renewal_at: null,
    });
    const family = spotify.createSpotifyFamily({
      guildId: 'TEST_GUILD', name: `Family VN ${months}`, loginEmail: 'owner@example.test', loginPassword: 'fixture',
      cycleStartedAt: '2026-08-01T00:00:00.000Z', nextRenewalAt: '2026-09-01T00:00:00.000Z',
    });
    const member = spotify.createSpotifyFamilyMember(family.id, {
      spotifyUsername: 'fixture-profile', relatedOrderCode: code,
    });
    expect(member).toMatchObject({ purchasedMonths: months, memberExpiryAt: expiry });
  });

  test('autofills YouTube commitment data and rejects a wrong product link', () => {
    const source = youtube.createYoutubeSource({ guildId: 'TEST_GUILD', name: 'Nguồn YouTube Test', defaultCycleCost: 30_000 });
    const membership = youtube.createYoutubeMembership({
      guildId: 'TEST_GUILD',
      sourceId: source.id,
      relatedOrderCode: 'CN_YOUTUBE_01',
      paidCycles: 1,
    });
    expect(membership).toMatchObject({
      relatedOrderCode: 'CN_YOUTUBE_01',
      customerGmail: 'youtube@gmail.com',
      customerName: 'Khách YouTube',
      customerDiscordId: '987654321098765432',
      planType: 'ROTATING_FAMILY',
      totalMonths: 6,
      salePrice: 300_000,
    });
    expect(() => orderLinks.resolveOrderLink('CN_SPOTIFY_01', { expectedService: 'YOUTUBE' }))
      .toThrow(/không phải đơn YouTube/i);
  });

  test('creates one subscription from the confirmed Discord order and rejects a duplicate code', () => {
    const request = {
      body: {
        serviceType: 'spotify',
        renewalMode: 'auto_cycle',
        gmailEmail: '',
        gmailPassword: '',
        relatedOrderCode: 'cn_spotify_01',
        purchaseDate: '2020-01-01T00:00:00.000Z',
        totalDurationMonths: 1,
      },
    };
    const first = responseRecorder();
    createSubscriptionHandler(request, first);
    expect(first.statusCode).toBe(200);
    expect(first.payload.ok).toBe(true);

    const saved = db.prepare('SELECT * FROM subscription_accounts WHERE related_order_code = ?').get('CN_SPOTIFY_01');
    expect(saved).toMatchObject({
      service_type: 'spotify',
      gmail_email: 'encrypted-delivery-email',
      customer_id: '123456789012345678',
      customer_discord_name: 'discord.customer',
      purchase_date: '2026-08-01T00:10:00.000Z',
      total_duration_months: 3,
    });

    const duplicate = responseRecorder();
    createSubscriptionHandler(request, duplicate);
    expect(duplicate.statusCode).toBe(409);
    expect(duplicate.payload).toMatchObject({ ok: false, code: 'ORDER_ALREADY_LINKED' });
  });
});

function responseRecorder() {
  return {
    statusCode: 200,
    payload: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.payload = payload;
      return this;
    },
  };
}
