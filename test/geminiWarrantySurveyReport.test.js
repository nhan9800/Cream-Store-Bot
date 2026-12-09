import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { listGeminiWarrantySurvey } from '../src/services/geminiWarrantySurveyReport.js';
import { requiresSystemAdmin } from '../src/utils/adminPermissions.js';

const guild = '123456789012345678';
const otherGuild = '223456789012345678';
const owner = '333456789012345678';
const channel = '433456789012345678';
let db;

beforeEach(() => {
  db = new Database(':memory:');
  db.exec(`
    CREATE TABLE tickets (id INTEGER PRIMARY KEY, guild_id, channel_id, ticket_code, customer_id,
      status, ticket_type, related_order_code, created_at);
    CREATE TABLE orders (order_code, guild_id, customer_id, customer_name, product_name, payment_status, status);
    CREATE TABLE web_users (discord_id, display_name, discord_username);
    CREATE TABLE gemini_warranty_survey_responses (ticket_id, order_code, uses_antigravity, accepts_warranty, responded_at, resolution_choice);
  `);
});
afterEach(() => db.close());

function seed(id, { store = guild, product = 'Gemini Pro', status = 'WARRANTY_OPEN',
  ticketStatus = 'OPEN', payment = 'PAID', ticketType = 'WARRANTY' } = {}) {
  const order = `CN_${String(id).padStart(6, '0')}`;
  db.prepare('INSERT INTO tickets VALUES (?,?,?,?,?,?,?,?,?)')
    .run(id, store, channel, `TKT_${id}`, owner, ticketStatus, ticketType, order, '2026-12-04');
  db.prepare('INSERT INTO orders VALUES (?,?,?,?,?,?,?)').run(order, store, owner, 'Tên lưu trong đơn', product, payment, status);
  return order;
}

describe('Gemini survey dashboard', () => {
  it('keeps a false answer and closed ticket history while treating active unanswered tickets as pending', () => {
    const answered = seed(1, { status: 'REFUND_PENDING', ticketStatus: 'CLOSED' });
    const pending = seed(2);
    db.prepare('INSERT INTO gemini_warranty_survey_responses VALUES (?,?,?,?,?,?)').run(1, answered, 0, 1, 1700000000000, null);
    db.prepare('INSERT INTO web_users VALUES (?,?,?)').run(owner, 'Tên khách', 'discord_name');
    const list = listGeminiWarrantySurvey(db, guild);
    expect(list).toEqual([
      { ticketId: 1, customerId: owner, customerName: 'Tên khách', orderCode: answered, productName: 'Gemini Pro',
        ticketCode: 'TKT_1', ticketUrl: null, response: { usesAntigravity: false, acceptsWarranty: true, respondedAt: 1700000000000 } },
      { ticketId: 2, customerId: owner, customerName: 'Tên khách', orderCode: pending, productName: 'Gemini Pro',
        ticketCode: 'TKT_2', ticketUrl: `https://discord.com/channels/${guild}/${channel}`, response: null },
    ]);
  });

  it('excludes other shops, non-Gemini products, unpaid and inactive tickets without answers', () => {
    const other = seed(1, { store: otherGuild });
    seed(2, { product: 'YouTube' });
    seed(3, { payment: 'UNPAID' });
    seed(4, { ticketStatus: 'CLOSED' });
    seed(5, { ticketType: 'ORDER' });
    db.prepare('INSERT INTO gemini_warranty_survey_responses VALUES (?,?,?,?,?,?)').run(1, other, 1, 0, 1700000000000, 'refund');
    expect(listGeminiWarrantySurvey(db, guild)).toEqual([]);
    expect(listGeminiWarrantySurvey(db, otherGuild)).toMatchObject([{ response: { acceptsWarranty: false, resolutionChoice: 'refund' } }]);
    expect(requiresSystemAdmin('/api/bot/admin/gemini-warranty-survey')).toBe(true);
  });
});
