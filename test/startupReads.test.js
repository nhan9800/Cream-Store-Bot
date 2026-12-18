import { afterEach, expect, it, vi } from 'vitest';
import { startWebhookServer, stopWebhookServer } from '../src/services/webhookServer.js';

const { callback, upgrade } = vi.hoisted(() => ({ callback: vi.fn(), upgrade: vi.fn() }));
vi.mock('../src/services/paymentService.js', () => ({ handlePayOSWebhook: callback }));
vi.mock('../src/services/binancePayService.js', () => ({ handleBinancePayWebhook: callback }));
vi.mock('../src/services/cardSwapService.js', () => ({ handleCardSwapCallback: callback }));
vi.mock('../src/services/dashboardMiniServer.js', () => ({ registerDashboardRoutes() {}, registerWebSocketUpgrade: upgrade }));
vi.mock('../src/services/adminApiRoutes.js', () => ({ registerAdminRoutes() {} }));
vi.mock('../src/services/oauthBackupRoutes.js', () => ({ registerOauthRoutes() {} }));
vi.mock('../src/services/authApiRoutes.js', () => ({
  registerAuthRoutes(app) {
    app.get('/api/bot/auth/user/:id', (req, res) => res.status(req.params.id === 'banned' ? 403 : 200).end());
  },
}));
vi.mock('../src/services/botApiRoutes.js', () => ({
  registerBotApiRoutes(app) {
    app.get('/api/bot/products', (req, res) => res.json([]));
    app.get('/api/health', (req, res) => res.json({ ready: Boolean(req.app.locals.discordClient) }));
  },
}));
vi.mock('../src/config.js', () => ({ config: {
  httpPort: 0, binancePayWebhookPath: '/webhooks/binance',
  binancePayReturnPath: '/binance/return', binancePayCancelPath: '/binance/cancel',
} }));
vi.mock('../src/database/db.js', () => ({ db: {} }));

afterEach(async () => {
  await stopWebhookServer();
  vi.unstubAllEnvs();
});

it('only allows trusted catalog and own-session reads while Discord connects on the same listener', async () => {
  vi.stubEnv('BOT_API_KEY', 'fixture');
  const { server } = await startWebhookServer(null, { startupReadsOnly: true });
  const base = 'http://127.0.0.1:' + server.address().port;
  const headers = { 'x-bot-api-key': 'fixture', 'x-user-id': 'abc-123' };
  const get = (path, options = {}) => fetch(base + path, { headers, ...options });
  expect((await get('/api/bot/products')).status).toBe(200);
  expect((await get('/api/bot/auth/user/abc-123')).status).toBe(200);
  expect((await get('/api/bot/auth/user/banned', { headers: { ...headers, 'x-user-id': 'banned' } })).status).toBe(403);
  for (const [path, options] of [
    ['/api/health'], ['/api/bot/ready'], ['/api/bot/products', { headers: {} }],
    ['/api/bot/auth/user/someone-else'], ['/api/bot/auth/user/abc-123/reset'],
    ['/api/bot/products', { method: 'POST' }], ['/api/public/cardswap/callback'],
    ['/webhooks/payos', { method: 'POST', body: '{', headers: { 'content-type': 'application/json' } }],
  ]) {
    const response = await get(path, options);
    expect(response.status).toBe(503);
    expect(response.headers.get('retry-after')).toBe('5');
    expect(response.headers.get('x-cenar-startup')).toBe('storefront-reads');
  }
  expect(callback).not.toHaveBeenCalled();
  expect(upgrade).not.toHaveBeenCalled();
  const client = {};
  expect((await startWebhookServer(client)).server).toBe(server);
  await startWebhookServer(client);
  expect(upgrade).toHaveBeenCalledOnce();
  const ready = await get('/api/health');
  expect(ready.headers.has('x-cenar-startup')).toBe(false);
  expect(await ready.json()).toEqual({ ready: true });
});
