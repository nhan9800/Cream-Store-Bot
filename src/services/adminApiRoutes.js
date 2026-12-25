import { followUpView, saveFollowUp } from './followUp.js';
import { readFunnel } from './webFunnel.js';
import { readDailyCenter } from './dailyOperations.js';
import { connectBookingOperations, recentBookingOperations } from './bookingOperations.js';
import { readStoreHealth, readProbeSummary } from './operationsSnapshot.js';
import { getAdminPriceIssues, getPendingBoards, rescanPrices, withPriceLock } from './priceSync.js';
import { confirmRetail, previewRetail, retailHistory, retailOwner } from './retailSync.js';
import { supplierAlerts } from './supplierAutobuyCatalogService.js';
import { isSpotifyIndividual } from '../config/spotifyIndividual.js';
import { db } from '../database/db.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { requiresSystemAdmin } from '../utils/adminPermissions.js';
import {
  sanitizeString, sanitizePositiveInt, sanitizePagination,
  isValidRole, isValidOrderStatus, isValidServiceType,
  errorResponse, successResponse, validateRequired,
} from '../utils/inputValidator.js';
import { setBlacklistStatus } from './blacklistService.js';
import { addWalletBalance, getWalletBalance } from './walletService.js';
import { createCoupon, listCoupons, deactivateCoupon } from './couponService.js';
import * as subService from './subscriptionService.js';
import { getAiKnowledge, updateAiKnowledge } from './aiKnowledgeService.js';
import { normalizeStatus, transitionOrderStatus } from './orderStateMachine.js';
import { getOrderByCode, OrderPaymentError, restoreCancelledPayOSOrder } from './orderService.js';
import { getOrderProgress, updateOrderProgress, OrderProgressError } from './orderProgressService.js';
import { hydrateOrderDiscordCustomer, OrderLinkError, resolveOrderLink } from './orderLinkService.js';
import { encrypt, decrypt } from '../utils/crypto.js';
import { sendCompletedFlow, updateOrderLogMessage, refreshCompletedTicketMessage, inspectOrderPresentation } from './notificationService.js';
import { getLatestTicketTranscriptMetadata } from './transcriptService.js';
import { archiveTicketConversation } from './ticketClosureService.js';
import { recordStaffLog } from './staffLogService.js';
import { syncPublishedFeedbackMessage, syncOrderFeedbackMessages, inspectOrderFeedbackMessages } from './feedbackService.js';
import { listAdminOrders, listAdminTickets } from './adminHistory.js';
import { config } from '../config.js';
import { createEmojiResolver } from '../utils/emojiHelper.js';
import { getAccountSecurity, getWebStaffMfaError, revokeAccountSessions, isWebAccountBanned, rejectBannedWebAccount } from './accountSecurityService.js';
import {
  createSpotifyFamily,
  createSpotifyFamilyMember,
  deleteSpotifyFamily,
  deleteSpotifyFamilyMember,
  getSpotifyFamily,
  getSpotifyFamilyStats,
  listSpotifyFamilies,
  markSpotifyFamilyRenewed,
  snoozeSpotifyFamilyReminder,
  updateSpotifyFamily,
  updateSpotifyFamilyMember,
} from './spotifyFamilyService.js';
import {
  createYoutubeMembership,
  createYoutubeSource,
  deleteYoutubeMembership,
  deleteYoutubeSource,
  getYoutubeMembership,
  getYoutubeRenewalHistory,
  getYoutubeRenewalStats,
  getYoutubeSource,
  listYoutubeMemberships,
  listYoutubeSources,
  markYoutubeCyclePaid,
  snoozeYoutubeReminder,
  updateYoutubeMembership,
  updateYoutubeSource,
} from './youtubeRenewalService.js';
import {
  controlMusic,
  getMusicState,
  listMusicVoiceChannels,
  playYoutube,
  updateMusicSettings,
} from './musicPlayerService.js';
import {
  getQuestRequest,
  getQuestStats,
  listQuestPlans,
  listQuestRequests,
  updateQuestProgress,
  updateQuestRequestStatus,
} from './questService.js';
import {
  completeYoutubeWarrantyClaim,
  getYoutubeWarrantyClaim,
  getYoutubeWarrantyClaimStats,
  listYoutubeWarrantyClaims,
  resendYoutubeWarrantyClaim,
  syncYoutubeWarrantyClaims,
} from './youtubeWarrantyClaimService.js';
import {
  getActiveRefund, getDailyNetRevenue, getRefundHistory, getRefundSummary, getRevenueSummary, listRefunds,
  REFUND_REASONS, MAX_REFUND_FEE_PERCENT, RefundLedgerError,
} from './refundLedgerService.js';
import { registerCtvAdminRoutes } from './ctvRoutes.js';
import { listOpenRefundCases, pendingRefundReview } from './refundCaseService.js';
import { getRefundCase } from './geminiRefundService.js';
import { buildRefundPayoutData } from './refundPresentation.js';
import { listGeminiWarrantySurvey } from './geminiWarrantySurveyReport.js';

function catalogKey(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 120);
}

class AdminWalletError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// Checkout and Discord share this wallet. The historical WEB/user-id wallet
// stays separate for review; changing a Discord link must never migrate money.
function getAdminWalletIdentity(userId) {
  const user = db.prepare('SELECT id, discord_id FROM web_users WHERE id = ?').get(userId);
  if (!user) throw new AdminWalletError(404, 'Không tìm thấy người dùng.');
  const discordId = String(user.discord_id || '').trim();
  return {
    userId: user.id,
    guildId: String(config.guildId || '').trim(),
    customerId: /^\d{15,22}$/.test(discordId) && config.guildId ? discordId : null,
  };
}

