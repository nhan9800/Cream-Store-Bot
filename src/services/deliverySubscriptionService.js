import { SPOTIFY_PRODUCTS, isSpotifyFamilyPlan, isSpotifyIndividual } from '../config/spotifyIndividual.js';
import { annualNitroPlan, classifyProduct } from '../utils/serviceDetection.js';
import { db } from '../database/db.js';
import { decrypt } from '../utils/crypto.js';
import { upsertSubscriptionFromDelivery } from './subscriptionService.js';

function positiveMonths(value, fallback = 1) {
  const parsed = Number.parseInt(String(value ?? fallback), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/**
 * Thời điểm bắt đầu quyền lợi phải bám theo lúc khách thực sự nhận dịch vụ.
 * created_at chỉ là phương án cuối cho dữ liệu cũ chưa có mốc giao/hoàn tất.
 */
export function resolveDeliveryServiceStartAt(order, fallback = new Date().toISOString()) {
  return order?.delivered_at
    || order?.completed_at
    || order?.paid_at
    || order?.created_at
    || fallback;
}

export function detectDeliverySubscriptionService(order) {
  const { serviceFamily } = classifyProduct(order?.product_name, order?.service_type);
  if (serviceFamily === 'SPOTIFY' && isSpotifyIndividual(order.product_name)) return 'spotify';
  return { NETFLIX: 'netflix', SPOTIFY: 'spotify_family', YOUTUBE: 'youtube', NITRO: 'nitro' }[serviceFamily] ?? null;
}

export function buildDeliverySubscriptionInput({
  order,
  gmailEmail,
  gmailPassword,
  profile = null,
  customerDiscordName = null,
  progressStatus = 'VERIFIED',
  progressReviewNote = null,
}) {
  const serviceType = detectDeliverySubscriptionService(order);
  if (!serviceType) return null;
  if (Number(order?.duration_days || 0) > 0) {
    // Đơn theo ngày dùng expiry_at + hệ thống nhắc hết hạn của orders.
    // Không ép vào subscription tháng vì sẽ làm sai hạn thành 1 tháng.
    return null;
  }
  if (Number(order?.duration_months) === 0) {
    // Đơn vĩnh viễn không có chu kỳ gia hạn và không được tạo hạn 1 tháng giả.
    return null;
  }
  const emailOnly = serviceType === 'spotify_family' && isSpotifyFamilyPlan(order);
  if (emailOnly && !String(gmailEmail || '').trim()) throw new Error('Cần email tài khoản Spotify.');
  if (!emailOnly && (!String(gmailEmail || '').trim() || !String(gmailPassword || '').trim())) {
    throw new Error('Đơn dịch vụ gia hạn cần đủ Gmail và mật khẩu để đồng bộ lên website.');
  }

  const totalDurationMonths = positiveMonths(order.duration_months, 1);
  let renewalMode = 'one_time';
  let renewalCycleMonths = 0;

  const annual = serviceType === 'nitro' && annualNitroPlan(order.product_name, totalDurationMonths);
  if (annual === 'review') progressStatus = 'NEEDS_REVIEW';
  if (emailOnly) {
    renewalMode = 'full_paid';
  } else if (totalDurationMonths > 1 && annual !== 'once') {
    renewalMode = 'auto_cycle';
    renewalCycleMonths = serviceType === 'nitro' ? Math.min(2, totalDurationMonths) : 1;
  }

  return {
    guildId: order.guild_id,
    serviceType,
    renewalMode,
    gmailEmail: String(gmailEmail).trim(),
    // subscription_accounts.gmail_password is NOT NULL. Leave it empty for Family.
    gmailPassword: emailOnly ? '' : String(gmailPassword),
    customerId: order.customer_id || null,
    customerDiscordName: customerDiscordName || null,
    relatedOrderCode: order.order_code,
    purchaseDate: resolveDeliveryServiceStartAt(order),
    totalDurationMonths,
    renewalCycleMonths,
    spotifyFamilyName: serviceType === 'spotify_family' ? (profile || null) : null,
    spotifySlotsUsed: 0,
    note: serviceType === 'netflix' && profile ? `Profile: ${profile}` : null,
    source: 'DELIVERY',
    progressStatus,
    progressReviewNote,
  };
}

export function syncDeliverySubscription(input) {
  const subscription = buildDeliverySubscriptionInput(input);
  return subscription ? upsertSubscriptionFromDelivery(subscription) : null;
}

export function backfillRecentDeliverySubscriptions({ lookbackDays = 3650 } = {}) {
  const safeDays = Math.min(3650, Math.max(1, Number.parseInt(String(lookbackDays), 10) || 3650));
  const candidates = db.prepare(`
    SELECT orders.*
    FROM orders
    LEFT JOIN subscription_accounts
      ON subscription_accounts.related_order_code = orders.order_code
    WHERE orders.delivered_at IS NOT NULL
      AND orders.status NOT IN ('CANCELLED', 'REFUNDED', 'FAILED')
      AND orders.payment_status IN ('PAID', 'FREE')
      AND orders.credential_email IS NOT NULL
      AND (orders.credential_password IS NOT NULL
        OR EXISTS (SELECT 1 FROM json_each(?) AS plan
          WHERE orders.duration_months = json_extract(plan.value, '$.duration_months')
            AND orders.product_name LIKE '%' || json_extract(plan.value, '$.name')))
      AND datetime(orders.delivered_at) >= datetime('now', ?)
      AND subscription_accounts.id IS NULL
    ORDER BY orders.delivered_at ASC
  `).all(JSON.stringify(SPOTIFY_PRODUCTS), `-${safeDays} days`);

  let created = 0;
  let skipped = 0;
  const failed = [];
  for (const order of candidates) {
    try {
      // The staff board reconciles unlinked annual orders without reading credentials
      // or assigning a first cycle to historical deliveries on startup.
      if (annualNitroPlan(order.product_name, order.duration_months)) { skipped++; continue; }
      const deliveredAt = new Date(order.delivered_at);
      const ageDays = Number.isFinite(deliveredAt.getTime())
        ? Math.floor((Date.now() - deliveredAt.getTime()) / (24 * 60 * 60 * 1000))
        : 0;
      const needsReview = ageDays > 31;
      const result = syncDeliverySubscription({
        order,
        gmailEmail: decrypt(order.credential_email),
        gmailPassword: decrypt(order.credential_password),
        profile: order.credential_profile ? decrypt(order.credential_profile) : null,
        customerDiscordName: null,
        progressStatus: needsReview ? 'NEEDS_REVIEW' : 'VERIFIED',
        progressReviewNote: needsReview
          ? 'Đơn cũ được nhập tự động; Admin cần xác nhận số tháng đã cấp.'
          : null,
      });
      if (result) created += 1;
      else skipped += 1;
    } catch (error) {
      failed.push({ orderCode: order.order_code, error: error.message });
    }
  }

  return { scanned: candidates.length, created, skipped, failed };
}
