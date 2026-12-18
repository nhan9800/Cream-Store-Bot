import { describe, it, expect, vi, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import { ChannelType, PermissionsBitField } from 'discord.js';
import { createSupplierMonitor, supplierRiskSummary } from '../src/services/supplierAutobuyAlertService.js';
import { STORE_ONE_GUILD_ID as store } from '../src/utils/locale.js';

vi.mock('../src/database/db.js', () => ({ db: {}, nowIso: () => new Date().toISOString() }));
vi.mock('../src/utils/emojiHelper.js', () => ({ createEmojiResolver: () => () => '' }));
vi.mock('../src/utils/uniqueCustomEmoji.js', () => ({ withUniqueCustomEmoji: p => p }));
const opened = [];
afterEach(() => { for (const db of opened.splice(0)) db.close(); });
function setup() {
  const db = new Database(':memory:'); opened.push(db);
  db.exec(`CREATE TABLE orders(order_code TEXT,guild_id TEXT,customer_id TEXT,paid_at TEXT,fulfillment_mode TEXT,payment_status TEXT,status TEXT);
    CREATE TABLE supplier_autobuy_intents(order_code TEXT,guild_id TEXT,customer_id TEXT,status TEXT,provider TEXT);
    CREATE TABLE system_settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT);
    INSERT INTO orders VALUES ('CN_123456','${store}','hidden','2026-12-14T00:00:00.000Z','SUPPLIER','PAID','PROCESSING');
    INSERT INTO supplier_autobuy_intents VALUES ('CN_123456','${store}','hidden','WAITING_SUPPLIER_FUNDS','dopermind');`);
  const guild = { id: store, roles: { cache: new Map() } };
  const client = { user: { id: 'bot' }, guilds: { cache: new Map([[store, guild]]) } };
  const message = { id: '1', author: client.user, edit: vi.fn() };
  const channel = { id: 'ch', guildId: store, type: ChannelType.GuildText, permissionsFor: () => new PermissionsBitField(['Administrator']),
    permissionOverwrites: { cache: new Map([[store, { id: store, deny: new PermissionsBitField(['ViewChannel']), allow: new PermissionsBitField() }]]) },
    send: vi.fn(async () => message), messages: { fetch: vi.fn(async () => message) } };
  let now = Date.parse('2026-12-14T00:14:59Z');
  const options = { db, settings: () => ({}), resolve: async () => channel, warn: vi.fn(), now: () => now, health: () => ({ enabled: true, pricingStatus: 'READY' }) };
  return { db, client, channel, message, advance: () => { now += 1000; }, options, monitor: createSupplierMonitor(options) };
}
describe('AutoBuy private operations digest', () => {
  it('alerts once at 15 minutes, survives restart and updates the same card on resolution', async () => {
    const t = setup(); await t.monitor.inspect(t.client);
    expect(t.channel.send).not.toHaveBeenCalled();
    t.advance(); await t.monitor.inspect(t.client);
    expect(t.monitor.getHealth().overdue).toBe(1);
    const card = JSON.stringify(t.channel.send.mock.calls);
    expect(card).toContain('CN_123456'); expect(card).not.toMatch(/hidden|@everyone/);
    const again = createSupplierMonitor(t.options);
    await again.inspect(t.client);
    expect(t.channel.send).toHaveBeenCalledOnce();
    expect(t.message.edit).not.toHaveBeenCalled();
    t.db.exec("UPDATE orders SET status='COMPLETED'");
    await again.inspect(t.client);
    expect(t.message.edit).toHaveBeenCalledOnce();
    expect(again.getHealth().overdue).toBe(0);
  });
  it('does not send to a public or unrelated-role channel', async () => {
    const t = setup(); t.advance();
    const cache = t.channel.permissionOverwrites.cache;
    cache.set('visitor', { id: 'visitor', allow: new PermissionsBitField(['ViewChannel']) });
    await t.monitor.inspect(t.client);
    cache.clear(); await createSupplierMonitor(t.options).inspect(t.client);
    expect(t.channel.send).not.toHaveBeenCalled();
    expect(t.monitor.getHealth().status).toBe('NO_PRIVATE_ADMIN_CHANNEL');
  });
  it('never retries an ambiguous send across restarts, including pricing warnings', async () => {
    const t = setup(); t.options.health = () => ({ enabled: true, pricingStatus: 'NO_OFFERS' });
    t.channel.send.mockRejectedValue(new Error('timeout'));
    await createSupplierMonitor(t.options).inspect(t.client);
    const restart = createSupplierMonitor(t.options); await restart.inspect(t.client);
    expect(restart.getHealth()).toMatchObject({ status: 'CHECK_PREVIOUS_SEND', pricingWarnings: 2 });
    expect(t.channel.send).toHaveBeenCalledOnce();
  });
});

it('summarizes reviewed availability, changed costs and margin risk without leaking cost details', () => {
  const input = { outOfStockCount: 2, changedCostCount: 3, rawCost: 987654, blockedReasons: { NO_PROFITABLE_PRICE: 4 } };
  expect(supplierRiskSummary({ ...input, status: 'UNAVAILABLE' })).toBe('');
  const text = supplierRiskSummary({ ...input, status: 'READY' });
  expect(text).toMatch(/2 gói hết hàng.*3 gói đổi giá.*4 gói bị chặn/);
  expect(text).not.toContain('987654');
});