export function registerAdminRoutes(app) {
  connectBookingOperations(db, config.guildId);
  function safeEqual(a, b) {
    const bufA = Buffer.from(String(a ?? ''), 'utf8');
    const bufB = Buffer.from(String(b ?? ''), 'utf8');
    if (bufA.length !== bufB.length) return false;
    return crypto.timingSafeEqual(bufA, bufB);
  }

  function requireAdminRole(req, res, next) {
    const expectedKey = process.env.BOT_API_KEY?.trim();
    if (!expectedKey) return res.status(503).json({ ok: false, error: 'BOT_API_KEY chưa cấu hình' });

    const providedKey = (req.header('x-bot-api-key') || req.header('X-Bot-Api-Key') || '').trim();
    if (!safeEqual(providedKey, expectedKey)) return res.status(401).json({ ok: false, error: 'Unauthorized key' });

    // Cần header x-user-id từ nextjs backend gửi xuống — phải là user thật trong web_users
    const userId = req.header('x-user-id');
    if (!userId) return res.status(401).json({ ok: false, error: 'Thiếu x-user-id' });

    const user = db.prepare('SELECT id, email, display_name, role FROM web_users WHERE id = ?').get(userId);

    if (!user || (user.role !== 'admin' && user.role !== 'staff')) {
      return res.status(403).json({ ok: false, error: 'Forbidden. Cần quyền Admin hoặc Staff.' });
    }
    if (isWebAccountBanned(user.id)) return rejectBannedWebAccount(res);

    const security = getAccountSecurity(user.id);
    const sessionVersion = req.header('x-session-version') ?? '0';
    if (String(security.session_version) !== String(sessionVersion)) {
      return errorResponse(res, 401, 'Phiên đăng nhập đã bị thu hồi.');
    }
    const mfaError = getWebStaffMfaError(user.id, req.header('x-admin-step-up'));
    if (mfaError) {
      const { status, ...body } = mfaError;
      return res.status(status).json({ ok: false, ...body });
    }

    if (requiresSystemAdmin(req.route?.path) && user.role !== 'admin') {
      return res.status(403).json({ ok: false, error: 'Chỉ Admin mới có quyền quản lý cấu hình và dữ liệu hệ thống.' });
    }

    req.adminRole = user.role; // 'admin' or 'staff'
    req.user = {
      id: user.id,
      email: user.email,
      name: user.display_name,
      role: user.role,
    };
    next();
  }

  app.get('/api/bot/admin/follow-up', requireAdminRole, (req,res) => {
    res.set('Cache-Control','private, no-store');
    try {
      return res.json({ok:true,data:followUpView(db,config.guildId,req.user)});
    } catch {
      return errorResponse(res,500,'Chưa đọc được danh sách cần xử lý.');
    }
  });
  app.put('/api/bot/admin/follow-up', requireAdminRole, (req,res) => {
    res.set('Cache-Control','private, no-store');
    try {
      const result=saveFollowUp(db,config.guildId,req.user,req.body);
      if (result.error) return errorResponse(res,result.status,result.error);
      return res.json({ok:true,data:result});
    } catch {
      return errorResponse(res,500,'Chưa lưu được phân công. Tải lại để kiểm tra.');
    }
  });

  app.get('/api/bot/admin/gemini-warranty-survey', requireAdminRole, (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    try {
      const rows = listGeminiWarrantySurvey(db, config.guildId, req.app.locals.discordClient);
      return res.json({ ok: true, data: rows });
    } catch (error) {
      console.error('[ADMIN] Gemini warranty survey report', error.name);
      return errorResponse(res, 500, 'Không thể tải phản hồi khảo sát Gemini.');
    }
  });

  // ==== YOUTUBE WARRANTY INBOX ====
  app.get('/api/bot/admin/youtube-warranties', requireAdminRole, (req, res) => {
    try {
      const guildId = config.guildId || 'WEB';
      const claims = listYoutubeWarrantyClaims(guildId, {
        status: req.query.status || 'ALL',
        search: req.query.search || '',
        limit: req.query.limit || 250,
      });
      return res.json({
        ok: true,
        data: { claims, stats: getYoutubeWarrantyClaimStats(guildId) },
      });
    } catch (error) {
      console.error('[ADMIN-YOUTUBE-WARRANTY] List failed:', error);
      return res.status(500).json({ ok: false, error: 'Không thể tải danh sách bảo hành YouTube.' });
    }
  });

  app.post('/api/bot/admin/youtube-warranties/sync', requireAdminRole, async (req, res) => {
    try {
      const result = await syncYoutubeWarrantyClaims(req.app.locals.discordClient, { guildId: config.guildId });
      return res.json({ ok: true, data: result, message: `Đã quét ${result.scanned} hồ sơ YouTube.` });
    } catch (error) {
      console.error('[ADMIN-YOUTUBE-WARRANTY] Sync failed:', error);
      return res.status(500).json({ ok: false, error: 'Không thể đồng bộ ticket bảo hành YouTube.' });
    }
  });

  app.post('/api/bot/admin/youtube-warranties/:id/resend', requireAdminRole, async (req, res) => {
    try {
      const claim = getYoutubeWarrantyClaim(req.params.id, { includeEmail: true });
      if (!claim || claim.guildId !== config.guildId) {
        return res.status(404).json({ ok: false, error: 'Không tìm thấy hồ sơ bảo hành.' });
      }
      const result = await resendYoutubeWarrantyClaim(req.app.locals.discordClient, claim.id);
      return res.json({ ok: true, data: result.claim, message: 'Đã nhắc khách hàng trong ticket.' });
    } catch (error) {
      const status = error?.code === 'NOT_FOUND' ? 404 : 400;
      return res.status(status).json({ ok: false, error: error?.message || 'Không thể gửi lại thông báo.' });
    }
  });

  app.post('/api/bot/admin/youtube-warranties/:id/complete', requireAdminRole, async (req, res) => {
    try {
      const claim = getYoutubeWarrantyClaim(req.params.id, { includeEmail: true });
      if (!claim || claim.guildId !== config.guildId) {
        return res.status(404).json({ ok: false, error: 'Không tìm thấy hồ sơ bảo hành.' });
      }
      const actorId = req.header('x-discord-id') || req.header('x-user-id') || 'WEB_ADMIN';
      const result = await completeYoutubeWarrantyClaim(req.app.locals.discordClient, claim.id, {
        actorId,
        note: req.body?.note || '',
      });
      return res.json({
        ok: true,
        data: result.claim,
        message: result.alreadyCompleted ? 'Hồ sơ đã được hoàn tất trước đó.' : 'Đã bảo hành và thông báo cho khách hàng.',
      });
    } catch (error) {
      const status = error?.code === 'NOT_FOUND' ? 404 : error?.code === 'GMAIL_REQUIRED' ? 409 : 400;
      return res.status(status).json({ ok: false, error: error?.message || 'Không thể hoàn tất bảo hành.' });
    }
  });

  function spotifyFamilyBelongsToStore(family) {
    return family && [String(config.guildId || ''), 'WEB'].includes(String(family.guildId));
  }

  function sendSpotifyFamilyError(res, error) {
    console.error('[ADMIN-SPOTIFY-FAMILY]', error);
    const message = String(error?.message || 'Không thể xử lý Spotify Family.');
    const isValidation = /thiếu|không hợp lệ|phải sau|đủ slot|không tìm thấy|không phải|không thuộc|mã đơn/i.test(message);
    return res.status(isValidation ? 400 : 500).json({ ok: false, error: message });
  }

  function youtubeRecordBelongsToStore(record) {
    return record && [String(config.guildId || ''), 'WEB'].includes(String(record.guildId));
  }

  function sendYoutubeRenewalError(res, error) {
    console.error('[ADMIN-YOUTUBE-RENEWAL]', error);
    const message = String(error?.message || 'Không thể xử lý hồ sơ gia hạn YouTube.');
    const isValidation = /thiếu|không hợp lệ|không tìm thấy|không thuộc|không phải|mã đơn|đã thanh toán đủ|đã kết thúc|đang có hồ sơ|phải sau/i.test(message);
    return res.status(isValidation ? 400 : 500).json({ ok: false, error: message });
  }

  function sendOrderLinkError(res, error) {
    console.error('[ADMIN-ORDER-LINK]', error);
    if (!(error instanceof OrderLinkError)) {
      return res.status(500).json({ ok: false, error: 'Không thể tra cứu mã đơn lúc này.' });
    }
    const status = error.code === 'ORDER_NOT_FOUND'
      ? 404
      : [
          'ORDER_SERVICE_MISMATCH',
          'ORDER_WRONG_STORE',
          'ORDER_CANCELLED',
          'ORDER_NOT_PAID',
          'ORDER_ALREADY_LINKED',
        ].includes(error.code)
        ? 409
        : 400;
    return res.status(status).json({ ok: false, error: error.message, code: error.code });
  }

  function linkedServiceForSubscription(serviceType) {
    const normalized = String(serviceType || '').trim().toLowerCase();
    if (normalized === 'nitro') return 'NITRO';
    if (normalized === 'spotify') return 'SPOTIFY';
    if (normalized === 'youtube') return 'YOUTUBE';
    if (normalized === 'netflix') return 'NETFLIX';
    return 'OTHER';
  }

  function subscriptionServiceFromOrder(order) {
    return {
      NITRO: 'nitro',
      SPOTIFY: 'spotify',
      YOUTUBE: 'youtube',
      NETFLIX: 'netflix',
      OTHER: 'other',
    }[order.serviceFamily] || 'other';
  }

  function validateSubscriptionOrderState(order) {
    const paymentStatus = String(order.paymentStatus || '').toUpperCase();
    const orderStatus = String(order.orderStatus || '').toUpperCase();
    if (orderStatus === 'CANCELLED') {
      throw new OrderLinkError('Đơn Discord này đã bị hủy.', 'ORDER_CANCELLED');
    }
    if (!['PAID', 'FREE'].includes(paymentStatus)) {
      throw new OrderLinkError('Đơn Discord này chưa được xác nhận thanh toán.', 'ORDER_NOT_PAID');
    }
  }

  function resolveSubscriptionOrder(body, { existingId = null, required = false } = {}) {
    const relatedOrderCode = String(body.relatedOrderCode || '').trim();
    if (!relatedOrderCode) {
      if (required) {
        throw new OrderLinkError(
          'Hãy nhập và xác nhận mã đơn Discord trước khi tạo hồ sơ.',
          'ORDER_CODE_REQUIRED',
        );
      }
      return null;
    }

    const order = resolveOrderLink(relatedOrderCode, {
      expectedService: linkedServiceForSubscription(body.serviceType),
      guildId: config.guildId || null,
      includeCredentials: true,
    });
    validateSubscriptionOrderState(order);

    const duplicate = db.prepare(`
      SELECT id FROM subscription_accounts
      WHERE UPPER(TRIM(related_order_code)) = ?
      ORDER BY id DESC
      LIMIT 1
    `).get(order.orderCode);
    if (duplicate && Number(duplicate.id) !== Number(existingId)) {
      throw new OrderLinkError(
        `Mã đơn ${order.orderCode} đã được gắn với hồ sơ gia hạn #${duplicate.id}.`,
        'ORDER_ALREADY_LINKED',
      );
    }

    const duration = order.durationMonths > 0
      ? order.durationMonths
      : Math.max(1, Number(body.totalDurationMonths || 1));
    const individual = isSpotifyIndividual(order.productName);
    return {
      ...body,
      serviceType: subscriptionServiceFromOrder(order),
      relatedOrderCode: order.orderCode,
      gmailEmail: order.credentialEmail || body.gmailEmail,
      gmailPassword: order.credentialPassword || body.gmailPassword,
      customerId: order.discordId || order.customerId || body.customerId || null,
      customerDiscordName: order.customerName || body.customerDiscordName || null,
      purchaseDate: order.startedAt || body.purchaseDate,
      totalDurationMonths: duration,
      spotifySlotsUsed: individual ? 0 : body.spotifySlotsUsed,
      spotifyFamilyName: individual ? null : order.serviceFamily === 'SPOTIFY'
        ? (order.credentialProfile || body.spotifyFamilyName || null)
        : (body.spotifyFamilyName || null),
    };
  }

  // ==== 1. DASHBOARD STATS ====
  app.get('/api/bot/admin/stats', requireAdminRole, (req, res) => {
    try {
      const totalOrdersRow = db.prepare('SELECT COUNT(*) as total FROM orders').get();
      const revenueSummary = getRevenueSummary(db);
      const usersRow = db.prepare('SELECT COUNT(*) as total FROM web_users').get();
      
      const botStatus = {
        online: true,
        ping: req.app.locals.discordClient?.ws?.ping || 0,
        uptime: process.uptime()
      };

      res.json({
        ok: true,
        data: {
          totalOrders: totalOrdersRow.total,
          revenue: revenueSummary.net,
          grossRevenue: revenueSummary.gross,
          refundedTotal: revenueSummary.refunded,
          refundCount: revenueSummary.refundCount,
          retainedFromRefunds: revenueSummary.retainedFromRefunds,
          totalUsers: usersRow.total,
          botStatus
        }
      });
    } catch (e) {
      console.error('[ADMIN]', e); res.status(500).json({ ok: false, error: 'Lỗi máy chủ nội bộ.' });
    }
  });

  // ==== 1.1 REVENUE CHART ====
  app.get('/api/bot/admin/funnel', requireAdminRole, (req, res) => {
    const days = Number(req.query.days ?? 30);
    if (!Number.isSafeInteger(days) || days < 1 || days > 90) return errorResponse(res, 400, 'Khoảng ngày không hợp lệ.');
    try {
      res.set('Cache-Control', 'private, no-store');
      return res.json({ ok: true, data: readFunnel(db, days) });
    } catch (error) {
      console.error('[WEB-FUNNEL] Không đọc được số liệu:', error.message);
      return errorResponse(res, 500, 'Không đọc được số liệu phễu.');
    }
  });

  app.get('/api/bot/admin/revenue-chart', requireAdminRole, (req, res) => {
    try {
      // Net per day: received on that day's orders minus refunds paid out that day.
      const daily = getDailyNetRevenue(db, { days: 30 });

      const todayHourly = db.prepare(`
        SELECT strftime('%H', created_at) AS hour, COALESCE(SUM(amount_paid), 0) AS total
        FROM orders
        WHERE payment_status = 'PAID'
          AND status != 'CANCELLED'
          AND date(created_at) = date('now')
        GROUP BY strftime('%H', created_at)
        ORDER BY hour ASC
      `).all();

      res.json({
        ok: true,
        data: {
          daily,
          todayHourly
        }
      });
    } catch (e) {
      console.error('[ADMIN]', e); res.status(500).json({ ok: false, error: 'Lỗi máy chủ nội bộ.' });
    }
  });

  // ==== 1.2 REFUND LEDGER (read-only; refunds are recorded in Discord) ====
  const refundDate = (value) => {
    const text = String(value || '').trim();
    return /^d{4}-d{2}-d{2}(T[d:.]+Z?)?$/.test(text) ? text : null;
  };
  const refundFilters = (query) => ({
    from: refundDate(query.from),
    to: refundDate(query.to) && /^d{4}-d{2}-d{2}$/.test(String(query.to)) ? `${query.to}T23:59:59.999Z` : refundDate(query.to),
  });
  app.get('/api/bot/admin/refunds', requireAdminRole, (req, res) => {
    try {
      const range = refundFilters(req.query);
      const reasonCode = REFUND_REASONS[String(req.query.reason || '').toUpperCase()] ? String(req.query.reason).toUpperCase() : null;
      const { total, rows } = listRefunds(db, {
        ...range, reasonCode, search: req.query.q ? String(req.query.q) : null,
        needsReview: req.query.needsReview === '1', includeVoided: req.query.includeVoided === '1',
        limit: req.query.limit, offset: req.query.offset,
      });
      res.json({ ok: true, data: {
        total, rows,
        summary: getRefundSummary(db, range),
        revenue: getRevenueSummary(db, range),
        reasons: Object.entries(REFUND_REASONS).map(([code, reason]) => ({ code, ...reason })),
        maxFeePercent: MAX_REFUND_FEE_PERCENT,
      } });
    } catch (e) {
      if (e instanceof RefundLedgerError) return errorResponse(res, 400, e.message);
      console.error('[ADMIN]', e); res.status(500).json({ ok: false, error: 'Lỗi máy chủ nội bộ.' });
    }
  });

  // Open refund cases (no bank details) so staff can follow up from the website.
  app.get('/api/bot/admin/refund-cases', requireAdminRole, (req, res) => {
    try {
      res.set('Cache-Control', 'private, no-store');
      const data = listOpenRefundCases(db);
      res.json({ ok: true, data, review: pendingRefundReview(db, config.guildId) });
    } catch (e) {
      console.error('[ADMIN]', e); res.status(500).json({ ok: false, error: 'Lỗi máy chủ nội bộ.' });
    }
  });

  // Bank details + locally rendered VietQR for a customer-confirmed case. Admin role only.
  app.get('/api/bot/admin/refund-cases/:code/payout', requireAdminRole, async (req, res) => {
    try {
      if (req.adminRole !== 'admin') return errorResponse(res, 403, 'Chỉ admin được xem thông tin nhận tiền của khách.');
      const code = String(req.params.code || '').trim().toUpperCase();
      const row = getRefundCase(db, code);
      if (!row?.active || row.stage !== 'READY_TO_PAY') return errorResponse(res, 409, 'Khách chưa xác nhận thông tin nhận hoàn hoặc hồ sơ đã đóng.');
      res.set('Cache-Control', 'no-store');
      res.json({ ok: true, data: await buildRefundPayoutData(row) });
    } catch (e) {
      console.error('[ADMIN] refund payout', e.name); res.status(500).json({ ok: false, error: 'Không tạo được QR hoàn tiền.' });
    }
  });

  app.get('/api/bot/admin/refunds/:code', requireAdminRole, (req, res) => {
    try {
      const code = String(req.params.code || '').trim().toUpperCase();
      const order = getOrderByCode(code);
      if (!order) return errorResponse(res, 404, 'Không tìm thấy đơn.');
      const history = db.prepare(`SELECT old_status, new_status, actor, reason, metadata, created_at
        FROM order_status_history WHERE order_code = ? ORDER BY id ASC`).all(code);
      res.json({ ok: true, data: {
        order: {
          order_code: order.order_code, product_name: order.product_name, customer_id: order.customer_id,
          status: order.status, payment_status: order.payment_status, total_amount: order.total_amount,
          amount_paid: order.amount_paid, paid_at: order.paid_at, paid_transaction_id: order.paid_transaction_id,
          created_at: order.created_at, completed_at: order.completed_at, expiry_at: order.expiry_at,
          duration_months: order.duration_months,
        },
        refund: getActiveRefund(db, code),
        ledger: getRefundHistory(db, code),
        history,
      } });
    } catch (e) {
      console.error('[ADMIN]', e); res.status(500).json({ ok: false, error: 'Lỗi máy chủ nội bộ.' });
    }
  });

  // ==== 2. PRODUCTS ====
  app.get('/api/bot/admin/products', requireAdminRole, (req, res) => {
    try {
      const products = db.prepare(`
        SELECT pc.*,
          COALESCE((
            SELECT SUM(COALESCE(o.quantity, 1))
            FROM orders o
            WHERE o.status != 'CANCELLED'
              AND o.payment_status = 'PAID'
              AND LOWER(TRIM(o.product_name)) = LOWER(TRIM(pc.name))
          ), 0) AS purchase_count
        FROM product_catalog pc
        WHERE pc.guild_id = 'WEB'
        ORDER BY pc.sort_order ASC, pc.id DESC
      `).all();
      res.json({ ok: true, data: products });
    } catch (e) {
      console.error('[ADMIN]', e); res.status(500).json({ ok: false, error: 'Lỗi máy chủ nội bộ.' });
    }
  });

  app.post('/api/bot/admin/products', requireAdminRole, (req, res) => {
    try {
      const { name, description, price, duration_months, service_type, emoji, is_active, is_featured, sort_order, require_email, require_phone, original_price, image_url } = req.body;
      const safeName = sanitizeString(name, 180).trim();
      if (!safeName) return errorResponse(res, 400, 'Tên sản phẩm không được để trống.');
      const duplicate = db.prepare(`SELECT id FROM product_catalog WHERE guild_id = 'WEB' AND LOWER(TRIM(name)) = LOWER(TRIM(?)) AND duration_months = ? LIMIT 1`).get(safeName, Number(duration_months) || 1);
      if (duplicate) return errorResponse(res, 409, 'Sản phẩm cùng tên và thời hạn đã tồn tại.');
      const result = db.prepare(`
        INSERT INTO product_catalog (guild_id, name, description, price, duration_months, service_type, emoji, is_active, is_featured, sort_order, require_email, require_phone, original_price, product_key, image_url)
        VALUES ('WEB', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(safeName, sanitizeString(description, 2000), Math.max(0, Number(price) || 0), Math.max(1, Number(duration_months) || 1), sanitizeString(service_type, 40) || 'other', sanitizeString(emoji, 80) || '📦', is_active ? 1 : 0, is_featured ? 1 : 0, Number(sort_order) || 0, require_email ? 1 : 0, require_phone ? 1 : 0, Math.max(0, Number(original_price) || 0), catalogKey(safeName), sanitizeString(image_url, 500) || null);
      
      res.json({ ok: true, id: result.lastInsertRowid });
    } catch (e) {
      console.error('[ADMIN]', e); res.status(500).json({ ok: false, error: 'Lỗi máy chủ nội bộ.' });
    }
  });

  app.post('/api/bot/admin/retail-sync', requireAdminRole, async (req, res) => {
    res.set('Cache-Control','private, no-store');
    try {
      const {action, token} = req.body || {};
      if (!['preview','approve','scan'].includes(action)) return errorResponse(res,400,'Thao tác không hợp lệ.');
      const owner = await retailOwner(req.app.locals.discordClient,req.user);
      if (action==='scan') {
        if (!await rescanPrices(owner.guild)) return errorResponse(res,409,'Đang quét hoặc vừa quét xong. Chờ một phút rồi thử lại.');
        return successResponse(res,{state:'scanning'});
      }
      const result = await withPriceLock(()=>action==='preview' ? previewRetail(owner,req.body) : confirmRetail(owner,token));
      return successResponse(res,result);
    } catch(e) {
      return errorResponse(res,e.priceStatus || 503,e.priceStatus ? e.message : 'Chưa xác nhận được kết quả. Kiểm tra lịch sử đồng bộ trước khi thử lại.');
    }
  });

  app.put('/api/bot/admin/products/:id', requireAdminRole, (req, res) => {
    try {
      const { name, description, price, duration_months, service_type, emoji, is_active, is_featured, sort_order, require_email, require_phone, original_price, image_url } = req.body;
      const safeName = sanitizeString(name, 180).trim();
      if (!safeName) return errorResponse(res, 400, 'Tên sản phẩm không được để trống.');
      const duplicate = db.prepare(`SELECT id FROM product_catalog WHERE guild_id = 'WEB' AND id != ? AND LOWER(TRIM(name)) = LOWER(TRIM(?)) AND duration_months = ? LIMIT 1`).get(req.params.id, safeName, Number(duration_months) || 1);
      if (duplicate) return errorResponse(res, 409, 'Sản phẩm cùng tên và thời hạn đã tồn tại.');
      db.prepare(`
        UPDATE product_catalog 
        SET name = ?, description = ?, price = ?, duration_months = ?, service_type = ?, emoji = ?, is_active = ?, is_featured = ?, virtual_purchase_count = 0, sort_order = ?, require_email = ?, require_phone = ?, original_price = ?, image_url = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(safeName, sanitizeString(description, 2000), Math.max(0, Number(price) || 0), Math.max(1, Number(duration_months) || 1), sanitizeString(service_type, 40) || 'other', sanitizeString(emoji, 80) || '📦', is_active ? 1 : 0, is_featured ? 1 : 0, Number(sort_order) || 0, require_email ? 1 : 0, require_phone ? 1 : 0, Math.max(0, Number(original_price) || 0), sanitizeString(image_url, 500) || null, req.params.id);
      
      res.json({ ok: true });
    } catch (e) {
      console.error('[ADMIN]', e); res.status(500).json({ ok: false, error: 'Lỗi máy chủ nội bộ.' });
    }
  });

  app.post('/api/bot/admin/product-images', requireAdminRole, (req, res) => {
    try {
      const dataUrl = String(req.body?.data_url || '');
      const match = dataUrl.match(/^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=]+)$/);
      if (!match) return errorResponse(res, 400, 'Định dạng ảnh không hợp lệ.');
      const buffer = Buffer.from(match[2], 'base64');
      if (buffer.length < 100 || buffer.length > 800_000) {
        return errorResponse(res, 400, 'Ảnh sau khi tối ưu phải nhỏ hơn 800 KB.');
      }
      const extension = match[1] === 'jpeg' ? 'jpg' : match[1];
      const filename = `${crypto.createHash('sha256').update(buffer).digest('hex')}.${extension}`;
      const imageDir = path.resolve(path.dirname(db.name), 'product-images');
      fs.mkdirSync(imageDir, { recursive: true });
      fs.writeFileSync(path.join(imageDir, filename), buffer, { flag: 'wx' });
      return res.json({ ok: true, data: { url: `/api/product-images/${filename}` } });
    } catch (error) {
      if (error?.code === 'EEXIST') {
        const dataUrl = String(req.body?.data_url || '');
        const match = dataUrl.match(/^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=]+)$/);
        const buffer = match ? Buffer.from(match[2], 'base64') : null;
        const extension = match?.[1] === 'jpeg' ? 'jpg' : match?.[1];
        const filename = buffer ? `${crypto.createHash('sha256').update(buffer).digest('hex')}.${extension}` : '';
        return res.json({ ok: true, data: { url: `/api/product-images/${filename}` } });
      }
      console.error('[ADMIN] product image upload', error);
      return res.status(500).json({ ok: false, error: 'Không thể lưu ảnh sản phẩm.' });
    }
  });

  // ==== 2.1 PRODUCT REVIEWS ====
  app.get('/api/bot/admin/reviews', requireAdminRole, (req, res) => {
    try {
      const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 100));
      const reviews = db.prepare(`
        SELECT f.*, COALESCE(u.discord_username, u.display_name, 'Khách #' || SUBSTR(f.customer_id, -4)) AS customer_name,
               u.discord_avatar AS customer_avatar
        FROM feedbacks f
        LEFT JOIN web_users u ON u.discord_id = f.customer_id
        ORDER BY f.created_at DESC LIMIT ?
      `).all(limit);
      return res.json({ ok: true, data: reviews });
    } catch (e) {
      console.error('[ADMIN] reviews', e);
      return res.status(500).json({ ok: false, error: 'Không thể tải danh sách đánh giá.' });
    }
  });

  app.put('/api/bot/admin/reviews/:id', requireAdminRole, async (req, res) => {
    try {
      const stars = Math.min(5, Math.max(1, Number(req.body?.stars) || 5));
      const content = sanitizeString(req.body?.content, 1000).trim();
      const productId = req.body?.product_id ? Number(req.body.product_id) : null;
      const isVisible = req.body?.is_visible ? 1 : 0;
      if (content.length < 3) return errorResponse(res, 400, 'Nội dung đánh giá quá ngắn.');
      const product = productId ? db.prepare('SELECT id, name FROM product_catalog WHERE id = ?').get(productId) : null;
      const result = db.prepare(`
        UPDATE feedbacks
        SET stars = ?, content = ?, product_id = ?, product_name = COALESCE(?, product_name), is_visible = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(stars, content, product?.id || null, product?.name || null, isVisible, req.params.id);
      if (!result.changes) return errorResponse(res, 404, 'Không tìm thấy đánh giá.');
      const updatedReview = db.prepare('SELECT * FROM feedbacks WHERE id = ?').get(req.params.id);
      let discordSync = { synced: false, reason: 'not_attempted' };
      try {
        discordSync = await syncPublishedFeedbackMessage({
          client: req.app.locals.discordClient,
          feedback: updatedReview,
        });
      } catch (syncError) {
        console.error('[ADMIN] feedback Discord sync', syncError);
        discordSync = { synced: false, reason: 'sync_failed' };
      }
      return successResponse(res, {
        discord_synced: discordSync.synced,
        discord_sync_reason: discordSync.reason || null,
      }, discordSync.synced ? 'Đã cập nhật đánh giá và đồng bộ Discord.' : 'Đã cập nhật đánh giá trên website; Discord chưa đồng bộ được.');
    } catch (e) {
      console.error('[ADMIN] review update', e);
      return res.status(500).json({ ok: false, error: 'Không thể cập nhật đánh giá.' });
    }
  });

  // ==== 3. ORDERS ====
  const resolvePresentationOrder = async (req) => {
    const code = String(req.params.code || '').trim().toUpperCase();
    if (!/^CN_[A-Z0-9_-]{4,40}$/.test(code)) return null;
    const order = db.prepare('SELECT * FROM orders WHERE order_code=? AND guild_id=?').get(code, config.guildId);
    if (!order) return null;
    const client = req.app.locals.discordClient;
    const guild = client?.guilds?.cache?.get(order.guild_id)
      || await client?.guilds?.fetch?.(order.guild_id);
    return { order, guild };
  };
  app.get('/api/bot/admin/orders/:code/presentation', requireAdminRole, async (req, res) => {
    try {
      const resolved = await resolvePresentationOrder(req);
      if (!resolved) return errorResponse(res, 404, 'Không tìm thấy đơn trong server hiện tại.');
      if (!resolved.guild) return errorResponse(res, 503, 'Discord chưa sẵn sàng.');
      return successResponse(res, {
        ...await inspectOrderPresentation(resolved),
        feedback: await inspectOrderFeedbackMessages(resolved),
      });
    } catch (error) {
      console.warn(`[ORDER-PRESENTATION] Inspect: ${error.code || 'READ_FAILED'}`);
      return errorResponse(res, 503, 'Không đọc được trạng thái thẻ Discord.');
    }
  });
  app.post('/api/bot/admin/orders/:code/presentation', requireAdminRole, async (req, res) => {
    try {
      const resolved = await resolvePresentationOrder(req);
      if (!resolved) return errorResponse(res, 404, 'Không tìm thấy đơn trong server hiện tại.');
      if (!resolved.guild) return errorResponse(res, 503, 'Discord chưa sẵn sàng.');
      if (!['COMPLETED', 'WARRANTY_OPEN'].includes(resolved.order.status)) {
        return errorResponse(res, 409, 'Chỉ đồng bộ thẻ cho đơn đã hoàn thành hoặc đang bảo hành.');
      }
      const completion = await refreshCompletedTicketMessage(resolved);
      const feedback = await syncOrderFeedbackMessages(resolved);
      const current = db.prepare('SELECT * FROM orders WHERE order_code=?').get(resolved.order.order_code);
      const preservedFields = ['status', 'payment_status', 'total_amount', 'amount_paid', 'expiry_at', 'product_name', 'quantity', 'completed_at', 'feedback_submitted_at'];
      const commerceUnchanged = preservedFields.every((field) => current[field] === resolved.order[field]);
      recordStaffLog({ guildId: resolved.guild.id, actorId: req.header('x-user-id'),
        action: 'ORDER_PRESENTATION_SYNC', relatedOrderCode: current.order_code,
        detail: `completion=${completion.status}; feedback=${feedback.status}` });
      return successResponse(res, { completion, feedback, commerceUnchanged });
    } catch (error) {
      console.warn(`[ORDER-PRESENTATION] Sync: ${error.code || 'SYNC_FAILED'}`);
      return errorResponse(res, 503, 'Không đồng bộ được thẻ Discord; dữ liệu đơn vẫn được giữ nguyên.');
    }
  });

  app.get('/api/bot/admin/order-links/:code', requireAdminRole, async (req, res) => {
    try {
      let order = resolveOrderLink(req.params.code, {
        expectedService: req.query.service || null,
        guildId: config.guildId || null,
        includeCredentials: req.query.includeCredentials === '1',
      });
      order = await hydrateOrderDiscordCustomer(req.app.locals.discordClient, order);
      if (req.query.includeCredentials === '1') validateSubscriptionOrderState(order);
      return res.json({ ok: true, data: order });
    } catch (error) {
      return sendOrderLinkError(res, error);
    }
  });

  app.get('/api/bot/admin/orders', requireAdminRole, (req, res) => {
    try {
      res.json({ ok: true, ...listAdminOrders(db, config.guildId, req.query) });
    } catch (e) {
      console.error('[ADMIN]', e); res.status(500).json({ ok: false, error: 'Lỗi máy chủ nội bộ.' });
    }
  });

  app.get('/api/bot/admin/orders/:code/progress', requireAdminRole, (req, res) => {
    try {
      const order = db.prepare('SELECT * FROM orders WHERE order_code=? AND guild_id=?')
        .get(String(req.params.code || '').toUpperCase(), config.guildId);
      if (!order) return errorResponse(res, 404, 'Không tìm thấy đơn trong shop hiện tại.');
      return successResponse(res, { code: order.order_code, productName: order.product_name,
        status: order.status, paymentStatus: order.payment_status, progress: getOrderProgress(order) });
    } catch (error) {
      console.warn('[ORDER-PROGRESS] Read failed:', error.code || error.name);
      return errorResponse(res, 503, 'Chưa đọc được tiến độ. Hãy thử lại.');
    }
  });
  app.put('/api/bot/admin/orders/:code/progress', requireAdminRole, (req, res) => {
    try {
      const code = String(req.params.code || '').toUpperCase();
      const { stage, note, requestId, expectedVersion } = req.body || {};
      const result = updateOrderProgress({ stage, note, requestId, expectedVersion,
        orderCode: code, guildId: config.guildId, actorId: req.header('x-user-id') });
      if (!result.duplicate) recordStaffLog({ guildId: config.guildId, actorId: req.header('x-user-id'),
        action: 'ORDER_PROGRESS_UPDATE', relatedOrderCode: code, detail: `stage=${result.progress.stage}` });
      return successResponse(res, result);
    } catch (error) {
      if (error instanceof OrderProgressError) return errorResponse(res, error.status, error.message);
      console.warn('[ORDER-PROGRESS] Update failed:', error.code || error.name);
      return errorResponse(res, 503, 'Chưa lưu được tiến độ. Hãy thử lại.');
    }
  });

  app.put('/api/bot/admin/orders/:code/status', requireAdminRole, async (req, res) => {
    try {
      const status = normalizeStatus(req.body.status);
      const code = String(req.params.code || '').trim().toUpperCase();
      if (status === 'REFUNDED') {
        return errorResponse(res, 409, 'Ghi nhận hoàn tiền bằng lệnh /hoantien ghi-nhan trên Discord để lưu số tiền, phí và lý do vào sổ hoàn tiền.');
      }
      const current = getOrderByCode(code);
      const client = req.app.locals.discordClient;
      const actorId = String(req.header('x-discord-id') || client?.user?.id || 'SYSTEM');
      const paidCancelledRecovery = current?.status === 'CANCELLED' && current.payment_status === 'PAID'
        && ['PROCESSING', 'COMPLETED'].includes(status);
      if (paidCancelledRecovery && req.adminRole !== 'admin') {
        return errorResponse(res, 403, 'Admin cần đối soát và xử lý đơn đã nhận tiền nhưng từng bị hủy.');
      }
      const result = paidCancelledRecovery
        ? { success: true, changed: true, order: restoreCancelledPayOSOrder({
          orderCode: code, guildId: config.guildId, actorId, complete: status === 'COMPLETED',
        }) }
        : transitionOrderStatus(code, status, { changedBy: actorId, reason: 'Admin dashboard manual update', dbInstance: db });
      if (!result.success) {
        return res.status(400).json({ ok: false, error: result.error });
      }
      if (result.changed) {
        const guild = client?.guilds?.cache?.get(result.order.guild_id)
          || await client?.guilds?.fetch?.(result.order.guild_id).catch(() => null);
        if (guild) {
          await updateOrderLogMessage(guild, result.order).catch(() => null);
          if (result.order.status === 'COMPLETED') {
            await sendCompletedFlow({ guild, order: result.order, actorId, supportId: actorId }).catch((error) => {
              console.error('[ADMIN] completion notification', error);
            });
          } else if (/^\d{15,22}$/.test(String(result.order.ticket_channel_id || ''))) {
            const channel = await guild.channels.fetch(result.order.ticket_channel_id).catch(() => null);
            if (channel?.isTextBased()) {
              await channel.send({
                content: `### ${createEmojiResolver(result.order.guild_id)('order_processing')} Trạng thái đơn \`${result.order.order_code}\` đã cập nhật\n> **Trạng thái mới:** \`${result.order.status}\`\n> Thao tác từ Cenar Control Center.`,
                allowedMentions: { parse: [] },
              }).catch(() => null);
            }
          }
        }
        if (paidCancelledRecovery) {
          recordStaffLog({ guildId: result.order.guild_id, actorId, action: 'ORDER_PAYMENT_RESTORED',
            relatedOrderCode: code, detail: `Đối soát PayOS và cập nhật sang ${status}` });
        }
      }
      res.json({ ok: true, data: result.order });
    } catch (e) {
      if (e instanceof OrderPaymentError) return errorResponse(res, 409, e.message);
      console.error('[ADMIN]', e); res.status(500).json({ ok: false, error: 'Lỗi máy chủ nội bộ.' });
    }
  });

  // ==== 4. USERS ====
  app.get('/api/bot/admin/users', requireAdminRole, (req, res) => {
    try {
      const users = db.prepare(`
        SELECT u.id, u.email, u.display_name, u.auth_provider, u.role, u.created_at, u.discord_id, u.discord_username, u.discord_avatar, u.google_email,
               COALESCE(cp.wallet_balance, 0) AS wallet_balance,
               COALESCE(legacy_cp.wallet_balance, 0) AS legacy_wallet_balance,
               CASE WHEN ? != '' AND LENGTH(TRIM(u.discord_id)) BETWEEN 15 AND 22
                 AND TRIM(u.discord_id) NOT GLOB '*[^0-9]*' THEN 1 ELSE 0 END AS wallet_linked,
               COALESCE(cf.is_blacklisted, 0) AS is_blacklisted,
               cf.blacklist_reason
        FROM web_users u
        LEFT JOIN customer_profiles cp ON TRIM(u.discord_id) = cp.customer_id AND cp.guild_id = ?
          AND LENGTH(TRIM(u.discord_id)) BETWEEN 15 AND 22 AND TRIM(u.discord_id) NOT GLOB '*[^0-9]*'
        LEFT JOIN customer_profiles legacy_cp ON u.id = legacy_cp.customer_id AND legacy_cp.guild_id = 'WEB'
        LEFT JOIN customer_flags cf ON u.id = cf.customer_id AND cf.guild_id = 'WEB'
        ORDER BY u.created_at DESC
      `).all(config.guildId || '', config.guildId || '').map((user) => ({ ...user, wallet_linked: Boolean(user.wallet_linked) }));
      res.json({ ok: true, data: users });
    } catch (e) {
      console.error('[ADMIN]', e); res.status(500).json({ ok: false, error: 'Lỗi máy chủ nội bộ.' });
    }
  });

  app.put('/api/bot/admin/users/:id/role', requireAdminRole, (req, res) => {
    try {
      if (req.adminRole !== 'admin') {
        return errorResponse(res, 403, 'Chỉ Admin mới có quyền đổi role.');
      }
      const { role } = req.body;
      if (!isValidRole(role)) return errorResponse(res, 400, 'Invalid role. Must be: admin, staff, or member');

      const userId = sanitizeString(req.params.id, 100);
      db.prepare('UPDATE web_users SET role = ? WHERE id = ?').run(role, userId);
      if (db.prepare('SELECT 1 FROM web_users WHERE id = ?').get(userId)) revokeAccountSessions(userId);
      
      // Audit log
      try {
        db.prepare(`INSERT INTO staff_logs (guild_id, actor_id, action, detail, created_at) VALUES ('WEB', ?, 'ADMIN_ROLE_CHANGE', ?, CURRENT_TIMESTAMP)`)
          .run(req.header('x-user-id'), `Changed role of ${userId} to ${role}`);
      } catch { /* ignore audit failures */ }

      return successResponse(res, null, `Đã đổi role thành ${role}`);
    } catch (e) {
      return errorResponse(res, 500, e.message);
    }
  });

  app.post('/api/bot/admin/users/:id/ban', requireAdminRole, (req, res) => {
    try {
      if (req.adminRole !== 'admin') {
        return errorResponse(res, 403, 'Chỉ Admin mới có quyền khóa tài khoản.');
      }
      const { ban, reason } = req.body;
      const userId = sanitizeString(req.params.id, 100);
      const actorId = req.header('x-user-id');
      if (typeof ban !== 'boolean') return errorResponse(res, 400, 'Trạng thái khóa phải là true hoặc false.');
      if (ban && userId === actorId) return errorResponse(res, 403, 'Không thể tự khóa tài khoản đang sử dụng.');
      if (!db.prepare('SELECT 1 FROM web_users WHERE id = ?').get(userId)) return errorResponse(res, 404, 'Không tìm thấy người dùng.');
      db.transaction(() => {
        const changed = isWebAccountBanned(userId) !== ban;
        setBlacklistStatus('WEB', userId, ban ? 1 : 0, actorId, sanitizeString(reason || '', 500));
        if (changed) revokeAccountSessions(userId);
      }).immediate();

      // Audit log
      try {
        db.prepare(`INSERT INTO staff_logs (guild_id, actor_id, action, detail, created_at) VALUES ('WEB', ?, 'ADMIN_USER_BAN', ?, CURRENT_TIMESTAMP)`)
          .run(actorId, `${ban ? 'Banned' : 'Unbanned'} user ${userId}. Reason: ${reason || 'None'}`);
      } catch { /* ignore audit failures */ }

      return successResponse(res, null, ban ? 'Đã khóa tài khoản' : 'Đã mở khóa tài khoản');
    } catch (e) {
      return errorResponse(res, 500, e.message);
    }
  });

  app.post('/api/bot/admin/users/:id/wallet', requireAdminRole, (req, res) => {
    try {
      if (req.adminRole !== 'admin') {
        return errorResponse(res, 403, 'Chỉ Admin mới có quyền thay đổi số dư ví.');
      }
      const { amount, type, reason } = req.body;
      const userId = sanitizeString(req.params.id, 100);
      const actorId = req.header('x-user-id');
      const safeAmount = typeof amount === 'number' || (typeof amount === 'string' && amount.trim()) ? Number(amount) : NaN;
      if (!['add', 'subtract', 'set'].includes(type) || !Number.isSafeInteger(safeAmount)
        || safeAmount < 0 || (type !== 'set' && safeAmount === 0)) {
        return errorResponse(res, 400, 'Số tiền phải là số nguyên không âm; cộng/trừ phải lớn hơn 0.');
      }
      const safeReason = sanitizeString(reason || 'Điều chỉnh thủ công từ Admin Web', 500);
      // Resolve identity, read the balance and append the ledger under the same
      // write lock, so concurrent checkout cannot invalidate a set/subtract.
      const changeAmount = db.transaction(() => {
        const identity = getAdminWalletIdentity(userId);
        if (!identity.customerId) throw new AdminWalletError(409, 'Tài khoản chưa liên kết Discord; chưa thể điều chỉnh ví mua hàng.');
        const current = Number(getWalletBalance(identity.guildId, identity.customerId));
        const nextBalance = type === 'set' ? safeAmount : current + (type === 'add' ? safeAmount : -safeAmount);
        if (!Number.isSafeInteger(current) || current < 0 || !Number.isSafeInteger(nextBalance) || nextBalance < 0) {
          throw new AdminWalletError(400, 'Điều chỉnh vượt số dư hoặc giới hạn số tiền hợp lệ.');
        }
        const delta = nextBalance - current;
        if (delta !== 0) addWalletBalance(identity.guildId, identity.customerId, delta, 'ADMIN_ADJUST', safeReason);
        return delta;
      }).immediate();

      // Audit log
      try {
        db.prepare(`INSERT INTO staff_logs (guild_id, actor_id, action, detail, created_at) VALUES ('WEB', ?, 'ADMIN_WALLET_ADJUST', ?, CURRENT_TIMESTAMP)`)
          .run(actorId, `Adjusted checkout wallet of user ${userId} by ${changeAmount}đ. Reason: ${safeReason}`);
      } catch { /* ignore audit failures */ }

      return successResponse(res, null, 'Cập nhật số dư thành công');
    } catch (e) {
      if (e instanceof AdminWalletError) return errorResponse(res, e.status, e.message);
      return errorResponse(res, 500, e.message);
    }
  });

  // Edit user profile. Discord ID linkage stays immutable from Admin UI.
  app.put('/api/bot/admin/users/:id', requireAdminRole, (req, res) => {
    try {
      if (req.adminRole !== 'admin') {
        return errorResponse(res, 403, 'Chỉ Admin mới có quyền chỉnh sửa người dùng.');
      }
      const { displayName, role, discordUsername, discordAvatar } = req.body;
      const userId = sanitizeString(req.params.id, 100);
      const actorId = req.header('x-user-id');
      if (userId === actorId) return errorResponse(res, 403, 'Không thể tự chỉnh sửa chính mình.');

      const updates = [];
      const params = [];
      if (displayName !== undefined) {
        updates.push('display_name = ?');
        params.push(sanitizeString(displayName, 100));
      }
      if (role !== undefined) {
        if (!isValidRole(role)) return errorResponse(res, 400, 'Phân quyền không hợp lệ.');
        updates.push('role = ?');
        params.push(role);
      }
      if (discordUsername !== undefined) {
        updates.push('discord_username = ?');
        params.push(sanitizeString(discordUsername, 100) || null);
      }
      if (discordAvatar !== undefined) {
        const avatar = sanitizeString(discordAvatar, 500).trim();
        if (avatar && !/^https:\/\//i.test(avatar)) return errorResponse(res, 400, 'URL avatar phải dùng HTTPS.');
        updates.push('discord_avatar = ?');
        params.push(avatar || null);
      }
      if (updates.length === 0) return errorResponse(res, 400, 'Không có thay đổi nào.');
      params.push(userId);
      db.prepare(`UPDATE web_users SET ${updates.join(', ')} WHERE id = ?`).run(...params);
      if (role !== undefined) revokeAccountSessions(userId);
      return successResponse(res, null, 'Đã cập nhật thông tin người dùng');
    } catch (e) {
      return errorResponse(res, 500, e.message);
    }
  });

  app.post('/api/bot/admin/users', requireAdminRole, (req, res) => {
    try {
      if (req.adminRole !== 'admin') {
        return errorResponse(res, 403, 'Chỉ Admin mới có quyền tạo user.');
      }
      const { email, password, displayName, role = 'member' } = req.body;
      if (!email || !password) return errorResponse(res, 400, 'Thiếu email/password');
      if (typeof password !== 'string' || password.length < 8 || password.length > 128) return errorResponse(res, 400, 'Mật khẩu phải từ 8 đến 128 ký tự.');

      const emailLower = sanitizeString(email, 200).toLowerCase();
      
      const exist = db.prepare('SELECT id FROM web_users WHERE email = ?').get(emailLower);
      if (exist) return errorResponse(res, 400, 'Email đã được đăng ký');

      // Hash password
      const salt = crypto.randomBytes(16).toString('hex');
      const hash = crypto.scryptSync(password, salt, 64).toString('hex');
      const passwordHash = `${salt}:${hash}`;

      const id = `user_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
      const safeName = sanitizeString(displayName || emailLower.split('@')[0], 100);

      db.prepare(`
        INSERT INTO web_users (id, email, password_hash, display_name, auth_provider, role)
        VALUES (?, ?, ?, ?, 'email', ?)
      `).run(id, emailLower, passwordHash, safeName, role);

      // Create a default customer profile for wallet balance tracking
      db.prepare(`
        INSERT OR IGNORE INTO customer_profiles (guild_id, customer_id, wallet_balance)
        VALUES ('WEB', ?, 0)
      `).run(id);

      return successResponse(res, { id, email: emailLower, display_name: safeName, role });
    } catch (e) {
      console.error('[ADMIN USER CREATE]', e);
      return errorResponse(res, 500, e.message);
    }
  });

  app.delete('/api/bot/admin/users/:id', requireAdminRole, (req, res) => {
    try {
      if (req.adminRole !== 'admin') {
        return errorResponse(res, 403, 'Chỉ Admin mới có quyền xóa user.');
      }
      const userId = sanitizeString(req.params.id, 100);
      if (userId === req.header('x-user-id')) {
        return errorResponse(res, 400, 'Bạn không thể tự xóa chính mình.');
      }

      // Delete from web_users, customer_profiles, customer_flags
      db.prepare('DELETE FROM web_users WHERE id = ?').run(userId);
      db.prepare("DELETE FROM customer_profiles WHERE customer_id = ? AND guild_id = 'WEB'").run(userId);
      db.prepare("DELETE FROM customer_flags WHERE customer_id = ? AND guild_id = 'WEB'").run(userId);

      return successResponse(res, null, 'Đã xóa người dùng thành công.');
    } catch (e) {
      console.error('[ADMIN USER DELETE]', e);
      return errorResponse(res, 500, e.message);
    }
  });

  // ==== 7. COUPONS/VOUCHERS ====
  registerCtvAdminRoutes(app, requireAdminRole);

  app.get('/api/bot/admin/coupons', requireAdminRole, (req, res) => {
    try {
      const coupons = listCoupons('WEB', true); // get all, including inactive
      res.json({ ok: true, data: coupons });
    } catch (e) {
      console.error('[ADMIN]', e); res.status(500).json({ ok: false, error: 'Lỗi máy chủ nội bộ.' });
    }
  });

  app.post('/api/bot/admin/coupons', requireAdminRole, (req, res) => {
    try {
      const { code, type, value, minOrder, maxUses, maxPerUser, productFilter, expiresAt } = req.body;
      
      const newCoupon = createCoupon({
        guildId: 'WEB',
        code: code ? String(code).trim().toUpperCase() : null,
        type: type || 'percent',
        value: Number(value),
        minOrder: Number(minOrder || 0),
        maxUses: Number(maxUses || 0),
        maxPerUser: Number(maxPerUser || 1),
        productFilter: productFilter ? String(productFilter).trim() : null,
        expiresAt: expiresAt ? new Date(expiresAt).toISOString() : null,
        createdBy: req.header('x-user-id')
      });

      res.json({ ok: true, data: newCoupon });
    } catch (e) {
      console.error('[ADMIN]', e); res.status(500).json({ ok: false, error: 'Lỗi máy chủ nội bộ.' });
    }
  });

  app.delete('/api/bot/admin/coupons/:code', requireAdminRole, (req, res) => {
    try {
      const code = String(req.params.code).trim().toUpperCase();
      deactivateCoupon('WEB', code);
      res.json({ ok: true });
    } catch (e) {
      console.error('[ADMIN]', e); res.status(500).json({ ok: false, error: 'Lỗi máy chủ nội bộ.' });
    }
  });

  // ==== 5. AUDIT LOG ====
  app.get('/api/bot/admin/audit-log', requireAdminRole, (req, res) => {
    try {
      const { page, limit } = sanitizePagination(req.query.page, req.query.limit, 50);
      const offset = (page - 1) * limit;
      
      const totalRow = db.prepare('SELECT COUNT(*) as total FROM staff_logs').get();
      const logs = db.prepare('SELECT * FROM staff_logs ORDER BY created_at DESC LIMIT ? OFFSET ?').all(limit, offset);
      
      return successResponse(res, {
        logs,
        pagination: { page, limit, total: totalRow.total, totalPages: Math.ceil(totalRow.total / limit) }
      });
    } catch (e) {
      return errorResponse(res, 500, e.message);
    }
  });

  // ==== 6. SYSTEM HEALTH ====
  app.get('/api/bot/admin/system-health', requireAdminRole, async (req, res) => {
    try {
      const memUsage = process.memoryUsage();
      const dbSizeRow = db.prepare("SELECT page_count * page_size as size FROM pragma_page_count(), pragma_page_size()").get();
      const [stores, probe] = await Promise.all([readStoreHealth(), readProbeSummary()]);
      const booking = stores.find(row => row.store === 2);
      if (booking?.ready && booking.booking) booking.schedule = recentBookingOperations();
      const prices = stores.find(entry => entry.store === 1)?.prices;
      if (prices?.skipped) prices.issues = getAdminPriceIssues(prices.checkedAt);
      if (prices) prices.boards = getPendingBoards(prices.checkedAt);
      for (const source of stores.find(s=>s.store===1)?.suppliers || []) {
        if (source.ready) source.alerts = supplierAlerts(source.name);
      }
      res.set('Cache-Control','private, no-store');
      
      return successResponse(res, {
        stores,
        probe,
        dailyOps: req.adminRole === 'admin' ? readDailyCenter(config.guildId) : undefined,
        retail: retailHistory(),
        uptime: process.uptime(),
        memory: {
          rss: Math.round(memUsage.rss / 1024 / 1024),
          heapUsed: Math.round(memUsage.heapUsed / 1024 / 1024),
          heapTotal: Math.round(memUsage.heapTotal / 1024 / 1024),
        },
        database: {
          sizeMB: Math.round((dbSizeRow?.size || 0) / 1024 / 1024 * 100) / 100,
        },
        node: process.version,
        platform: process.platform,
        botPing: req.app.locals.discordClient?.ws?.ping || 0,
        botStatus: req.app.locals.discordClient?.ws?.status === 0 ? 'READY' : 'CONNECTING',
      });
    } catch (e) {
      return errorResponse(res, 500, e.message);
    }
  });

  // ==== 7. GENERAL CONFIG SETTINGS ====
  app.get('/api/bot/admin/settings', requireAdminRole, (req, res) => {
    try {
      const rows = db.prepare('SELECT * FROM system_settings').all();
      const settings = {};
      rows.forEach(r => {
        settings[r.key] = r.value;
      });
      res.json({ ok: true, data: settings });
    } catch (e) {
      console.error('[ADMIN]', e); res.status(500).json({ ok: false, error: 'Lỗi máy chủ nội bộ.' });
    }
  });

  app.post('/api/bot/admin/settings', requireAdminRole, (req, res) => {
    try {
      const { settings } = req.body;
      if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
        return res.status(400).json({ ok: false, error: 'Thiếu cấu hình gửi lên' });
      }

      const insertStmt = db.prepare('INSERT OR REPLACE INTO system_settings (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)');
      const transact = db.transaction((sets) => {
        for (const [k, v] of Object.entries(sets)) {
          insertStmt.run(k, String(v));
        }
      });
      transact(settings);

      res.json({ ok: true, message: 'Đã cập nhật cấu hình hệ thống thành công!' });
    } catch (e) {
      console.error('[ADMIN]', e); res.status(500).json({ ok: false, error: 'Lỗi máy chủ nội bộ.' });
    }
  });

  // ==== 8. DATABASE BACKUP & OPTIMIZATION ====
  app.get('/api/bot/admin/data/backup', requireAdminRole, (req, res) => {
    try {
      const projectRoot = path.resolve(path.dirname(db.name), '..');
      const backupDir = path.resolve(projectRoot, 'backups');
      if (!fs.existsSync(backupDir)) fs.mkdirSync(backupDir, { recursive: true });

      const filename = `backup_${Date.now()}.sqlite`;
      const filePath = path.join(backupDir, filename);

      db.backup(filePath)
        .then(() => {
          res.download(filePath, filename);
        })
        .catch((err) => {
          console.error('[ADMIN]', err); res.status(500).json({ ok: false, error: 'Lỗi máy chủ nội bộ.' });
        });
    } catch (e) {
      console.error('[ADMIN]', e); res.status(500).json({ ok: false, error: 'Lỗi máy chủ nội bộ.' });
    }
  });

  app.get('/api/bot/admin/data/backups-list', requireAdminRole, (req, res) => {
    try {
      const projectRoot = path.resolve(path.dirname(db.name), '..');
      const backupDir = path.resolve(projectRoot, 'backups');
      if (!fs.existsSync(backupDir)) fs.mkdirSync(backupDir, { recursive: true });

      const files = fs.readdirSync(backupDir)
        .filter(f => f.startsWith('backup_') && f.endsWith('.sqlite'))
        .map(f => {
          const stat = fs.statSync(path.join(backupDir, f));
          return {
            filename: f,
            sizeBytes: stat.size,
            createdAt: stat.mtime.toISOString()
          };
        })
        .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

      res.json({ ok: true, data: files });
    } catch (e) {
      console.error('[ADMIN]', e); res.status(500).json({ ok: false, error: 'Lỗi máy chủ nội bộ.' });
    }
  });

  app.post('/api/bot/admin/data/restore', requireAdminRole, (req, res) => {
    try {
      if (req.adminRole !== 'admin') {
        return res.status(403).json({ ok: false, error: 'Chỉ Admin mới có quyền phục hồi dữ liệu.' });
      }
      const { filename } = req.body;
      if (!filename) return res.status(400).json({ ok: false, error: 'Thiếu tên file khôi phục' });

      // Chống path traversal: chỉ chấp nhận đúng định dạng file backup do hệ thống tạo ra
      const safeName = path.basename(String(filename));
      if (safeName !== filename || !/^backup_\d+\.sqlite$/.test(safeName)) {
        return res.status(400).json({ ok: false, error: 'Tên file backup không hợp lệ' });
      }

      const projectRoot = path.resolve(path.dirname(db.name), '..');
      const backupDir = path.resolve(projectRoot, 'backups');
      const filePath = path.join(backupDir, safeName);

      if (!fs.existsSync(filePath)) {
        return res.status(404).json({ ok: false, error: 'Không tìm thấy file backup tương ứng' });
      }

      const srcDb = new Database(filePath);
      srcDb.backup(db.name)
        .then(() => {
          srcDb.close();
          res.json({ ok: true, message: 'Khôi phục dữ liệu thành công!' });
        })
        .catch(e => {
          srcDb.close();
          console.error('[ADMIN]', e); res.status(500).json({ ok: false, error: 'Lỗi máy chủ nội bộ.' });
        });
    } catch (e) {
      console.error('[ADMIN]', e); res.status(500).json({ ok: false, error: 'Lỗi máy chủ nội bộ.' });
    }
  });

  app.post('/api/bot/admin/data/optimize', requireAdminRole, (req, res) => {
    try {
      db.exec('VACUUM');
      db.exec('ANALYZE');
      res.json({ ok: true, message: 'Tối ưu hóa dung lượng database (VACUUM/ANALYZE) thành công!' });
    } catch (e) {
      console.error('[ADMIN]', e); res.status(500).json({ ok: false, error: 'Lỗi máy chủ nội bộ.' });
    }
  });

  app.post('/api/bot/admin/data/purge', requireAdminRole, (req, res) => {
    try {
      if (req.adminRole !== 'admin') {
        return res.status(403).json({ ok: false, error: 'Chỉ Admin mới có quyền dọn dẹp log.' });
      }
      const { days = 90 } = req.body;
      if (!Number.isSafeInteger(days) || days < 90 || days > 3650) {
        return res.status(400).json({ ok: false, error: 'Thời gian giữ nhật ký phải là số nguyên từ 90 đến 3650 ngày.' });
      }
      const cutoffDate = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

      const resultLogs = db.prepare("DELETE FROM staff_logs WHERE created_at < ?").run(cutoffDate);
      // Ledger and payment receipts are reconciliation/replay evidence. A log
      // cleanup must never erase them or silently change financial retention.

      res.json({
        ok: true,
        message: `Đã xóa ${resultLogs.changes} nhật ký vận hành quá hạn. Lịch sử ví và thanh toán được giữ nguyên.`
      });
    } catch (e) {
      console.error('[ADMIN]', e); res.status(500).json({ ok: false, error: 'Lỗi máy chủ nội bộ.' });
    }
  });

  // ==== 9. WALLET LEDGER TRANSACTION ====
  app.get('/api/bot/admin/users/:id/transactions', requireAdminRole, (req, res) => {
    try {
      const targetUserId = sanitizeString(req.params.id, 100);
      const identity = getAdminWalletIdentity(targetUserId);
      const transactions = db.prepare(`SELECT *,
          CASE WHEN guild_id = 'WEB' AND customer_id = ? THEN 'LEGACY_WEB' ELSE 'CURRENT' END AS wallet_scope
        FROM wallet_transactions
        WHERE (guild_id = ? AND customer_id = ?) OR (guild_id = 'WEB' AND customer_id = ?)
        ORDER BY created_at DESC, id DESC`).all(identity.userId, identity.guildId, identity.customerId, identity.userId);
      res.json({ ok: true, data: transactions });
    } catch (e) {
      if (e instanceof AdminWalletError) return errorResponse(res, e.status, e.message);
      console.error('[ADMIN]', e); res.status(500).json({ ok: false, error: 'Lỗi máy chủ nội bộ.' });
    }
  });

  // ==== 10. TICKETS LIST (LIVE CHAT ADMIN) ====
  app.get('/api/bot/admin/tickets', requireAdminRole, (req, res) => {
    try {
      const page = listAdminTickets(db, config.guildId, req.query);
      const client = req.app.locals.discordClient;
      const latestTranscript = db.prepare(`SELECT archive_code, message_count, partial, created_at, expires_at
        FROM ticket_transcript_archives
        WHERE ticket_id = ? AND guild_id = ? AND status = 'ACTIVE' AND revoked_at IS NULL
          AND (expires_at IS NULL OR datetime(expires_at) > datetime('now'))
        ORDER BY datetime(created_at) DESC, id DESC LIMIT 1`);

      const mapped = page.data.map((t) => {
        const cached = client?.users?.cache?.get(t.customer_id);
        const name = t.customer_name || cached?.username || t.customer_id || 'Khách vãng lai';
        const avatar = t.customer_avatar || cached?.displayAvatarURL() || null;
        const supportSource = t.support_source
          || (t.channel_id?.startsWith('web-') || t.channel_id?.startsWith('live-')
            ? (t.ticket_type === 'ORDER' ? 'WEBSITE_ORDER' : 'WEBSITE_AI')
            : (['ORDER', 'WARRANTY'].includes(t.ticket_type) ? 'DISCORD_ORDER' : 'DISCORD_SUPPORT'));
        const transcript = latestTranscript.get(t.id, config.guildId) || null;
        return {
          ...t,
          customer_name: name,
          customer_avatar: avatar,
          support_source: supportSource,
          channel_connected: /^\d{15,22}$/.test(String(t.channel_id || '')),
          last_activity_at: t.last_activity_at || t.created_at,
          transcript_available: Boolean(transcript),
          transcript: transcript ? {
            archive_code: transcript.archive_code,
            message_count: Number(transcript.message_count) || 0,
            partial: Boolean(transcript.partial),
            created_at: transcript.created_at,
            expires_at: transcript.expires_at,
          } : null,
        };
      });

      res.json({ ok: true, ...page, data: mapped });
    } catch (e) {
      console.error('[ADMIN TICKETS GET ERROR]', e);
      console.error('[ADMIN]', e); res.status(500).json({ ok: false, error: 'Lỗi máy chủ nội bộ.' });
    }
  });

  // ==== 10.1 CLOSE TICKET ====
  app.post('/api/bot/admin/tickets/:code/close', requireAdminRole, async (req, res) => {
    try {
      const code = String(req.params.code || '').toUpperCase();
      const ticket = db.prepare('SELECT * FROM tickets WHERE ticket_code = ?').get(code);
      if (!ticket) return res.status(404).json({ ok: false, error: 'Không tìm thấy ticket' });
      const actorId = req.header('x-user-id');

      const client = req.app.locals.discordClient;
      let guild = null;
      let channel = null;
      if (client && /^\d{15,22}$/.test(String(ticket.channel_id || ''))) {
        guild = await client.guilds.fetch(ticket.guild_id).catch(() => null);
        if (guild) {
          channel = await guild.channels.fetch(ticket.channel_id).catch(() => null);
          if (channel) {
            const existingArchive = getLatestTicketTranscriptMetadata({ ticketId: ticket.id, ticketCode: ticket.ticket_code });
            if (!existingArchive) {
              if (/^\d{15,22}$/.test(String(ticket.customer_id || '')) && channel.permissionOverwrites?.edit) {
                await channel.permissionOverwrites.edit(ticket.customer_id, {
                  SendMessages: false,
                  AddReactions: false,
                }).catch(() => null);
              }
              if (channel.name && !channel.name.startsWith('closed-') && typeof channel.setName === 'function') {
                await channel.setName(`closed-${channel.name}`.slice(0, 95)).catch(() => null);
              }
              await channel.send('**[Cenar Care]** Phiên hỗ trợ đã đóng từ website. Hệ thống đang lưu transcript trước khi xóa kênh.').catch(() => null);
            }
          }
        }
      }

      const archiveResult = await archiveTicketConversation({
        guild,
        ticket: { ...ticket, status: 'CLOSED', closed_by_id: actorId },
        channel,
        closedById: actorId,
      });
      if (!archiveResult.archived) {
        return res.status(503).json({
          ok: false,
          code: 'TRANSCRIPT_ARCHIVE_REQUIRED',
          error: 'Ticket đã được khóa nhưng chưa xóa vì transcript chưa lưu được. Hãy thử đóng lại sau.',
        });
      }

      db.prepare(`UPDATE tickets SET status = 'CLOSED', closed_at = COALESCE(closed_at, CURRENT_TIMESTAMP),
        closed_by_id = COALESCE(closed_by_id, ?) WHERE ticket_code = ?`).run(actorId, code);

      if (channel?.delete) {
        setTimeout(async () => {
          await channel.delete(`Ticket ${ticket.ticket_code} đã lưu transcript và đóng từ Web Admin`).catch(() => null);
        }, 5_000);
      }

      try {
        recordStaffLog({
          guildId: ticket.guild_id || 'WEB',
          actorId,
          targetId: ticket.customer_id,
          action: 'WEB_TICKET_CLOSE',
          detail: `Closed ${ticket.ticket_code} after transcript archive`,
          relatedOrderCode: ticket.related_order_code || null,
          relatedTicketCode: ticket.ticket_code,
        });
      } catch (auditError) {
        console.warn(`[ADMIN] Không thể ghi audit đóng ticket ${ticket.ticket_code}:`, auditError.message);
      }

      res.json({
        ok: true,
        message: 'Đã đóng ticket và lưu transcript thành công!',
        transcript: archiveResult.transcript,
        transcript_reused: archiveResult.reused,
      });
    } catch (e) {
      console.error('[ADMIN]', e); res.status(500).json({ ok: false, error: 'Lỗi máy chủ nội bộ.' });
    }
  });

  // ==== 11. STOCK INVENTORY CRUD ====
  app.get('/api/bot/admin/stock', requireAdminRole, (req, res) => {
    try {
      const counts = db.prepare(`
        SELECT service_type,
               SUM(CASE WHEN status = 'AVAILABLE' THEN 1 ELSE 0 END) AS available_count,
               SUM(CASE WHEN status = 'SOLD' THEN 1 ELSE 0 END) AS sold_count
        FROM account_stock
        GROUP BY service_type
      `).all();

      const stock = db.prepare('SELECT * FROM account_stock ORDER BY id DESC LIMIT 500').all()
        .map(s => ({ ...s, credentials: decrypt(s.credentials) }));
      res.json({ ok: true, data: { counts, stock } });
    } catch (e) {
      console.error('[ADMIN]', e); res.status(500).json({ ok: false, error: 'Lỗi máy chủ nội bộ.' });
    }
  });

  app.post('/api/bot/admin/stock', requireAdminRole, (req, res) => {
    try {
      const { serviceType, credentials } = req.body;
      if (!serviceType || !credentials) {
        return res.status(400).json({ ok: false, error: 'Thiếu thông tin nhập kho' });
      }

      const lines = credentials.split('\n').map(l => l.trim()).filter(l => l.length > 0);
      const insertStmt = db.prepare('INSERT INTO account_stock (service_type, credentials, status) VALUES (?, ?, "AVAILABLE")');

      const transact = db.transaction((type, accounts) => {
        for (const acc of accounts) {
          insertStmt.run(type.toLowerCase(), encrypt(acc));
        }
      });
      transact(serviceType, lines);

      res.json({ ok: true, message: `Đã nhập thành công ${lines.length} tài khoản vào kho ${serviceType}.` });
    } catch (e) {
      console.error('[ADMIN]', e); res.status(500).json({ ok: false, error: 'Lỗi máy chủ nội bộ.' });
    }
  });

  app.delete('/api/bot/admin/stock/:id', requireAdminRole, (req, res) => {
    try {
      db.prepare('DELETE FROM account_stock WHERE id = ?').run(req.params.id);
      res.json({ ok: true, message: 'Đã xóa tài khoản khỏi kho thành công!' });
    } catch (e) {
      console.error('[ADMIN]', e); res.status(500).json({ ok: false, error: 'Lỗi máy chủ nội bộ.' });
    }
  });

  // ==== 12. SUBSCRIPTIONS MANAGEMENT ====
  app.get('/api/bot/admin/subscriptions', requireAdminRole, (req, res) => {
    try {
      const { serviceType, status, q } = req.query;
      let query = "SELECT * FROM subscription_accounts WHERE status <> 'ARCHIVED'";
      const params = [];
      
      if (serviceType) {
        query += ' AND service_type = ?';
        params.push(serviceType);
      }
      if (status) {
        query += ' AND status = ?';
        params.push(status);
      }
      if (q) {
        query += ' AND (gmail_email LIKE ? OR customer_discord_name LIKE ? OR customer_id LIKE ? OR related_order_code LIKE ?)';
        const likeStr = `%${q}%`;
        params.push(likeStr, likeStr, likeStr, likeStr);
      }
      
      query += ' ORDER BY status ASC, next_renewal_at ASC, id DESC';
      const rows = db.prepare(query).all(...params)
        .map(r => ({ ...r, gmail_password: decrypt(r.gmail_password), ...subService.getSubscriptionProgress(r) }));
      res.json({ ok: true, data: rows });
    } catch (e) {
      console.error('[ADMIN]', e); res.status(500).json({ ok: false, error: 'Lỗi máy chủ nội bộ.' });
    }
  });

  app.post('/api/bot/admin/subscriptions', requireAdminRole, (req, res) => {
    try {
      const linkedInput = resolveSubscriptionOrder(req.body, { required: true });
      const {
        serviceType,
        renewalMode,
        gmailEmail,
        gmailPassword,
        customerId,
        customerDiscordName,
        relatedOrderCode,
        purchaseDate,
        totalDurationMonths,
        renewalCycleMonths,
        spotifyFamilyName,
        spotifySlotsUsed,
        note
      } = linkedInput;

      if (!gmailEmail || !gmailPassword || !purchaseDate) {
        return res.status(400).json({ ok: false, error: 'Thiếu email, mật khẩu hoặc ngày mua' });
      }

      const duration = Math.max(1, Number(totalDurationMonths || 1));
      const mode = renewalMode || (duration > 1 ? 'auto_cycle' : 'one_time');
      const newSub = subService.addSubscription({
        guildId: config.guildId,
        serviceType: serviceType || 'nitro',
        renewalMode: mode,
        gmailEmail,
        gmailPassword,
        customerId: customerId || null,
        customerDiscordName: customerDiscordName || null,
        relatedOrderCode: relatedOrderCode || null,
        purchaseDate,
        totalDurationMonths: duration,
        renewalCycleMonths: subService.getDefaultRenewalCycleMonths(
          serviceType || 'nitro',
          duration,
          mode,
        ),
        spotifyFamilyName: spotifyFamilyName || null,
        spotifySlotsUsed: Number(spotifySlotsUsed || 0),
        note: note || null,
        source: 'ADMIN_API'
      });

      res.json({ ok: true, data: newSub });
    } catch (e) {
      if (e instanceof OrderLinkError) return sendOrderLinkError(res, e);
      console.error('[ADMIN]', e); res.status(500).json({ ok: false, error: 'Lỗi máy chủ nội bộ.' });
    }
  });

  app.put('/api/bot/admin/subscriptions/:id', requireAdminRole, (req, res) => {
    try {
      const { id } = req.params;
      const {
        serviceType,
        renewalMode,
        gmailEmail,
        gmailPassword,
        customerId,
        customerDiscordName,
        relatedOrderCode,
        purchaseDate,
        totalDurationMonths,
        renewalCycleMonths,
        spotifyFamilyName,
        spotifySlotsUsed,
        note,
        status,
        nextRenewalAt,
        expiryAt,
        timesRenewed
      } = req.body;

      const existing = subService.getSubscriptionById(Number(id));
      if (!existing) {
        return res.status(404).json({ ok: false, error: 'Không tìm thấy tài khoản gia hạn' });
      }

      const linkedInput = resolveSubscriptionOrder(req.body, { existingId: id });
      const resolvedServiceType = linkedInput?.serviceType || serviceType;
      const resolvedGmailEmail = linkedInput?.gmailEmail || gmailEmail;
      const resolvedGmailPassword = linkedInput?.gmailPassword ?? gmailPassword;
      const resolvedCustomerId = linkedInput?.customerId || customerId;
      const resolvedCustomerDiscordName = linkedInput?.customerDiscordName || customerDiscordName;
      const resolvedOrderCode = linkedInput?.relatedOrderCode || relatedOrderCode;
      const resolvedPurchaseDate = linkedInput?.purchaseDate || purchaseDate;
      const resolvedDuration = linkedInput?.totalDurationMonths || totalDurationMonths;
      const resolvedSpotifyFamilyName = linkedInput ? linkedInput.spotifyFamilyName : spotifyFamilyName;

      db.prepare(`
        UPDATE subscription_accounts
        SET service_type = ?,
            renewal_mode = ?,
            gmail_email = ?,
            gmail_password = ?,
            customer_id = ?,
            customer_discord_name = ?,
            related_order_code = ?,
            purchase_date = ?,
            total_duration_months = ?,
            renewal_cycle_months = ?,
            spotify_family_name = ?,
            spotify_slots_used = ?,
            note = ?,
            status = ?,
            next_renewal_at = ?,
            expiry_at = ?,
            times_renewed = ?,
            admin_reminder_stage = NULL,
            admin_reminder_sent_at = NULL,
            admin_reminder_for_at = NULL,
            admin_reminder_message_id = NULL,
            admin_reminder_channel_id = NULL,
            admin_last_completed_for_at = NULL,
            admin_claimed_by_id = NULL,
            admin_claimed_at = NULL,
            admin_snoozed_until = NULL,
            admin_last_action_at = CURRENT_TIMESTAMP,
            updated_at = CURRENT_TIMESTAMP
         WHERE id = ?
      `).run(
        resolvedServiceType || 'nitro',
        renewalMode || 'auto_cycle',
        resolvedGmailEmail,
        resolvedGmailPassword != null ? encrypt(resolvedGmailPassword) : existing.gmail_password,
        resolvedCustomerId || null,
        resolvedCustomerDiscordName || null,
        resolvedOrderCode || null,
        resolvedPurchaseDate,
        Number(resolvedDuration),
        subService.getDefaultRenewalCycleMonths(
          resolvedServiceType || existing.service_type || 'nitro',
          Number(resolvedDuration || existing.total_duration_months || 1),
          renewalMode || existing.renewal_mode || 'auto_cycle',
        ),
        resolvedSpotifyFamilyName || null,
        Number((linkedInput?.spotifySlotsUsed ?? spotifySlotsUsed) || 0),
        note || null,
        status || 'ACTIVE',
        nextRenewalAt || null,
        expiryAt,
        Number(timesRenewed || 0),
        id
      );

      const updated = subService.getSubscriptionById(id);
      res.json({ ok: true, data: updated });
    } catch (e) {
      if (e instanceof OrderLinkError) return sendOrderLinkError(res, e);
      console.error('[ADMIN]', e); res.status(500).json({ ok: false, error: 'Lỗi máy chủ nội bộ.' });
    }
  });

  app.post('/api/bot/admin/subscriptions/:id/renew', requireAdminRole, (req, res) => {
    try {
      const { id } = req.params;
      const before = subService.getSubscriptionById(Number(id));
      if (!before) {
        return res.status(404).json({ ok: false, error: 'Không tìm thấy bản ghi gia hạn.' });
      }
      if (before && subService.getSubscriptionProgress(before).nextAction === 'DISCONNECT') {
        return res.status(409).json({ ok: false, error: 'Gói đã cấp đủ tháng; hãy xác nhận ngắt gói.' });
      }
      const rawExpectedTimesRenewed = req.body?.expectedTimesRenewed;
      const expectedTimesRenewed = Number(rawExpectedTimesRenewed);
      if (
        rawExpectedTimesRenewed === undefined
        || rawExpectedTimesRenewed === null
        || rawExpectedTimesRenewed === ''
        || !Number.isInteger(expectedTimesRenewed)
      ) {
        return res.status(428).json({
          ok: false,
          error: 'Dữ liệu gia hạn đã cũ. Vui lòng tải lại trang rồi thử lại.',
        });
      }
      if (!subService.isSubscriptionRenewalDue(before, config.subscriptionAdminReminderDays)) {
        return res.status(409).json({
          ok: false,
          error: 'Kỳ tiếp theo chưa đến hạn. Hệ thống đã chặn thao tác bấm lặp.',
        });
      }
      const renewed = subService.markRenewed(Number(id), {
        source: 'ADMIN_API',
        expectedTimesRenewed,
      });
      res.json({ ok: true, data: renewed });
    } catch (e) {
      if (e?.code === 'SUBSCRIPTION_RENEWAL_CONFLICT') {
        return res.status(409).json({ ok: false, error: e.message });
      }
      console.error('[ADMIN]', e); res.status(500).json({ ok: false, error: 'Lỗi máy chủ nội bộ.' });
    }
  });

  app.post('/api/bot/admin/subscriptions/:id/progress', requireAdminRole, (req, res) => {
    try {
      const updated = subService.setSubscriptionFulfilledMonths(
        Number(req.params.id),
        Number(req.body.fulfilledMonths),
        { source: 'ADMIN_API', note: req.body.note || null },
      );
      if (!updated) return res.status(404).json({ ok: false, error: 'Không tìm thấy hồ sơ.' });
      res.json({ ok: true, data: { ...updated, ...subService.getSubscriptionProgress(updated) } });
    } catch (e) {
      res.status(400).json({ ok: false, error: e.message });
    }
  });

  app.get('/api/bot/admin/subscriptions/:id/history', requireAdminRole, (req, res) => {
    const existing = subService.getSubscriptionById(Number(req.params.id));
    if (!existing) return res.status(404).json({ ok: false, error: 'Không tìm thấy hồ sơ.' });
    return res.json({ ok: true, data: subService.getSubscriptionHistory(existing.id) });
  });

  app.post('/api/bot/admin/subscriptions/:id/disconnect', requireAdminRole, (req, res) => {
    const existing = subService.getSubscriptionById(Number(req.params.id));
    if (!existing) return res.status(404).json({ ok: false, error: 'Không tìm thấy hồ sơ.' });
    if (subService.getSubscriptionProgress(existing).nextAction !== 'DISCONNECT') {
      return res.status(409).json({ ok: false, error: 'Hồ sơ chưa được cấp đủ số tháng.' });
    }
    const updated = subService.markDisconnected(existing.id, { source: 'ADMIN_API', note: req.body.note || null });
    return res.json({ ok: true, data: updated });
  });

  app.delete('/api/bot/admin/subscriptions/:id', requireAdminRole, (req, res) => {
    try {
      const { id } = req.params;
      subService.deleteSubscription(Number(id), { actorId: req.user.id, source: 'ADMIN_API' });
      res.json({ ok: true, message: 'Đã đưa bản ghi khỏi danh sách gia hạn.' });
    } catch (e) {
      console.error('[ADMIN]', e); res.status(500).json({ ok: false, error: 'Lỗi máy chủ nội bộ.' });
    }
  });

  // ==== 12.1 SPOTIFY FAMILY CONTROL CENTER ====
  app.get('/api/bot/admin/spotify-families', requireAdminRole, (req, res) => {
    try {
      const base = listSpotifyFamilies({
        guildId: config.guildId || null,
        status: req.query.status || null,
        query: req.query.q || null,
        includeSecrets: true,
      });
      const families = base.map((family) => getSpotifyFamily(family.id, { includeSecrets: true }));
      res.json({
        ok: true,
        data: {
          families,
          stats: getSpotifyFamilyStats(config.guildId || null),
        },
      });
    } catch (error) {
      sendSpotifyFamilyError(res, error);
    }
  });

  app.get('/api/bot/admin/spotify-families/:id', requireAdminRole, (req, res) => {
    try {
      const family = getSpotifyFamily(req.params.id, { includeSecrets: true });
      if (!spotifyFamilyBelongsToStore(family)) {
        return res.status(404).json({ ok: false, error: 'Không tìm thấy Spotify Family.' });
      }
      return res.json({ ok: true, data: family });
    } catch (error) {
      return sendSpotifyFamilyError(res, error);
    }
  });

  app.post('/api/bot/admin/spotify-families', requireAdminRole, (req, res) => {
    try {
      const family = createSpotifyFamily({ ...req.body, guildId: config.guildId || 'WEB' });
      return res.status(201).json({ ok: true, data: family });
    } catch (error) {
      return sendSpotifyFamilyError(res, error);
    }
  });

  app.put('/api/bot/admin/spotify-families/:id', requireAdminRole, (req, res) => {
    try {
      const existing = getSpotifyFamily(req.params.id, { includeSecrets: false });
      if (!spotifyFamilyBelongsToStore(existing)) {
        return res.status(404).json({ ok: false, error: 'Không tìm thấy Spotify Family.' });
      }
      const family = updateSpotifyFamily(req.params.id, req.body || {});
      return res.json({ ok: true, data: family });
    } catch (error) {
      return sendSpotifyFamilyError(res, error);
    }
  });

  app.delete('/api/bot/admin/spotify-families/:id', requireAdminRole, (req, res) => {
    try {
      const existing = getSpotifyFamily(req.params.id, { includeSecrets: false });
      if (!spotifyFamilyBelongsToStore(existing)) {
        return res.status(404).json({ ok: false, error: 'Không tìm thấy Spotify Family.' });
      }
      deleteSpotifyFamily(req.params.id);
      return res.json({ ok: true, message: `Đã xóa ${existing.name}.` });
    } catch (error) {
      return sendSpotifyFamilyError(res, error);
    }
  });

  app.post('/api/bot/admin/spotify-families/:id/renew', requireAdminRole, (req, res) => {
    try {
      const existing = getSpotifyFamily(req.params.id, { includeSecrets: false });
      if (!spotifyFamilyBelongsToStore(existing)) {
        return res.status(404).json({ ok: false, error: 'Không tìm thấy Spotify Family.' });
      }
      const family = markSpotifyFamilyRenewed(req.params.id);
      return res.json({ ok: true, data: family });
    } catch (error) {
      return sendSpotifyFamilyError(res, error);
    }
  });

  app.post('/api/bot/admin/spotify-families/:id/snooze', requireAdminRole, (req, res) => {
    try {
      const existing = getSpotifyFamily(req.params.id, { includeSecrets: false });
      if (!spotifyFamilyBelongsToStore(existing)) {
        return res.status(404).json({ ok: false, error: 'Không tìm thấy Spotify Family.' });
      }
      const family = snoozeSpotifyFamilyReminder(req.params.id, req.body?.hours || 24);
      return res.json({ ok: true, data: family });
    } catch (error) {
      return sendSpotifyFamilyError(res, error);
    }
  });

  app.post('/api/bot/admin/spotify-families/:id/members', requireAdminRole, (req, res) => {
    try {
      const existing = getSpotifyFamily(req.params.id, { includeSecrets: false });
      if (!spotifyFamilyBelongsToStore(existing)) {
        return res.status(404).json({ ok: false, error: 'Không tìm thấy Spotify Family.' });
      }
      const member = createSpotifyFamilyMember(req.params.id, req.body || {});
      return res.status(201).json({
        ok: true,
        data: { member, family: getSpotifyFamily(req.params.id, { includeSecrets: true }) },
      });
    } catch (error) {
      return sendSpotifyFamilyError(res, error);
    }
  });

  app.put('/api/bot/admin/spotify-families/:id/members/:memberId', requireAdminRole, (req, res) => {
    try {
      const existing = getSpotifyFamily(req.params.id, { includeSecrets: false });
      if (!spotifyFamilyBelongsToStore(existing)) {
        return res.status(404).json({ ok: false, error: 'Không tìm thấy Spotify Family.' });
      }
      const member = updateSpotifyFamilyMember(req.params.id, req.params.memberId, req.body || {});
      if (!member) return res.status(404).json({ ok: false, error: 'Không tìm thấy thành viên.' });
      return res.json({
        ok: true,
        data: { member, family: getSpotifyFamily(req.params.id, { includeSecrets: true }) },
      });
    } catch (error) {
      return sendSpotifyFamilyError(res, error);
    }
  });

  app.delete('/api/bot/admin/spotify-families/:id/members/:memberId', requireAdminRole, (req, res) => {
    try {
      const existing = getSpotifyFamily(req.params.id, { includeSecrets: false });
      if (!spotifyFamilyBelongsToStore(existing)) {
        return res.status(404).json({ ok: false, error: 'Không tìm thấy Spotify Family.' });
      }
      const deleted = deleteSpotifyFamilyMember(req.params.id, req.params.memberId);
      if (!deleted) return res.status(404).json({ ok: false, error: 'Không tìm thấy thành viên.' });
      return res.json({
        ok: true,
        data: { family: getSpotifyFamily(req.params.id, { includeSecrets: true }) },
      });
    } catch (error) {
      return sendSpotifyFamilyError(res, error);
    }
  });

  // ==== 12.2 YOUTUBE RENEWAL CONTROL CENTER ====
  app.get('/api/bot/admin/youtube-renewals', requireAdminRole, (req, res) => {
    try {
      return res.json({
        ok: true,
        data: {
          sources: listYoutubeSources({ guildId: config.guildId || null, includeSecrets: true }),
          memberships: listYoutubeMemberships({
            guildId: config.guildId || null,
            sourceId: req.query.source_id || null,
            status: req.query.status || null,
            query: req.query.q || null,
            includeSecrets: true,
          }),
          stats: getYoutubeRenewalStats(config.guildId || null),
        },
      });
    } catch (error) {
      return sendYoutubeRenewalError(res, error);
    }
  });

  app.get('/api/bot/admin/youtube-renewals/sources', requireAdminRole, (req, res) => {
    try {
      return res.json({ ok: true, data: listYoutubeSources({ guildId: config.guildId || null, includeSecrets: true }) });
    } catch (error) {
      return sendYoutubeRenewalError(res, error);
    }
  });

  app.post('/api/bot/admin/youtube-renewals/sources', requireAdminRole, (req, res) => {
    try {
      const source = createYoutubeSource({ ...req.body, guildId: config.guildId || 'WEB' });
      return res.status(201).json({ ok: true, data: source });
    } catch (error) {
      return sendYoutubeRenewalError(res, error);
    }
  });

  app.put('/api/bot/admin/youtube-renewals/sources/:id', requireAdminRole, (req, res) => {
    try {
      const existing = getYoutubeSource(req.params.id, { includeSecrets: false });
      if (!youtubeRecordBelongsToStore(existing)) return res.status(404).json({ ok: false, error: 'Không tìm thấy nguồn YouTube.' });
      return res.json({ ok: true, data: updateYoutubeSource(req.params.id, req.body || {}) });
    } catch (error) {
      return sendYoutubeRenewalError(res, error);
    }
  });

  app.delete('/api/bot/admin/youtube-renewals/sources/:id', requireAdminRole, (req, res) => {
    try {
      const existing = getYoutubeSource(req.params.id, { includeSecrets: false });
      if (!youtubeRecordBelongsToStore(existing)) return res.status(404).json({ ok: false, error: 'Không tìm thấy nguồn YouTube.' });
      deleteYoutubeSource(req.params.id);
      return res.json({ ok: true, message: `Đã xóa nguồn ${existing.name}.` });
    } catch (error) {
      return sendYoutubeRenewalError(res, error);
    }
  });

  app.get('/api/bot/admin/youtube-renewals/:id', requireAdminRole, (req, res) => {
    try {
      const membership = getYoutubeMembership(req.params.id, { includeSecrets: true, includeHistory: true });
      if (!youtubeRecordBelongsToStore(membership)) return res.status(404).json({ ok: false, error: 'Không tìm thấy hồ sơ YouTube.' });
      return res.json({ ok: true, data: membership });
    } catch (error) {
      return sendYoutubeRenewalError(res, error);
    }
  });

  app.post('/api/bot/admin/youtube-renewals', requireAdminRole, (req, res) => {
    try {
      const membership = createYoutubeMembership({
        ...req.body,
        guildId: config.guildId || 'WEB',
        actorId: req.header('x-discord-id') || req.header('x-user-id') || 'WEB_ADMIN',
      });
      return res.status(201).json({ ok: true, data: membership });
    } catch (error) {
      return sendYoutubeRenewalError(res, error);
    }
  });

  app.put('/api/bot/admin/youtube-renewals/:id', requireAdminRole, (req, res) => {
    try {
      const existing = getYoutubeMembership(req.params.id, { includeSecrets: false, includeHistory: false });
      if (!youtubeRecordBelongsToStore(existing)) return res.status(404).json({ ok: false, error: 'Không tìm thấy hồ sơ YouTube.' });
      const membership = updateYoutubeMembership(req.params.id, {
        ...req.body,
        actorId: req.header('x-discord-id') || req.header('x-user-id') || 'WEB_ADMIN',
      });
      return res.json({ ok: true, data: membership });
    } catch (error) {
      return sendYoutubeRenewalError(res, error);
    }
  });

  app.delete('/api/bot/admin/youtube-renewals/:id', requireAdminRole, (req, res) => {
    try {
      const existing = getYoutubeMembership(req.params.id, { includeSecrets: false, includeHistory: false });
      if (!youtubeRecordBelongsToStore(existing)) return res.status(404).json({ ok: false, error: 'Không tìm thấy hồ sơ YouTube.' });
      deleteYoutubeMembership(req.params.id);
      return res.json({ ok: true, message: `Đã xóa hồ sơ #${existing.id}.` });
    } catch (error) {
      return sendYoutubeRenewalError(res, error);
    }
  });

  app.get('/api/bot/admin/youtube-renewals/:id/history', requireAdminRole, (req, res) => {
    try {
      const existing = getYoutubeMembership(req.params.id, { includeSecrets: false, includeHistory: false });
      if (!youtubeRecordBelongsToStore(existing)) return res.status(404).json({ ok: false, error: 'Không tìm thấy hồ sơ YouTube.' });
      return res.json({ ok: true, data: getYoutubeRenewalHistory(existing.id) });
    } catch (error) {
      return sendYoutubeRenewalError(res, error);
    }
  });

  app.post('/api/bot/admin/youtube-renewals/:id/pay', requireAdminRole, (req, res) => {
    try {
      const existing = getYoutubeMembership(req.params.id, { includeSecrets: false, includeHistory: false });
      if (!youtubeRecordBelongsToStore(existing)) return res.status(404).json({ ok: false, error: 'Không tìm thấy hồ sơ YouTube.' });
      const membership = markYoutubeCyclePaid(req.params.id, {
        ...(req.body || {}),
        actorId: req.header('x-discord-id') || req.header('x-user-id') || 'WEB_ADMIN',
      });
      return res.json({ ok: true, data: membership });
    } catch (error) {
      return sendYoutubeRenewalError(res, error);
    }
  });

  app.post('/api/bot/admin/youtube-renewals/:id/snooze', requireAdminRole, (req, res) => {
    try {
      const existing = getYoutubeMembership(req.params.id, { includeSecrets: false, includeHistory: false });
      if (!youtubeRecordBelongsToStore(existing)) return res.status(404).json({ ok: false, error: 'Không tìm thấy hồ sơ YouTube.' });
      return res.json({ ok: true, data: snoozeYoutubeReminder(req.params.id, req.body?.hours || 24) });
    } catch (error) {
      return sendYoutubeRenewalError(res, error);
    }
  });

  // ==== 12.7 CENAR MUSIC CONTROL CENTER ====
  app.get('/api/bot/admin/music', requireAdminRole, async (req, res) => {
    try {
      const client = req.app.locals.discordClient;
      const guild = client?.guilds.cache.get(config.guildId)
        || await client?.guilds.fetch(config.guildId).catch(() => null);
      if (!guild) return res.status(503).json({ ok: false, error: 'Bot chưa kết nối tới máy chủ Discord.' });
      return res.json({
        ok: true,
        data: {
          ...getMusicState(guild.id),
          voiceChannels: listMusicVoiceChannels(guild),
        },
      });
    } catch (error) {
      console.error('[ADMIN-MUSIC]', error);
      return res.status(500).json({ ok: false, error: 'Không thể đọc trạng thái Cenar Music.' });
    }
  });

  app.post('/api/bot/admin/music/play', requireAdminRole, async (req, res) => {
    try {
      const client = req.app.locals.discordClient;
      const guild = client?.guilds.cache.get(config.guildId)
        || await client?.guilds.fetch(config.guildId).catch(() => null);
      if (!guild) return res.status(503).json({ ok: false, error: 'Bot chưa kết nối tới máy chủ Discord.' });
      const voiceChannelId = sanitizeString(req.body?.voiceChannelId, 30);
      const voiceChannel = await guild.channels.fetch(voiceChannelId).catch(() => null);
      if (!voiceChannel?.isVoiceBased()) {
        return res.status(400).json({ ok: false, error: 'Phòng thoại đã chọn không hợp lệ.' });
      }
      const discordId = sanitizeString(req.header('x-discord-id'), 30);
      const requestedBy = /^\d{15,22}$/.test(discordId)
        ? await client.users.fetch(discordId).catch(() => null)
        : null;
      const result = await playYoutube({
        guild,
        voiceChannel,
        url: req.body?.url,
        requestedBy,
        requestedByLabel: requestedBy?.username || `Web ${req.adminRole}`,
      });
      return res.json({ ok: true, data: result });
    } catch (error) {
      console.error('[ADMIN-MUSIC-PLAY]', error);
      const message = String(error?.message || 'Không thể phát link YouTube.');
      return res.status(/link|youtube|phòng thoại|quyền|hàng đợi/i.test(message) ? 400 : 503).json({ ok: false, error: message });
    }
  });

  app.post('/api/bot/admin/music/control', requireAdminRole, async (req, res) => {
    try {
      const action = sanitizeString(req.body?.action, 30).toLowerCase();
      if (!['toggle', 'pause', 'resume', 'skip', 'stop', 'disconnect', 'shuffle', 'loop', 'volume', 'remove', 'sound'].includes(action)) {
        return res.status(400).json({ ok: false, error: 'Thao tác điều khiển không hợp lệ.' });
      }
      const value = action === 'remove' ? req.body?.index : req.body?.value;
      const state = await controlMusic(config.guildId, action, value);
      return res.json({ ok: true, data: state });
    } catch (error) {
      console.error('[ADMIN-MUSIC-CONTROL]', error);
      return res.status(400).json({ ok: false, error: String(error?.message || 'Không thể điều khiển Cenar Music.') });
    }
  });

  app.put('/api/bot/admin/music/settings', requireAdminRole, async (req, res) => {
    try {
      if (req.adminRole !== 'admin') {
        return res.status(403).json({ ok: false, error: 'Chỉ Admin được thay đổi cấu hình Music.' });
      }
      const client = req.app.locals.discordClient;
      const guild = client?.guilds.cache.get(config.guildId)
        || await client?.guilds.fetch(config.guildId).catch(() => null);
      if (!guild) return res.status(503).json({ ok: false, error: 'Bot chưa kết nối tới máy chủ Discord.' });
      const defaultVoiceChannelId = req.body?.defaultVoiceChannelId == null
        ? undefined
        : sanitizeString(req.body.defaultVoiceChannelId, 30);
      if (defaultVoiceChannelId) {
        const channel = await guild.channels.fetch(defaultVoiceChannelId).catch(() => null);
        if (!channel?.isVoiceBased()) return res.status(400).json({ ok: false, error: 'Phòng thoại mặc định không hợp lệ.' });
      }
      const settings = updateMusicSettings(guild.id, {
        defaultVolume: req.body?.defaultVolume,
        defaultVoiceChannelId,
        djRoleId: req.body?.djRoleId,
        allowMemberControl: req.body?.allowMemberControl,
        maxQueueSize: req.body?.maxQueueSize,
      });
      return res.json({ ok: true, data: settings });
    } catch (error) {
      console.error('[ADMIN-MUSIC-SETTINGS]', error);
      return res.status(400).json({ ok: false, error: String(error?.message || 'Không thể lưu cấu hình Music.') });
    }
  });

  // ==== QUEST ASSIST — hàng đợi duyệt thủ công, tiến độ đồng bộ web + bot ====
  app.get('/api/bot/admin/quest-service', requireAdminRole, (req, res) => {
    try {
      return res.json({
        ok: true,
        data: {
          requests: listQuestRequests({
            status: sanitizeString(req.query?.status, 30),
            query: sanitizeString(req.query?.q, 100),
            limit: sanitizePositiveInt(req.query?.limit, 100),
          }),
          plans: listQuestPlans({ includeInactive: true }),
          stats: getQuestStats(),
        },
      });
    } catch (error) {
      console.error('[ADMIN-QUEST-SERVICE]', error);
      return res.status(400).json({ ok: false, error: String(error?.message || 'Không thể tải hàng đợi Quest.') });
    }
  });

  app.get('/api/bot/admin/quest-service/:id', requireAdminRole, (req, res) => {
    try {
      const request = getQuestRequest(req.params.id);
      if (!request) return res.status(404).json({ ok: false, error: 'Không tìm thấy yêu cầu Quest.' });
      return res.json({ ok: true, data: request });
    } catch (error) {
      console.error('[ADMIN-QUEST-SERVICE]', error);
      return res.status(400).json({ ok: false, error: String(error?.message || 'Không thể tải yêu cầu Quest.') });
    }
  });

  app.post('/api/bot/admin/quest-service/:id/action', requireAdminRole, async (req, res) => {
    try {
      const action = sanitizeString(req.body?.action, 30).toLowerCase();
      const actorId = sanitizeString(req.header('x-discord-id') || req.header('x-user-id') || 'WEB_ADMIN', 128);
      const request = action === 'progress'
        ? updateQuestProgress(req.params.id, {
            progressPercent: req.body?.progressPercent,
            currentStep: req.body?.currentStep,
            detail: req.body?.detail,
          }, actorId)
        : updateQuestRequestStatus(req.params.id, {
            status: {
              approve: 'APPROVED',
              start: 'IN_PROGRESS',
              waiting_customer: 'WAITING_CUSTOMER',
              complete: 'COMPLETED',
              reject: 'REJECTED',
            }[action],
            progressPercent: req.body?.progressPercent,
            currentStep: req.body?.currentStep,
            detail: req.body?.detail,
            rejectionReason: req.body?.reason,
          }, actorId);

      const client = req.app.locals.discordClient;
      const user = /^\d{15,22}$/.test(request.discordId)
        ? await client?.users.fetch(request.discordId).catch(() => null)
        : null;
      if (user) {
        const statusLabels = {
          PENDING_REVIEW: 'Đang chờ duyệt',
          APPROVED: 'Đã duyệt',
          IN_PROGRESS: 'Đang tiến hành',
          WAITING_CUSTOMER: 'Cần bổ sung thông tin',
          COMPLETED: 'Đã hoàn tất',
          REJECTED: 'Không thể tiếp nhận',
        };
        await user.send({
          content: [
            `${createEmojiResolver(config.guildId)('icon_target')} **Cenar Quest · ${request.requestCode}**`,
            `Trạng thái: **${statusLabels[request.status] || request.status}** · Tiến độ **${request.progressPercent}%**`,
            `Bước hiện tại: ${request.currentStep}`,
            request.rejectionReason ? `Lý do: ${request.rejectionReason}` : '',
            `Theo dõi chi tiết: ${String(config.storeWebsiteUrl || 'https://cenarstore.xyz').replace(/\/$/, '')}/quest`,
            '-# Cenar không yêu cầu token hoặc mật khẩu Discord.',
          ].filter(Boolean).join('\n'),
        }).catch(() => null);
      }

      return res.json({ ok: true, data: request });
    } catch (error) {
      console.error('[ADMIN-QUEST-SERVICE]', error);
      const message = String(error?.message || 'Không thể cập nhật yêu cầu Quest.');
      return res.status(/không tìm thấy|không hợp lệ|vui lòng|đã kết thúc|chỉ yêu cầu/i.test(message) ? 400 : 500).json({ ok: false, error: message });
    }
  });

  // ==== 13. AI KNOWLEDGE ====
  app.get('/api/bot/admin/ai-knowledge', requireAdminRole, (req, res) => {
    try {
      const content = getAiKnowledge('WEB');
      res.json({ ok: true, data: { content } });
    } catch (e) {
      console.error('[ADMIN]', e); res.status(500).json({ ok: false, error: 'Lỗi máy chủ nội bộ.' });
    }
  });

  app.post('/api/bot/admin/ai-knowledge', requireAdminRole, (req, res) => {
    try {
      const { content } = req.body;
      const updatedBy = req.header('x-user-id') || 'admin';
      const success = updateAiKnowledge('WEB', content || '', updatedBy);
      if (success) {
        res.json({ ok: true, message: 'Cập nhật tài liệu huấn luyện AI thành công!' });
      } else {
        res.status(500).json({ ok: false, error: 'Không thể cập nhật tài liệu huấn luyện AI' });
      }
    } catch (e) {
      console.error('[ADMIN]', e); res.status(500).json({ ok: false, error: 'Lỗi máy chủ nội bộ.' });
    }
  });
}
