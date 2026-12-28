import { expect, it, vi } from 'vitest';
import { GEMINI_PRO_ANTIGRAVITY_KEYS, GEMINI_PAUSE_NOTICE } from '../src/config/geminiProAntigravity202611.js';
import { SPOTIFY_PRODUCTS } from '../src/config/spotifyIndividual.js';
import { PRICE_BOARD_VERSION } from '../src/services/autoSetupPriceBoardService.js';
import { registerDashboardRoutes } from '../src/services/dashboardMiniServer.js';

const { all } = vi.hoisted(() => ({ all: vi.fn() }));
vi.mock('../src/database/db.js', () => ({ db: { prepare: () => ({ all }) } }));
vi.mock('../src/config.js', () => ({ config: { pausedCatalogServices: ['spotify'] } }));

it('GET /api/public/products hides paused Spotify and marks Gemini without repricing other plans', () => {
  const regular = { id: 3, product_key: 'netflix', name: 'Netflix', service_type: 'netflix', price: 90000, is_active: 1 };
  all.mockReturnValue([
    { id: 1, product_key: SPOTIFY_PRODUCTS[0].product_key, name: 'Spotify', service_type: 'spotify', price: 350000, is_active: 1 },
    { id: 2, product_key: GEMINI_PRO_ANTIGRAVITY_KEYS[0], name: 'Gemini Pro', service_type: 'AI', price: 150000, original_price: 180000, is_active: 1 },
    { ...regular },
  ]);
  const app = { get: vi.fn(), post: vi.fn(), use: vi.fn() };
  registerDashboardRoutes(app);
  const [, handler] = app.get.mock.calls.find(([path]) => path === '/api/public/products');
  const res = { set: vi.fn(), json: vi.fn() };
  handler({}, res);

  expect(res.set).toHaveBeenCalledWith('X-Cenar-Catalog-Version', PRICE_BOARD_VERSION);
  expect(res.json).toHaveBeenCalledWith({
    ok: true, catalogVersion: PRICE_BOARD_VERSION,
    data: [
      expect.objectContaining({ id: 2, price: 0, original_price: 0, sale_paused: true, is_active: 0, description: GEMINI_PAUSE_NOTICE }),
      regular,
    ],
  });
});
