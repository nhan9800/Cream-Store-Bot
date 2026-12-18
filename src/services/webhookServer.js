import express from 'express';
import { STORE_TWO_GUILD_ID } from '../utils/locale.js';
import fs from 'node:fs';
import path from 'node:path';
import { registerDashboardRoutes, registerWebSocketUpgrade } from './dashboardMiniServer.js';
import { handlePayOSWebhook } from './paymentService.js';
import { handleBinancePayWebhook } from './binancePayService.js';
import { registerBotApiRoutes } from './botApiRoutes.js';
import { registerAuthRoutes } from './authApiRoutes.js';
import { registerAdminRoutes } from './adminApiRoutes.js';
import { registerOauthRoutes } from './oauthBackupRoutes.js';
import {
  securityHeaders,
  generalLimiter,
  webhookLimiter,
  trustedBotApiLimiter,
  isTrustedBotApiRequest,
} from './rateLimitMiddleware.js';
import { applyCors } from '../utils/cors.js';
import { temporarilyUnavailable } from '../utils/launcherResponse.js';
import { handleCardSwapCallback } from './cardSwapService.js';
import { config } from '../config.js';
import { db } from '../database/db.js';

let httpServer = null;
let appInstance = null;

const callbackErrorCodes = new Set(['SQLITE_BUSY', 'SQLITE_LOCKED', 'SQLITE_CONSTRAINT', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT']);

function logCallbackFailure(provider, error) {
  const code = error?.code ?? error?.cause?.code;
  const status = error?.status ?? error?.statusCode;
  console.error(`[${provider}] Lỗi xử lý callback thanh toán`, {
    code: callbackErrorCodes.has(code) ? code : undefined,
    status: Number.isInteger(status) && status >= 400 && status <= 599 ? status : undefined,
  });
}


function getBaseUrl() {
  return String(process.env.PUBLIC_BASE_URL ?? '').trim().replace(/\/$/, '');
}

function getWebhookPath() {
  return String(process.env.PAYOS_WEBHOOK_PATH ?? '/webhooks/payos').trim() || '/webhooks/payos';
}

function getReturnPath() {
  return String(process.env.PAYOS_RETURN_PATH ?? '/payments/payos/return').trim() || '/payments/payos/return';
}

function getCancelPath() {
  return String(process.env.PAYOS_CANCEL_PATH ?? '/payments/payos/cancel').trim() || '/payments/payos/cancel';
}

function renderPage(title, lines = []) {
  return `<!doctype html>
<html lang="vi">
<head>
  <meta charset="utf-8" />
  <title>${title}</title>
  <style>
    body{font-family:Arial,sans-serif;background:#0f172a;color:#e5e7eb;padding:24px}
    .card{background:#111827;border:1px solid #334155;border-radius:16px;padding:20px;max-width:720px}
    h1{margin:0 0 12px 0}
    p{opacity:.95}
  </style>
</head>
<body>
  <div class="card">
    <h1>${title}</h1>
    ${lines.map((line) => `<p>${line}</p>`).join('')}
  </div>
</body>
</html>`;
}

export function registerPaymentRoutes(app) {
  app.get('/health', (req, res) => {
    res.json({ ok: true, service: 'cenar-store-http-server' });
  });

  app.get(getReturnPath(), (req, res) => {
    const webUrl = process.env.WEBSITE_URL || 'https://cenarstore.xyz';
    const payosOrderCode = Number(req.query.orderCode);
    const order = Number.isSafeInteger(payosOrderCode)
      ? db.prepare('SELECT order_code FROM orders WHERE payos_order_code = ?').get(payosOrderCode)
      : null;
    if (order?.order_code) {
      return res.redirect(`${webUrl}/orders/${encodeURIComponent(order.order_code)}?payment=success`);
    }
    const topup = Number.isSafeInteger(payosOrderCode)
      ? db.prepare('SELECT topup_code FROM wallet_topup_orders WHERE payos_order_code = ?').get(payosOrderCode)
      : null;
    if (topup?.topup_code) {
      return res.redirect(`${webUrl}/account/wallet?payment=success&topup=${encodeURIComponent(topup.topup_code)}`);
    }
    const boost = Number.isSafeInteger(payosOrderCode)
      ? db.prepare('SELECT order_code FROM boost_server_orders WHERE payos_order_code = ?').get(payosOrderCode)
      : null;
    if (boost?.order_code) {
      return res.redirect(`${webUrl}/payment?status=success&type=boost&order=${encodeURIComponent(boost.order_code)}`);
    }
    return res.redirect(`${webUrl}/payment?status=success`);
  });

  app.get(getCancelPath(), (req, res) => {
    const webUrl = process.env.WEBSITE_URL || 'https://cenarstore.xyz';
    const payosOrderCode = Number(req.query.orderCode);
    const order = Number.isSafeInteger(payosOrderCode)
      ? db.prepare('SELECT order_code FROM orders WHERE payos_order_code = ?').get(payosOrderCode)
      : null;
    if (order?.order_code) {
      return res.redirect(`${webUrl}/orders/${encodeURIComponent(order.order_code)}?payment=cancel`);
    }
    const topup = Number.isSafeInteger(payosOrderCode)
      ? db.prepare('SELECT topup_code FROM wallet_topup_orders WHERE payos_order_code = ?').get(payosOrderCode)
      : null;
    if (topup?.topup_code) {
      return res.redirect(`${webUrl}/account/wallet?payment=cancel&topup=${encodeURIComponent(topup.topup_code)}`);
    }
    const boost = Number.isSafeInteger(payosOrderCode)
      ? db.prepare('SELECT order_code FROM boost_server_orders WHERE payos_order_code = ?').get(payosOrderCode)
      : null;
    if (boost?.order_code) {
      return res.redirect(`${webUrl}/payment?status=cancel&type=boost&order=${encodeURIComponent(boost.order_code)}`);
    }
    return res.redirect(`${webUrl}/payment?status=cancel`);
  });

  app.get(getWebhookPath(), (req, res) => {
    res.status(200).json({
      ok: true,
      message: 'PayOS webhook endpoint is alive. Use POST for webhook payloads.',
    });
  });

  const webhookPaths = process.env.GUILD_ID === STORE_TWO_GUILD_ID && getWebhookPath() === '/webhooks/payos-store2'
    ? [getWebhookPath(), '/webhooks/payos'] : getWebhookPath();
  app.post(webhookPaths, async (req, res) => {
    try {
      const result = await handlePayOSWebhook({
        client: req.app.locals.discordClient,
        body: req.body,
      });
      return res.status(result.status ?? 200).json(result.body ?? { ok: true });
    } catch (error) {
      logCallbackFailure('PAYOS', error);
      return res.status(500).json({
        error: 1,
        message: 'Webhook processing failed',
      });
    }
  });

  app.get('/api/public/cardswap/callback', async (req, res) => {
    if (!req.query?.request_id) {
      return res.status(200).send('CENAR_CARD_CALLBACK_READY');
    }
    try {
      await handleCardSwapCallback(req.query, req.app.locals.discordClient);
      return res.status(200).send('OK');
    } catch (e) {
      logCallbackFailure('CARDSWAP', e);
      return res.status(400).send('ERROR');
    }
  });

  app.get(config.binancePayWebhookPath, (req, res) => {
    res.status(200).json({ ok: true, message: 'Binance Pay webhook endpoint is alive. Use signed POST notifications.' });
  });

  app.post(config.binancePayWebhookPath, async (req, res) => {
    try {
      const result = await handleBinancePayWebhook({
        client: req.app.locals.discordClient,
        headers: req.headers,
        rawBody: req.rawBody,
        body: req.body,
      });
      return res.status(result.status ?? 200).json(result.body);
    } catch (error) {
      logCallbackFailure('BINANCE-PAY', error);
      return res.status(500).json({ returnCode: 'FAIL', returnMessage: 'Internal processing error' });
    }
  });

  app.get(config.binancePayReturnPath, (req, res) => {
    const webUrl = process.env.WEBSITE_URL || config.storeWebsiteUrl;
    return res.redirect(`${webUrl.replace(/\/$/, '')}/payment?provider=binance-pay&status=success`);
  });

  app.get(config.binancePayCancelPath, (req, res) => {
    const webUrl = process.env.WEBSITE_URL || config.storeWebsiteUrl;
    return res.redirect(`${webUrl.replace(/\/$/, '')}/payment?provider=binance-pay&status=cancel`);
  });
}


export async function startWebhookServer(client = null, { startupReadsOnly = false } = {}) {
  if (httpServer) {
    if (appInstance && client) appInstance.locals.discordClient = client;
    if (appInstance?.locals.startupReadsOnly && !startupReadsOnly) {
      registerWebSocketUpgrade(httpServer);
      appInstance.locals.startupReadsOnly = false;
    }
    return { app: appInstance, server: httpServer };
  }

  const app = express();
  appInstance = app;
  app.locals.discordClient = client;
  app.locals.startupReadsOnly = startupReadsOnly;

  // Fail closed before parsing callbacks. Eligible reads still go through all
  // usual API key, rate limit, ban, session and access-control checks below.
  if (startupReadsOnly) app.use((req, res, next) => {
    if (!app.locals.startupReadsOnly) return next();
    res.set('X-Cenar-Startup', 'storefront-reads');
    if (req.method === 'GET' && isTrustedBotApiRequest(req)) {
      if (req.path === '/api/bot/products') return next();
      const own = /^\/api\/bot\/auth\/user\/([A-Za-z0-9_-]{1,80})$/.exec(req.path);
      if (own && req.header('x-user-id') === own[1]) return next();
    }
    return temporarilyUnavailable(res);
  });

  // Global CORS Middleware (allowlist-based)
  app.use((req, res, next) => {
    if (applyCors(req, res)) return;
    next();
  });

  app.use(express.json({
    limit: '2mb',
    verify: (req, res, buffer) => {
      req.rawBody = buffer.toString('utf8');
    },
  }));
  app.use(express.urlencoded({ extended: true }));

  // Security headers (helmet-lite — no external dependency)
  app.use(securityHeaders);

  // Public callers stay on the strict limiter. The authenticated website backend
  // gets its own budget so a hosting reverse proxy cannot collapse all traffic
  // into one IP bucket and take the storefront catalog offline.
  app.use('/api/', (req, res, next) => {
    const limiter = isTrustedBotApiRequest(req) ? trustedBotApiLimiter : generalLimiter;
    limiter(req, res, next);
  });
  app.use('/webhooks/', webhookLimiter);
  
  // Backward compatibility for links generated by transcript v1. New archives
  // are never exposed as static files. Legacy HTML may be transparently served
  // from its gzip-compressed form after the startup migration.
  app.get('/transcripts/:filename', (req, res, next) => {
    const filename = String(req.params.filename || '').toLowerCase();
    if (!/^transcript_[a-z0-9_-]{3,160}\.html$/.test(filename)) return next();
    const directory = path.join(process.cwd(), 'data', 'transcripts');
    const plainPath = path.join(directory, filename);
    const gzipPath = `${plainPath}.gz`;
    let selected = null;
    let gzip = false;
    if (fs.existsSync(plainPath)) selected = plainPath;
    else if (fs.existsSync(gzipPath)) { selected = gzipPath; gzip = true; }
    if (!selected) return res.status(404).send('Transcript not found');
    res.set({
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'private, no-store, max-age=0',
      'X-Robots-Tag': 'noindex, nofollow, noarchive',
      'Referrer-Policy': 'no-referrer',
      ...(gzip ? { 'Content-Encoding': 'gzip' } : {}),
    });
    return fs.createReadStream(selected).on('error', next).pipe(res);
  });

  registerPaymentRoutes(app);
  registerDashboardRoutes(app);
  registerBotApiRoutes(app);
  registerAuthRoutes(app);
  registerOauthRoutes(app);
  registerAdminRoutes(app);

  const port = config.httpPort;

  httpServer = await new Promise((resolve, reject) => {
    const server = app.listen(port, '0.0.0.0', () => resolve(server));
    server.on('error', reject);
  });

  console.log(`[WEBHOOK] HTTP server listening on port ${port}`);
  console.log(`[WEBHOOK] PayOS path: ${getWebhookPath()}`);
  console.log(`[WEBHOOK] Binance Pay path: ${config.binancePayWebhookPath} (${config.binancePayEnabled ? 'enabled' : 'disabled'})`);

  // Register WebSocket upgrade handler
  if (!startupReadsOnly) registerWebSocketUpgrade(httpServer);

  const baseUrl = getBaseUrl();
  if (baseUrl) {
    console.log(`[WEBHOOK] Public PayOS URL: ${baseUrl}${getWebhookPath()}`);
    console.log(`[WEBHOOK] Return URL: ${baseUrl}${getReturnPath()}`);
    console.log(`[WEBHOOK] Cancel URL: ${baseUrl}${getCancelPath()}`);
    if (String(process.env.DASHBOARD_ENABLED ?? 'false').toLowerCase() === 'true') {
      console.log(`[WEBHOOK] Dashboard URL: ${baseUrl}/dashboard`);
    }
  }

  return { app, server: httpServer };
}

export async function stopWebhookServer() {
  if (!httpServer) return;
  await new Promise((resolve) => httpServer.close(() => resolve()));
  httpServer = null;
  appInstance = null;
}
