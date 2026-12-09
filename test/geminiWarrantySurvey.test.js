import fs from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => Object.assign(process.env, { ENV_FILE: '.env.gemini-survey-test',
  DATABASE_PATH: `./data/test-gemini-survey-${process.pid}.sqlite`, ENCRYPTION_KEY: 'gemini-survey-test-only' }));
import { db, initDatabase } from '../src/database/db.js';
import { handleGeminiWarrantySurvey } from '../src/events/geminiWarrantySurveyHandlers.js';
import { buildGeminiWarrantySurvey, buildGeminiWarrantySurveyModal } from '../src/utils/geminiWarrantySurveyView.js';

const guildId = 'test-store';
const channelId = 'test-warranty-ticket';
const customerId = 'test-buyer';
const botId = 'test-bot';
const orderCode = 'CN_123456';
const controlId = `gemini-warranty-survey:open:${orderCode}`;

function interaction(action, values = ['yes', 'no']) {
  return {
    customId: `gemini-warranty-survey:${action}:${orderCode}`, guildId, channelId,
    user: { id: customerId }, client: { user: { id: botId } },
    message: { author: { id: botId }, components: [{ components: [{ customId: controlId }] }] },
    isButton: () => action === 'open', isModalSubmit: () => action === 'submit',
    fields: { getStringSelectValues: name => [values[name === 'antigravity' ? 0 : 1]] },
    showModal: vi.fn(), reply: vi.fn(), update: vi.fn(), followUp: vi.fn(),
  };
}

beforeAll(() => {
  initDatabase();
  db.prepare(`INSERT INTO tickets (id, guild_id, channel_id, customer_id, opened_by_id, ticket_type, related_order_code)
    VALUES (1, ?, ?, ?, ?, 'WARRANTY', ?)`).run(guildId, channelId, customerId, customerId, orderCode);
  db.prepare(`INSERT INTO orders (order_code, guild_id, ticket_id, ticket_channel_id, customer_id, product_name,
    total_amount, amount_paid, payment_status, status, order_log_channel_id, created_by_id)
    VALUES (?, ?, 1, ?, ?, 'Gemini Pro 12 tháng', 250000, 250000, 'PAID', 'WARRANTY_OPEN', 'staff-log', 'staff')`)
    .run(orderCode, guildId, channelId, customerId);
});
beforeEach(() => {
  db.exec("DELETE FROM gemini_warranty_survey_responses; UPDATE tickets SET status='OPEN'; UPDATE orders SET status='WARRANTY_OPEN'");
});
afterAll(() => {
  db.close();
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(process.env.DATABASE_PATH + suffix, { force: true });
});

describe('Gemini warranty ticket survey', () => {
  it('serializes the exact tentative terms, two mandatory questions, and only the opted ticket mention', () => {
    const card = buildGeminiWarrantySurvey({ orderCode, customerId, ping: true });
    expect(card.allowedMentions).toMatchObject({ parse: [], roles: [], users: [customerId] });
    expect(JSON.stringify(card.components)).toContain('50% số tiền thực trả');
    const modal = buildGeminiWarrantySurveyModal(orderCode, {
      yes: { id: '1558200000000000001', name: 'yes' },
      warranty: '<:shopshield:1558200000000000002>',
      refund: '<:shoprefund:1558200000000000003>',
      tour: '<:shopreview:1558200000000000004>',
    }).toJSON();
    expect(modal.components).toHaveLength(2);
    expect(modal.components.map(label => label.component.options.map(o => o.label)))
      .toEqual([['Có', 'Không'], ['Tiếp tục dùng và nhận đề xuất bảo hành', 'Xem đề xuất hoàn tiền', 'Nhờ shop kiểm tra trước']]);
    expect(modal.components[1].component.options.map(o => o.emoji.id))
      .toEqual(['1558200000000000002', '1558200000000000003', '1558200000000000004']);
    expect(modal.components.every(label => label.component.required)).toBe(true);
  });

  it('opens for the right customer and preserves the first response without changing orders or pinging again', async () => {
    const orderBefore = db.prepare('SELECT * FROM orders WHERE order_code=?').get(orderCode);
    const open = interaction('open');
    await handleGeminiWarrantySurvey(open);
    expect(open.showModal).toHaveBeenCalledOnce();
    const first = interaction('submit');
    await handleGeminiWarrantySurvey(first);
    await handleGeminiWarrantySurvey(interaction('submit', ['no', 'yes']));
    expect(db.prepare('SELECT uses_antigravity, accepts_warranty FROM gemini_warranty_survey_responses').all())
      .toEqual([{ uses_antigravity: 1, accepts_warranty: 0 }]);
    expect(first.update.mock.calls[0][0].allowedMentions).toMatchObject({ users: [], parse: [], roles: [] });
    expect(JSON.stringify(first.update.mock.calls[0][0].components)).toContain('Từ chối');
    expect(db.prepare('SELECT * FROM orders WHERE order_code=?').get(orderCode)).toEqual(orderBefore);
  });

  it('rejects a different customer, a different channel, copied controls, and a case that left warranty', async () => {
    const outsider = { ...interaction('open'), user: { id: 'staff-or-another-buyer' } };
    const moved = { ...interaction('submit'), channelId: 'another-ticket' };
    const copied = { ...interaction('submit'), message: { author: { id: customerId } } };
    for (const attempt of [outsider, moved, copied]) {
      await handleGeminiWarrantySurvey(attempt);
      expect(attempt.reply).toHaveBeenCalledOnce();
      expect(attempt.showModal).not.toHaveBeenCalled();
    }
    const closed = interaction('submit');
    db.prepare("UPDATE orders SET status='REFUND_PENDING' WHERE order_code=?").run(orderCode);
    await handleGeminiWarrantySurvey(closed);
    expect(closed.reply).toHaveBeenCalledOnce();
    expect(db.prepare('SELECT * FROM gemini_warranty_survey_responses').all()).toEqual([]);
  });

  it.each(['warranty', 'refund', 'review'])('records the exact new option %s once', async choice => {
    const answer = { ...interaction('submit', ['yes', choice]),
      customId: `gemini-warranty-survey:respond:${orderCode}` };
    answer.message.components[0].components[0].customId = `gemini-warranty-survey:choose:${orderCode}`;
    const unpaidAttempt = { ...answer, message: interaction('submit').message };
    await handleGeminiWarrantySurvey(unpaidAttempt);
    expect(answer.update).not.toHaveBeenCalled();
    await handleGeminiWarrantySurvey(answer);
    await handleGeminiWarrantySurvey({ ...answer, fields: { getStringSelectValues: () => ['review'] } });
    expect(db.prepare('SELECT resolution_choice, accepts_warranty FROM gemini_warranty_survey_responses').all())
      .toEqual([{ resolution_choice: choice, accepts_warranty: +(choice === 'warranty') }]);
  });
});
