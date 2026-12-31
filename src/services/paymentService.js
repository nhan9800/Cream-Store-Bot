import { releasedExtension } from './bookingPaymentEvidence.js';
import crypto from 'node:crypto';
import { AttachmentBuilder, EmbedBuilder, ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, SeparatorSpacingSize, ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, MessageFlags } from 'discord.js';
import QRCode from 'qrcode';
import { assertPaymentConfig, config, getPayOSCancelUrl, getPayOSReturnUrl, getWebhookUrl } from '../config.js';
import { bookingCallbackUrl, isBookingPayosCode } from '../utils/bookingPayos.js';
import {
  getLatestOrderByTicketChannel,
  getOrderByCode,
  getOrderByPayOSCode,
  getOrderByPaymentCode,
  recordOrderPayment,
  savePaymentLinkData,
  savePaymentMessage,
  setOrderStatus,
  resetPaymentLinkForRegen,
  OrderPaymentError,
} from './orderService.js';
import { findOrderByIncomingPaymentCode, syncPaymentCodeIfPossible } from './paymentOrderMatcher.js';
import { canCancelUnpaidOrder } from './orderStateMachine.js';
import { getTopupByPayOSCode, finalizeTopup } from './walletService.js';
import { syncCustomerRolesNow } from './customerRoleSyncService.js';
import { emitStaffLog } from './staffLogService.js';
import { sendPaymentConfirmedFlow, updateOrderLogMessage } from './notificationService.js';
import { promiseFor } from './orderDueDates.js';
import {
  buildPaymentQrV2,
} from '../utils/embeds.js';
import { formatCurrency } from '../utils/formatters.js';
import { createEmojiResolver } from '../utils/emojiHelper.js';
import { buildLegacyFeatureCard } from '../utils/featureCard.js';
import { deliverPaidOrder } from './autoDeliveryService.js';
import { db } from '../database/db.js';
import { startSupplierPaymentEffects } from './supplierAutobuyPaymentNoticeService.js';
import { getPayOSReceivedAmount } from '../utils/payosReceipt.js';
import { createBookingLedger, getBookingInvoiceForOrder, isBookingPayOSReceipt } from './bookingLedgerService.js';
import { createBookingReceiptService } from './bookingReceiptService.js';
import { bookingPortal } from './bookingStoreSetupService.js';
import { buildBookingReceiptCard } from '../utils/bookingReceiptViews.js';
import { sendPaymentWithUploadFallback } from '../utils/paymentUploadFallback.js';
import { withOrderPaymentLock } from '../utils/orderPaymentLock.js';
import { isTelegramCustomer } from '../utils/telegramCustomer.js';
import { repriceUnpaidOrder, recordRetiredQrReceipt } from './paymentRepriceService.js';

export { getPayOSReceivedAmount };

const PAYOS_API_BASE = 'https://api-merchant.payos.vn';
const PAYMENT_CONFIRMATION_ACTIONS = [
  'PAYMENT_CONFIRMED_PENDING_DELIVERY',
  'PAYMENT_CONFIRMED_RECOVERED',
  'PAYMENT_RECEIVED_AFTER_CANCEL',
  'PAYMENT_CONFIRMED_MANUAL',
  'ORDER_DELIVERED',
];

function hasPaymentConfirmationLog(orderCode) {
  const placeholders = PAYMENT_CONFIRMATION_ACTIONS.map(() => '?').join(',');
  return Boolean(db.prepare(`SELECT 1 FROM staff_logs
    WHERE related_order_code = ? AND action IN (${placeholders}) LIMIT 1`)
    .get(orderCode, ...PAYMENT_CONFIRMATION_ACTIONS));
}

function createHmacHex(secret, data) {
  return crypto.createHmac('sha256', secret).update(data).digest('hex');
}

function truncateText(input, maxLength) {
  const value = String(input ?? '').trim();
  if (!value) return '';
  if (value.length <= maxLength) return value;
  return value.slice(0, maxLength);
}

function buildPayOSSignature({ amount, cancelUrl, description, orderCode, returnUrl }) {
  const data = `amount=${amount}&cancelUrl=${cancelUrl}&description=${description}&orderCode=${orderCode}&returnUrl=${returnUrl}`;
  return createHmacHex(config.payosChecksumKey, data);
}

function sortObjDataByKey(object) {
  return Object.keys(object)
    .sort()
    .reduce((acc, key) => {
      acc[key] = object[key];
      return acc;
    }, {});
}

function convertObjToQueryStr(object) {
  return Object.keys(object)
    .filter((key) => object[key] !== undefined)
    .map((key) => {
      let value = object[key];
      if (value && Array.isArray(value)) {
        value = JSON.stringify(value.map((item) => sortObjDataByKey(item)));
      }
      if ([null, undefined, 'undefined', 'null'].includes(value)) {
        value = '';
      }
      return `${key}=${value}`;
    })
    .join('&');
}

export function verifyPayOSWebhookSignature(data, signature) {
  if (!config.payosChecksumKey || !signature || !data) {
    console.warn('[PAYOS-SIGNATURE] Thiếu checksum key, signature hoặc data:', {
      hasChecksumKey: !!config.payosChecksumKey,
      hasSignature: !!signature,
      hasData: !!data
    });
    return false;
  }
  const sortedData = sortObjDataByKey(data);
  const queryString = convertObjToQueryStr(sortedData);
  const expected = createHmacHex(config.payosChecksumKey, queryString);
  const normalizedSignature = String(signature).trim().toLowerCase();
  const isValidHex = /^[a-f0-9]{64}$/.test(normalizedSignature);
  const matched = isValidHex && crypto.timingSafeEqual(
    Buffer.from(expected, 'hex'),
    Buffer.from(normalizedSignature, 'hex'),
  );
  if (!matched) {
    console.error('[PAYOS-SIGNATURE] Sai chữ ký PayOS!', {
      signatureFormatValid: isValidHex,
    });
  }
  return matched;
}

function buildPayOSRequestPayload(order, bookingDeadline) {
  const dedicated = isBookingPayosCode(order.payosOrderCode ?? order.payos_order_code);
  const returnUrl = dedicated ? bookingCallbackUrl(getPayOSReturnUrl()) : getPayOSReturnUrl();
  const cancelUrl = dedicated ? bookingCallbackUrl(getPayOSCancelUrl()) : getPayOSCancelUrl();
  if (!returnUrl || !cancelUrl) {
    throw new Error('Thiếu PUBLIC_BASE_URL hoặc PAYOS_RETURN_PATH / PAYOS_CANCEL_PATH trong .env.');
  }

  const order_code = order.orderCode ?? order.order_code;
  const payos_order_code = order.payosOrderCode ?? order.payos_order_code;
  const total_amount = order.totalAmount ?? order.total_amount;
  const payment_code = order.paymentCode ?? order.payment_code;
  const product_name = order.productName ?? order.product_name;

  const description = truncateText(payment_code ?? order_code, 25);
  const amount = Number(total_amount);
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error(`Đơn ${order_code} có số tiền không hợp lệ (${total_amount}). Không thể tạo QR PayOS.`);
  }
  const orderCode = Number(payos_order_code ?? String(order_code ?? '').replace(/^[A-Z]+_/, ''));
  if (!Number.isFinite(orderCode) || orderCode <= 0) {
    throw new Error(`Đơn ${order_code} chưa có payos_order_code hợp lệ để tạo checkout PayOS.`);
  }
  const normalExpiry = Math.floor(Date.now() / 1000) + (Math.max(1, config.payosExpireMinutes) * 60);
  const expiredAt = bookingDeadline ? Math.min(normalExpiry, Math.floor(bookingDeadline / 1000)) : normalExpiry;

  return {
    orderCode,
    amount,
    description,
    items: [
      {
        name: truncateText(product_name, 25) || 'Don hang Cenar Store',
        quantity: 1,
        price: amount,
      },
    ],
    cancelUrl,
    returnUrl,
    expiredAt,
    signature: buildPayOSSignature({ amount, cancelUrl, description, orderCode, returnUrl }),
  };
}

async function callPayOSApi(method, path, body = undefined) {
  const controller = new AbortController();
  const deadline = setTimeout(() => controller.abort(), 12_000);
  try {
    const response = await fetch(`${PAYOS_API_BASE}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        'x-client-id': config.payosClientId,
        'x-api-key': config.payosApiKey,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    });

    const payload = await response.json().catch(() => null);
    // An aborted body is an uncertain result, never an empty successful reply.
    controller.signal.throwIfAborted();
    if (!response.ok || payload?.code && payload.code !== '00') {
      throw new Error(payload?.desc || `PayOS API trả về HTTP ${response.status}`);
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new Error('PayOS trả về dữ liệu không hợp lệ. Vui lòng thử lại.');
    }

    return payload.data ?? payload;
  } finally {
    clearTimeout(deadline);
    controller.abort();
  }
}

function buildCheckoutUrlFromLinkId(paymentLinkId) {
  if (!paymentLinkId) return null;
  return `https://pay.payos.vn/web/${paymentLinkId}`;
}

function assertPayOSLookupIdentity(order, info) {
  const numericCode = value => (typeof value === 'number' || (typeof value === 'string' && /^\d+$/.test(value)))
    && Number.isSafeInteger(Number(value)) && Number(value) > 0;
  if (!numericCode(info?.orderCode) || !numericCode(order.payos_order_code)
    || Number(info.orderCode) !== Number(order.payos_order_code)
    || (order.payment_link_id && String(info.id || '') !== String(order.payment_link_id))) {
    throw new OrderPaymentError('PAYMENT_IDENTITY_MISMATCH', 'Thông tin PayOS không khớp đơn cần đối soát.');
  }
}

function assertInvoiceOrderSnapshot(expected, fresh, invoiceId) {
  const fields = ['order_code', 'guild_id', 'customer_id', 'fulfillment_mode', 'total_amount', 'quantity', 'payos_order_code', 'payment_code'];
  if (!fresh || fields.some(field => fresh[field] !== expected[field])
    || (expected.payment_link_id && fresh.payment_link_id !== expected.payment_link_id)
    || (fresh.payment_link_id && String(invoiceId || '') !== String(fresh.payment_link_id))) {
    throw new OrderPaymentError('PAYMENT_IDENTITY_MISMATCH', 'Thông tin PayOS không khớp đơn cần đối soát.');
  }
}

function verifiedZeroReceipt(order, info) {
  const receipts = info?.transactions;
  const noTransactions = receipts == null || (typeof receipts === 'object' && Object.keys(receipts).length === 0);
  return noTransactions && info?.amount === order.total_amount && getPayOSReceivedAmount(info) === 0;
}

function applyPayOSTerminalInfo(order, info, state) {
  // A webhook or replacement invoice may have committed during the lookup.
  return db.transaction(() => {
    const fresh = getOrderByCode(order.order_code);
    const matches = fresh?.status === 'PENDING_PAYMENT' && fresh.payment_status === 'UNPAID' && canCancelUnpaidOrder(fresh)
      && Number(fresh.payos_order_code) === Number(info.orderCode)
      && (!fresh.payment_link_id || String(fresh.payment_link_id) === String(info.id || ''));
    if (!matches) return null;
    if (fresh.fulfillment_mode === 'SUPPLIER' && !verifiedZeroReceipt(fresh, info)) return null;
    if (Number(getPayOSReceivedAmount(info)) > 0) return null;
    if (state === 'EXPIRED' && fresh.fulfillment_mode !== 'SUPPLIER' && !getBookingInvoiceForOrder(db, fresh)?.checkout_expires_at) {
      const created = Date.parse(fresh.created_at);
      const expires = Date.parse(fresh.payment_expired_at);
      const orderDeadline = created + config.unpaidOrderTicketHours * 3600_000;
      // Older invoices may still use the previous short TTL. Keep the order
      // payable until its own window ends, and retain the invoice identity for
      // an in-flight receipt or a provider lookup.
      if (!Number.isFinite(orderDeadline) || Date.now() < Math.max(orderDeadline, Number.isFinite(expires) ? expires : 0)) {
        db.prepare(`UPDATE orders SET payment_checkout_url=NULL, payment_qr_code=NULL,
          payment_qr_url=NULL, payment_qr_text=NULL WHERE order_code=?`).run(order.order_code);
        return null;
      }
    }
    db.prepare('UPDATE orders SET payment_cancel_reason=? WHERE order_code=?')
      .run(state === 'EXPIRED' ? 'Thanh toán PayOS đã hết hạn' : 'Thanh toán bị hủy (PayOS)', order.order_code);
    return setOrderStatus(order.order_code, 'CANCELLED');
  }).immediate();
}

async function renderPaymentQrImage(order) {
  const qrData = order.payment_qr_code || order.payment_checkout_url || order.payment_code || order.order_code;
  if (!qrData) return null;
  return QRCode.toBuffer(qrData, {
    type: 'png',
    width: 720,
    margin: 2,
    color: {
      dark: '#111827',
      light: '#FFFFFFFF',
    },
  });
}

function invoiceExpiryHasPassed(value) {
  const expiresAt = Date.parse(value);
  return Number.isFinite(expiresAt) && expiresAt <= Date.now();
}

export async function createOrLoadPayOSLink(order) {
  return withOrderPaymentLock(order.order_code ?? order.orderCode, () => createOrLoadPayOSLinkUnlocked(order));
}

async function createOrLoadPayOSLinkUnlocked(order) {
  assertPaymentConfig();

  const supplierCode = order.orderCode ?? order.order_code;
  const persisted = typeof supplierCode === 'string' ? getOrderByCode(supplierCode) : null;
  if (persisted && persisted.fulfillment_mode !== 'SUPPLIER' && order.fulfillment_mode !== 'SUPPLIER'
    && (Number(order.totalAmount ?? order.total_amount) !== persisted.total_amount
    || Number(order.payosOrderCode ?? order.payos_order_code) !== persisted.payos_order_code)) {
    throw new OrderPaymentError('PAYMENT_IDENTITY_MISMATCH', 'Số tiền hoặc hóa đơn đã thay đổi. Vui lòng lấy lại đơn trước khi tạo QR.');
  }
  const booking = getBookingInvoiceForOrder(db, persisted);
  const dedicated = isBookingPayosCode(order.payosOrderCode ?? order.payos_order_code);
  if (dedicated && !booking) throw new OrderPaymentError('PAYMENT_IDENTITY_MISMATCH', 'Thiếu hóa đơn Booking.');
  const bookingDeadline = booking?.checkout_expires_at;
  const clearToOfferBooking = () => !bookingDeadline || bookingDeadline > Date.now();
  if (booking) {
    if (releasedExtension(db, booking, persisted, Date.now()) || !clearToOfferBooking()) throw new OrderPaymentError('BOOKING_HOLD_EXPIRED', 'Ca tự đặt đã hết thời gian giữ chỗ.');
    if ((bookingDeadline || dedicated) && process.env.BOOKING_PAYOS_ENABLED !== 'true') {
      throw new OrderPaymentError('BOOKING_PAYMENTS_DISABLED', 'Thanh toán Booking đang tạm đóng.');
    }
    // Keep the invoice amount and provider payment identity from the ledger.
    if (booking.status !== 'PENDING' || persisted.payos_order_code !== booking.provider_order_code || persisted.total_amount !== booking.amount) {
      throw new OrderPaymentError('PAYMENT_IDENTITY_MISMATCH', 'Hóa đơn Booking cần đối soát.');
    }
    order = persisted;
  }
  if (order.fulfillment_mode === 'SUPPLIER' || persisted?.fulfillment_mode === 'SUPPLIER') {
    const methodTable = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='supplier_autobuy_payment_methods'").get();
    const chosen = methodTable && db.prepare('SELECT method FROM supplier_autobuy_payment_methods WHERE order_code=?').get(supplierCode);
    if (!persisted || chosen?.method !== 'PAYOS' || persisted.status !== 'PENDING_PAYMENT' || persisted.payment_status !== 'UNPAID') {
      const error = new Error('Vui lòng dùng phương thức thanh toán đã chọn trong bảng AutoBuy.');
      error.code = 'PAYMENT_METHOD_LOCKED'; throw error;
    }
    const { validateSupplierOrderForPayment } = await import('./supplierAutobuyOrderService.js');
    await validateSupplierOrderForPayment({ guildId: persisted.guild_id, customerId: persisted.customer_id, orderCode: supplierCode });
    // Use the immutable server order, never a caller-supplied amount/name.
    order = persisted;
  }

  const payment_link_id = order.paymentLinkId ?? order.payment_link_id;
  const payment_checkout_url = order.paymentCheckoutUrl ?? order.payment_checkout_url;
  const order_code = order.orderCode ?? order.order_code;
  const payos_order_code = order.payosOrderCode ?? order.payos_order_code;
  const payment_qr_code = order.paymentQrCode ?? order.payment_qr_code;
  const payment_qr_text = order.paymentQrText ?? order.payment_qr_text;
  const lookupOrder = { ...order, order_code, payos_order_code, payment_link_id,
    guild_id: order.guild_id ?? persisted?.guild_id, customer_id: order.customer_id ?? persisted?.customer_id,
    fulfillment_mode: order.fulfillment_mode ?? persisted?.fulfillment_mode };

  async function recoverKnownInvoice(info, fallbackExpiry) {
    assertPayOSLookupIdentity(lookupOrder, info);
    if (typeof info.id !== 'string' || !info.id.trim() || info.id.length > 200
      || (info.amount !== undefined && (!Number.isSafeInteger(info.amount) || info.amount !== Number(order.totalAmount ?? order.total_amount)))) {
      throw new OrderPaymentError('PAYMENT_IDENTITY_MISMATCH', 'Thông tin PayOS không khớp đơn cần đối soát.');
    }
    const state = typeof info.status === 'string' ? info.status.toUpperCase() : '';
    const rawExpiry = info.expiredAt ?? fallbackExpiry;
    let expiry = rawExpiry === undefined || rawExpiry === null ? order.payment_expired_at ?? order.paymentExpiredAt ?? null
      : new Date(Number(rawExpiry) * 1000);
    if (expiry instanceof Date && !Number.isFinite(expiry.getTime())) {
      throw new OrderPaymentError('PAYMENT_RECONCILIATION_REQUIRED', 'Hóa đơn cần được đối soát. Vui lòng kiểm tra trạng thái đơn trước khi thanh toán.');
    }
    if (bookingDeadline) expiry = new Date(Math.min(expiry instanceof Date ? expiry.getTime() : Date.parse(expiry) || bookingDeadline, bookingDeadline));
    const saved = db.transaction(() => {
      const fresh = getOrderByCode(order_code);
      assertInvoiceOrderSnapshot(persisted ?? lookupOrder, fresh, info.id);
      if (!fresh || fresh.guild_id !== lookupOrder.guild_id || fresh.customer_id !== lookupOrder.customer_id
        || fresh.fulfillment_mode !== lookupOrder.fulfillment_mode || fresh.total_amount !== Number(order.totalAmount ?? order.total_amount)) {
        throw new OrderPaymentError('PAYMENT_IDENTITY_MISMATCH', 'Thông tin PayOS không khớp đơn cần đối soát.');
      }
      assertPayOSLookupIdentity(fresh, info);
      const offerable = state === 'PENDING' && clearToOfferBooking() && !invoiceExpiryHasPassed(expiry)
        && fresh.status === 'PENDING_PAYMENT' && fresh.payment_status === 'UNPAID';
      const checkoutUrl = offerable ? payment_checkout_url ?? buildCheckoutUrlFromLinkId(info.id) : null;
      return savePaymentLinkData(order_code, {
        paymentLinkId: info.id, checkoutUrl,
        qrCode: offerable ? info.qrCode ?? payment_qr_code ?? null : null,
        qrUrl: checkoutUrl, qrText: offerable ? info.qrCode ?? payment_qr_text ?? null : null,
        expiredAt: expiry instanceof Date ? expiry.toISOString() : expiry,
      });
    }).immediate();
    if (['CANCELLED', 'EXPIRED'].includes(state)) applyPayOSTerminalInfo(lookupOrder, info, state);
    if (state !== 'PENDING' || invoiceExpiryHasPassed(saved.payment_expired_at)
      || saved.status !== 'PENDING_PAYMENT' || saved.payment_status !== 'UNPAID') {
      // PAID still requires a real received amount through the existing worker/
      // webhook path. Retain its ID, but never turn invoice amount into a receipt
      // or expose a payable QR for terminal, processing or unknown states.
      throw new OrderPaymentError('PAYMENT_RECONCILIATION_REQUIRED', 'Hóa đơn cần được đối soát. Vui lòng kiểm tra trạng thái đơn trước khi thanh toán.');
    }
    return saved;
  }

  if (payment_link_id && payment_checkout_url && !invoiceExpiryHasPassed(order.payment_expired_at ?? order.paymentExpiredAt)
    && (!bookingDeadline || Date.parse(order.payment_expired_at) <= bookingDeadline)
    && (!persisted || (persisted.status === 'PENDING_PAYMENT' && persisted.payment_status === 'UNPAID'))) {
    return order;
  }
  if (payment_link_id) return recoverKnownInvoice(await getPayOSPaymentInfo(payment_link_id));

  const payload = buildPayOSRequestPayload(order, bookingDeadline);

  try {
    const created = await callPayOSApi('POST', '/v2/payment-requests', payload);
    if (created.status !== undefined && String(created.status).toUpperCase() !== 'PENDING') {
      return recoverKnownInvoice({ ...created, id: created.paymentLinkId ?? created.id, orderCode: created.orderCode ?? payload.orderCode }, payload.expiredAt);
    }
    const saved = db.transaction(() => {
      const fresh = getOrderByCode(order_code), invoiceId = created.paymentLinkId ?? created.id ?? null;
      assertInvoiceOrderSnapshot(persisted ?? lookupOrder, fresh, invoiceId);
      if (fresh.total_amount !== payload.amount || (created.amount !== undefined && created.amount !== payload.amount)) {
        throw new OrderPaymentError('PAYMENT_IDENTITY_MISMATCH', 'Thông tin PayOS không khớp đơn cần đối soát.');
      }
      if (created.orderCode !== undefined) assertPayOSLookupIdentity(fresh, { ...created, id: invoiceId });
      const providerExpiry = Number(created.expiredAt ?? payload.expiredAt) * 1000;
      const expiredAt = new Date(bookingDeadline ? Math.min(providerExpiry, bookingDeadline) : providerExpiry).toISOString();
      const offerable = fresh.status === 'PENDING_PAYMENT' && fresh.payment_status === 'UNPAID'
        && clearToOfferBooking() && !invoiceExpiryHasPassed(expiredAt);
      const checkoutUrl = offerable ? created.checkoutUrl ?? buildCheckoutUrlFromLinkId(invoiceId) : null;
      return savePaymentLinkData(order_code, {
        paymentLinkId: invoiceId, checkoutUrl, qrCode: offerable ? created.qrCode ?? null : null,
        qrUrl: checkoutUrl, qrText: offerable ? created.qrCode ?? null : null,
        expiredAt,
      });
    }).immediate();
    if (saved.status !== 'PENDING_PAYMENT' || saved.payment_status !== 'UNPAID' || invoiceExpiryHasPassed(saved.payment_expired_at)) {
      throw new OrderPaymentError('PAYMENT_RECONCILIATION_REQUIRED', 'Hóa đơn cần được đối soát. Vui lòng kiểm tra trạng thái đơn trước khi thanh toán.');
    }
    return saved;
  } catch (error) {
    const knownDuplicate = /đơn thanh toán đã tồn tại|already exists/i.test(error.message);
    if (!knownDuplicate) throw error;

    const info = await getPayOSPaymentInfo(payos_order_code);
    return recoverKnownInvoice(info);
  }
}

export async function getPayOSPaymentInfo(identifier) {
  assertPaymentConfig();
  return callPayOSApi('GET', `/v2/payment-requests/${encodeURIComponent(identifier)}`);
}

export async function cancelPayOSPaymentLink(order, cancellationReason = 'Khách yêu cầu hủy đơn hàng') {
  assertPaymentConfig();
  const identifier = order.payment_link_id || order.payos_order_code;
  if (!identifier) return null;
  try {
    return await callPayOSApi('POST', `/v2/payment-requests/${encodeURIComponent(identifier)}/cancel`, {
      cancellationReason,
    });
  } catch (error) {
    if (/không thể hủy|cannot cancel|đã hủy/i.test(error.message)) {
      return null;
    }
    throw error;
  }
}

export async function verifyPayOSInvoiceCancellation(order, reason) {
  const info = await cancelPayOSPaymentLink(order, reason)
    || await getPayOSPaymentInfo(order.payment_link_id);
  assertPayOSLookupIdentity(order, info);
  const status = String(info?.status ?? '').toUpperCase();
  const received = getPayOSReceivedAmount(info);
  if (!['CANCELLED', 'EXPIRED'].includes(status) || received == null || Number(received) !== 0) {
    throw new OrderPaymentError('PAYOS_CANCELLATION_UNVERIFIED', 'PayOS chưa xác nhận hóa đơn đã hủy và chưa nhận tiền.');
  }
}

export async function verifyUnpaidPayOSCancellation(order, reason) {
  const verify = (info) => {
    assertPayOSLookupIdentity(order, info);
    if (!verifiedZeroReceipt(order, info)) {
      throw new OrderPaymentError('PAYMENT_RECONCILIATION_REQUIRED', 'Hóa đơn cũ có tiền đã nhận hoặc dữ liệu chưa khớp. Chưa đổi giá; hãy đối soát PayOS.');
    }
    return String(info.status ?? '').toUpperCase();
  };
  let info = await getPayOSPaymentInfo(order.payment_link_id || order.payos_order_code);
  let state = verify(info);
  if (['CANCELLED','EXPIRED'].includes(state)) return;
  if (state !== 'PENDING') throw new OrderPaymentError('PAYMENT_RECONCILIATION_REQUIRED', 'PayOS đang xử lý hoặc đã nhận tiền; chưa thể đổi giá.');
  await cancelPayOSPaymentLink(order, reason);
  info = await getPayOSPaymentInfo(order.payment_link_id || order.payos_order_code);
  state = verify(info);
  if (!['CANCELLED','EXPIRED'].includes(state)) {
    throw new OrderPaymentError('PAYOS_CANCELLATION_UNVERIFIED', 'PayOS chưa xác nhận hủy hóa đơn cũ. Bot giữ nguyên giá để bạn đối soát.');
  }
}

export async function repriceOrderPaymentQr({ guild, orderCode, amount, actorId, provider = 'payos' }) {
  return withOrderPaymentLock(orderCode, async () => {
    const result = await repriceUnpaidOrder({guildId:guild.id,actorId,orderCode,amount,provider,verifyCancellation:verifyUnpaidPayOSCancellation});
    const order = result.order;
    // Retire the old image/buttons even if the subsequent provider creation fails.
    // On retry, finish a failed retirement before creating another invoice.
    if (order.payment_message_id && !order.payment_link_id) {
      try {
        const channel = await guild.channels.fetch(order.ticket_channel_id);
        if (!channel?.isTextBased()) throw new Error('Ticket không còn khả dụng.');
        const message = await channel.messages.fetch(order.payment_message_id).catch(error => {
          if (Number(error?.code) === 10008) return null;
          throw error;
        });
        if (message) {
          if (message.author?.id !== guild.client?.user?.id) throw new Error('Không thể thay thẻ của bot khác.');
          const E = createEmojiResolver(order.guild_id);
          await message.edit({content:null,embeds:[],attachments:[],files:[],flags:MessageFlags.IsComponentsV2,
            components:[new ContainerBuilder().setAccentColor(0xf2cf7a).addTextDisplayComponents(
              new TextDisplayBuilder().setContent(`### ${E('payment_qr')} ĐÃ ĐIỀU CHỈNH SỐ TIỀN\nĐơn \`${order.order_code}\`: **${formatCurrency(order.total_amount)}**.\nQR trước đã được thay thế. Vui lòng chờ mã thanh toán mới, không chuyển theo ảnh QR cũ.`))],allowedMentions:{parse:[]}});
        }
      } catch {
        result.deliveryWarning = 'Giá mới đã lưu nhưng chưa thay được thẻ QR cũ. Chưa tạo hóa đơn mới; kiểm tra quyền bot rồi chạy lại cùng lệnh /qr.';
      }
    }
    return result;
  });
}

export async function confirmPayOSWebhookUrl() {
  if (config.sharedPayosWebhook) throw new Error('Webhook dùng chung do Store 1 quản lý.');
  assertPaymentConfig();
  const webhookUrl = getWebhookUrl();
  if (!webhookUrl) {
    throw new Error('Thiếu PUBLIC_BASE_URL nên chưa thể xác nhận webhook PayOS.');
  }
  return callPayOSApi('POST', '/confirm-webhook', { webhookUrl });
}

// ═══ VietQR — Tạo QR chuyển khoản ngân hàng (xác nhận tay bằng /qr xac_nhan_tay:true) ═══

import { getGuildConfig, hasBankConfig } from './guildConfigService.js';

function getBankInfo(guildId) {
  const gc = getGuildConfig(guildId);
  if (hasBankConfig(gc)) {
    return {
      bankBin: gc.bank_bin,
      accountNo: gc.bank_account_no,
      accountName: gc.bank_account_name,
    };
  }
  return null;
}

export function buildVietQRUrl({ bankBin, accountNo, amount, content, accountName }) {
  // Chuẩn VietQR: https://img.vietqr.io/image/<BANK_ID>-<ACCOUNT_NO>-<TEMPLATE>.png?amount=X&addInfo=Y&accountName=Z
  const template = 'compact2';
  const encodedContent = encodeURIComponent(content || '');
  const encodedName = encodeURIComponent(accountName || '');
  return `https://img.vietqr.io/image/${bankBin}-${accountNo}-${template}.png?amount=${amount}&addInfo=${encodedContent}&accountName=${encodedName}`;
}

export async function sendVietQRPayment({ guild, orderCode, expectedOrder }) {
  return withOrderPaymentLock(orderCode, () => sendVietQRPaymentUnlocked({guild,orderCode,expectedOrder}));
}
async function sendVietQRPaymentUnlocked({ guild, orderCode, expectedOrder }) {
  const order = getOrderByCode(orderCode);
  if (!order) throw new Error('Không tìm thấy đơn hàng.');
  if (expectedOrder) assertInvoiceOrderSnapshot(expectedOrder,order,order.payment_link_id);
  if (order.fulfillment_mode === 'SUPPLIER') {
    const error = new Error('Đơn AutoBuy cần thanh toán bằng phương thức đã chọn trong bảng AutoBuy.');
    error.code = 'PAYMENT_METHOD_LOCKED';
    throw error;
  }
  if (!(Number(order.total_amount) > 0)) throw new Error('Đơn này không có số tiền cần thanh toán.');
  if (order.payment_status === 'PAID') throw new Error('Đơn này đã thanh toán rồi.');

  const bankInfo = getBankInfo(order.guild_id);
  if (!bankInfo) {
    throw new Error('Chưa cấu hình ngân hàng. Dùng `/setup-bank` để cấu hình tài khoản nhận tiền.');
  }

  const transferContent = order.payment_code || order.order_code;
  const vietqrUrl = buildVietQRUrl({
    bankBin: bankInfo.bankBin,
    accountNo: bankInfo.accountNo,
    amount: order.total_amount,
    content: transferContent,
    accountName: bankInfo.accountName,
  });

  let ticketChannel = null;
  let existingVietQR = null;

  const attachmentName = `vietqr-${order.order_code}.png`;

  // ═══ VietQR Embed — QR hiển thị inline ═══
  const bankName = (bankInfo.bankName || bankInfo.bankBin || 'BANK').toUpperCase();
  const embed = new EmbedBuilder()
    .setColor(0x00b4d8)
    .setTitle('Thông Tin Thanh Toán Đơn Hàng')
    .setDescription(
      `Quét mã QR hoặc chuyển khoản đúng thông tin bên dưới — hệ thống sẽ tự động xác nhận và xử lý đơn hàng trong vòng 1–2 phút sau khi nhận được tiền.`
    )
    .addFields(
      { name: 'Ngân hàng', value: `\`${bankName}\``, inline: true },
      { name: 'Số tài khoản', value: `\`${bankInfo.accountNo}\``, inline: true },
      { name: 'Chủ tài khoản', value: `\`${(bankInfo.accountName || 'CHỦ TK').toUpperCase()}\``, inline: true },
      { name: 'Nội dung chuyển khoản', value: `\`${transferContent}\``, inline: false },
      { name: 'Sản phẩm', value: `\`${order.quantity}x ${order.product_name}\``, inline: true },
      { name: 'Số tiền', value: `\`${formatCurrency(order.total_amount)}\``, inline: true },
    )
    .setImage(`attachment://${attachmentName}`)
    .setFooter({ text: 'Lưu ý: Giao dịch sẽ hết hạn sau 10 phút nếu chưa thanh toán.' });

  const originalPayload = {
    content: `<@${order.customer_id}>`,
    embeds: [embed],
    // Retain the invoice recipient, without activating mentions in product or bank text.
    allowedMentions: { parse: [], users: [order.customer_id] },
  };
  const E = createEmojiResolver(order.guild_id);
  const source = embed.toJSON();
  const fieldSlots = ['payment_vietqr', 'icon_number', 'ticket_user', 'payment_reference', 'order_product', 'payment_money'];
  const decorated = {
    ...source,
    title: `${E('payment_qr')} ${source.title}`.trim(),
    fields: source.fields.map((field, index) => ({ ...field, name: `${E(fieldSlots[index])} ${field.name}`.trim() })),
    footer: { ...source.footer, text: `${E('icon_expire')} ${source.footer.text}`.trim() },
  };
  const sentMessage = await sendPaymentWithUploadFallback({
    guildId: order.guild_id,
    buildPayload: async (allowFiles) => {
      const fresh = getOrderByCode(order.order_code);
      if (fresh?.status !== 'PENDING_PAYMENT' || fresh.payment_status !== 'UNPAID'
        || fresh.total_amount !== order.total_amount) {
        throw new OrderPaymentError('PAYMENT_RECONCILIATION_REQUIRED', 'Trạng thái đơn đã thay đổi. Vui lòng đối soát trước khi gửi QR.');
      }
      let files = [];
      if (allowFiles) {
        const controller = new AbortController();
        const deadline = setTimeout(() => controller.abort(), 8_000);
        try {
          const response = await fetch(vietqrUrl, { signal: controller.signal });
          if (!response.ok) throw new Error(`VietQR API lỗi: ${response.status}`);
          const imageBuffer = Buffer.from(await response.arrayBuffer());
          files = [new AttachmentBuilder(imageBuffer, { name: attachmentName })];
        } finally {
          clearTimeout(deadline);
          controller.abort();
        }
      }
      const image = { url: allowFiles ? `attachment://${attachmentName}` : vietqrUrl };
      const original = { ...originalPayload, embeds: [{ ...source, image }], files };
      const native = buildLegacyFeatureCard({ ...original, embeds: [{ ...decorated, image }] });
      return native.flags & MessageFlags.IsComponentsV2 ? native : original;
    },
    deliver: async payload => {
      ticketChannel ??= await guild.channels.fetch(order.ticket_channel_id).catch(() => null);
      if (!ticketChannel?.isTextBased()) throw new Error('Ticket của đơn hàng không còn khả dụng.');
      if (order.payment_message_id && !existingVietQR) {
        existingVietQR = await ticketChannel.messages.fetch(order.payment_message_id).catch(error => {
          if (Number(error?.code) === 10008) return null;
          throw error;
        });
        if (existingVietQR?.author?.id !== guild.client?.user?.id) existingVietQR = null;
      }
      if (existingVietQR) {
        try { return await existingVietQR.edit({...payload,attachments:[]}); }
        catch (error) { if (Number(error?.code)!==10008) throw error; existingVietQR=null; }
      }
      return ticketChannel.send(payload);
    },
  });

  // Lưu VietQR URL vào DB để website hiển thị QR code
  const freshVietQR = getOrderByCode(order.order_code);
  if (freshVietQR?.status !== 'PENDING_PAYMENT' || freshVietQR.payment_status !== 'UNPAID'
    || freshVietQR.total_amount !== order.total_amount || freshVietQR.payos_order_code !== order.payos_order_code) {
    throw new OrderPaymentError('PAYMENT_RECONCILIATION_REQUIRED', 'Đơn đã thay đổi khi gửi QR. Chưa ghi đè thông tin thanh toán.');
  }
  db.prepare("UPDATE orders SET payment_provider='VIETQR' WHERE order_code=?").run(order.order_code);
  savePaymentLinkData(order.order_code, {
    paymentLinkId: null,
    checkoutUrl: null,
    qrCode: vietqrUrl,
    qrUrl: vietqrUrl,
  });
  const saved = savePaymentMessage(order.order_code, sentMessage.id);
  return { order: saved, message: sentMessage, vietqrUrl };
}

const privateBookingChannel = (channel, guild) => channel?.type === ChannelType.GuildText && channel.guildId === guild.id
  && channel.permissionsFor(guild.roles.everyone)?.has('ViewChannel') === false;

function bookingReceiptData(order, invoice) {
  return createBookingReceiptService(db).getForTicket({ guildId: order.guild_id, ticketId: invoice.ticket_id,
    viewerId: order.customer_id, invoiceId: invoice.id });
}

export async function sendOrRefreshPaymentQr({ guild, orderCode, expectedOrder }) {
  return withOrderPaymentLock(orderCode, () => sendOrRefreshPaymentQrUnlocked({guild,orderCode,expectedOrder}));
}
async function sendOrRefreshPaymentQrUnlocked({ guild, orderCode, expectedOrder }) {
  assertPaymentConfig();

  const current = getOrderByCode(orderCode);
  if (!current) {
    throw new Error('Không tìm thấy đơn hàng.');
  }
  if (expectedOrder) assertInvoiceOrderSnapshot(expectedOrder,current,current.payment_link_id);

  if (!(Number(current.total_amount) > 0)) {
    throw new Error('Đơn này không có số tiền cần thanh toán.');
  }

  if (current.payment_status === 'PAID') {
    throw new Error('Đơn này đã thanh toán rồi.');
  }

  const booking = getBookingInvoiceForOrder(db, current);
  let ticketChannel = booking ? await guild.channels.fetch(current.ticket_channel_id).catch(() => null) : null;
  if (booking && (guild.id !== current.guild_id || !privateBookingChannel(ticketChannel, guild))) {
    throw new OrderPaymentError('BOOKING_PRIVATE_TICKET_REQUIRED', 'Cần mở QR trong phiếu Booking riêng.');
  }

  const order = await createOrLoadPayOSLinkUnlocked(current);
  ticketChannel ??= await guild.channels.fetch(order.ticket_channel_id).catch(() => null);
  if (!ticketChannel?.isTextBased()) {
    throw new Error('Ticket của đơn hàng không còn khả dụng.');
  }

  const buildPayload = async (allowFiles) => {
    const fresh = getOrderByCode(order.order_code);
    if (fresh?.status !== 'PENDING_PAYMENT' || fresh.payment_status !== 'UNPAID'
      || fresh.total_amount !== order.total_amount || fresh.payment_link_id !== order.payment_link_id
      || !order.payment_checkout_url || invoiceExpiryHasPassed(order.payment_expired_at)) {
      throw new OrderPaymentError('PAYMENT_RECONCILIATION_REQUIRED', 'Hóa đơn đã thay đổi hoặc hết hạn. Vui lòng đối soát trước khi gửi QR.');
    }
    if (booking) {
      const receipt = bookingReceiptData(order, booking);
      if (receipt?.status !== 'PENDING' || !order.payment_link_id || order.payos_order_code !== booking.provider_order_code
        || order.total_amount !== booking.amount) {
        throw new OrderPaymentError('PAYMENT_RECONCILIATION_REQUIRED', 'Hóa đơn Booking cần đối soát.');
      }
      return buildBookingReceiptCard({ ...receipt, ephemeral: false, attachmentsAllowed: allowFiles, emoji: bookingPortal(guild.client)?.emoji?.calendar,
        payment: { qrPayload: order.payment_qr_code, checkoutUrl: order.payment_checkout_url,
          transferCode: order.payment_code, expiresAt: order.payment_expired_at },
      });
    }
    const attachmentName = `payos-${order.order_code}.png`;
    const imageBuffer = allowFiles ? await renderPaymentQrImage(order) : null;
    const files = imageBuffer ? [new AttachmentBuilder(imageBuffer, { name: attachmentName })] : [];
    const { container, actionRow, flags } = buildPaymentQrV2({
      order, attachmentName, checkoutUrl: order.payment_checkout_url, hasImage: Boolean(imageBuffer),
    });
    return { components: [container, actionRow], flags, files, allowedMentions: { parse: [], users: [order.customer_id] } };
  };

  let existing = null;
  if (order.payment_message_id) {
    existing = await ticketChannel.messages.fetch(order.payment_message_id).catch(error => {
      if (Number(error?.code) === 10008) return null;
      throw error;
    });
    if (existing?.author?.id && existing.author.id !== guild.client?.user?.id) existing = null;
  }

  const sentMessage = await sendPaymentWithUploadFallback({
    guildId: order.guild_id, buildPayload,
    deliver: async payload => {
      if (existing) {
        try { return await existing.edit({ ...payload, attachments: [] }); }
        catch (error) {
          if (Number(error?.code) !== 10008) throw error;
          existing = null;
        }
      }
      return ticketChannel.send({ ...payload, nonce: booking ? `bookbill-${order.order_code}`
        : `qr-${order.order_code}-${order.payment_link_id.slice(0, 8)}`, enforceNonce: true });
    },
  }).catch(cause => {
    if (cause instanceof OrderPaymentError) throw cause;
    const error = new OrderPaymentError('PAYMENT_DELIVERY_FAILED', 'Hóa đơn PayOS vẫn được giữ nguyên. Chưa gửi được thẻ thanh toán; dùng /qr để gửi lại sau.');
    error.cause = cause;
    throw error;
  });

  const updated = savePaymentMessage(order.order_code, sentMessage.id);
  if (booking && updated.payment_status === 'PAID') {
    void refreshSettledBookingReceipt(guild.client, updated, booking).catch(error =>
      console.warn('[BOOKING-RECEIPT]', error.code || error.name));
  }
  return {
    order: updated,
    message: sentMessage,
    checkoutUrl: updated.payment_checkout_url,
  };
}

async function refreshSettledBookingReceipt(client, order, invoice) {
  if (!order.payment_message_id) return;
  const receipt = bookingReceiptData(order, invoice);
  if (receipt?.status !== 'PAID' && receipt?.status !== 'NEEDS_REVIEW') return;
  const guild = await client.guilds.fetch(order.guild_id);
  const channel = await guild.channels.fetch(order.ticket_channel_id);
  if (!privateBookingChannel(channel, guild)) return;
  const message = await channel.messages.fetch(order.payment_message_id);
  if (message?.author?.id !== client.user.id) return;
  const payload = await buildBookingReceiptCard({ ...receipt, ephemeral: false, emoji: bookingPortal(client)?.emoji?.calendar });
  await message.edit({ ...payload, attachments: [] });
}

export async function regeneratePaymentQr({ guild, orderCode }) {
  return withOrderPaymentLock(orderCode, () => regeneratePaymentQrUnlocked({guild,orderCode}));
}
async function regeneratePaymentQrUnlocked({ guild, orderCode }) {
  assertPaymentConfig();

  const current = getOrderByCode(orderCode);
  if (!current) throw new Error('Không tìm thấy đơn hàng.');
  // Booking invoices freeze the provider order code for signed reconciliation.
  if (getBookingInvoiceForOrder(db, current)) return sendOrRefreshPaymentQrUnlocked({ guild, orderCode });
  // An uncertain supplier invoice must retain its existing payment identity.
  // The dedicated checkout can reload it after checking source funds.
  if (current.fulfillment_mode === 'SUPPLIER') {
    const error = new Error('Vui lòng kiểm tra hóa đơn hiện có trong bảng AutoBuy.');
    error.code = 'PAYMENT_METHOD_LOCKED';
    throw error;
  }
  if (!(Number(current.total_amount) > 0)) throw new Error('Đơn này không có số tiền cần thanh toán.');
  if (current.payment_status === 'PAID') throw new Error('Đơn này đã thanh toán rồi.');

  // Hủy link PayOS cũ (best-effort) để tránh tồn đọng giao dịch chờ
  if (current.payment_link_id || current.payos_order_code) {
    await cancelPayOSPaymentLink(current, 'Khách tạo lại hoá đơn mới để gia hạn').catch(() => null);
  }

  // Xoá field link cũ + cấp payos_order_code mới → PayOS không từ chối trùng,
  // QR và link checkout sẽ hoàn toàn mới.
  const reset = resetPaymentLinkForRegen(orderCode);
  if (!reset) throw new Error('Không reset được hoá đơn cũ.');

  return sendOrRefreshPaymentQrUnlocked({ guild, orderCode });
}

function parseWebhookSuccessFlag(value) {
  if (value === true || value === 1 || value === '1') return true;
  if (value === false || value === 0 || value === '0') return false;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'true') return true;
    if (normalized === 'false') return false;
  }
  return null;
}

function normalizePayOSWebhookBody(body) {
  return {
    code: body?.code,
    desc: body?.desc,
    success: parseWebhookSuccessFlag(body?.success),
    data: body?.data ?? {},
    signature: body?.signature ?? '',
  };
}

export async function finalizePaidOrder(client, order, paymentData, transactionId, transactionContent, provider = 'PAYOS', invoiceGuard = null) {
  const recordPayment = () => recordOrderPayment({
    orderCode: order.order_code,
    provider,
    transactionId,
    amount: paymentData.amount,
    content: transactionContent,
    rawPayload: paymentData,
  });
  // The paid lookup and receipt commit share the same SQLite write lock. A
  // replacement invoice or owner/amount edit must not receive an old receipt.
  const payment = invoiceGuard ? db.transaction(() => {
    const fresh = getOrderByCode(order.order_code);
    assertInvoiceOrderSnapshot(invoiceGuard.order, fresh, invoiceGuard.info.id);
    assertPayOSLookupIdentity(fresh, invoiceGuard.info);
    return recordPayment();
  }).immediate() : recordPayment();
  const booking = getBookingInvoiceForOrder(db, payment.updated);
  if (booking) {
    createBookingLedger(db).syncInvoicePayment(payment.updated.guild_id, booking.id);
    if (!payment.duplicate) void refreshSettledBookingReceipt(client, payment.updated, booking).catch(error =>
      console.warn('[BOOKING-RECEIPT]', error.code || error.name));
    return { updated: payment.updated, duplicate: payment.duplicate, repairedNotification: false };
  }
  if (payment.updated.fulfillment_mode === 'SUPPLIER') {
    // The bank receipt is already durable. Supplier work, Discord roles and
    // optional receipts must not keep a webhook/status request waiting behind
    // the supplier queue. Every background effect revalidates this snapshot.
    try { startSupplierPaymentEffects({ client, order: payment.updated, freshReceipt: !payment.duplicate }); }
    catch { /* The paid order and existing durable workers remain authoritative. */ }
    return { updated: payment.updated, duplicate: payment.duplicate, repairedNotification: false };
  }
  // A Telegram buyer has no Discord roles, ticket channel or DMs. The Telegram shop
  // tells the buyer and the owner itself, and the owner hands the goods over.
  if (isTelegramCustomer(payment.updated.customer_id)) {
    const { updated, duplicate } = payment;
    if (duplicate && hasPaymentConfirmationLog(updated.order_code)) return { updated, duplicate: true };
    promiseFor(db, updated.order_code);
    const guild = await client.guilds.fetch(updated.guild_id).catch(() => null);
    if (guild) await updateOrderLogMessage(guild, updated).catch(() => null);
    const late = updated.status === 'CANCELLED';
    await emitStaffLog(client, { guildId: updated.guild_id, relatedOrderCode: updated.order_code,
      action: late ? 'PAYMENT_RECEIVED_AFTER_CANCEL' : 'PAYMENT_CONFIRMED_PENDING_DELIVERY',
      detail: late ? `Khách Telegram trả tiền sau khi đơn đã hủy, cần đối soát: ${transactionContent}` : `Khách Telegram đã trả tiền, chờ giao trong bot Telegram: ${transactionContent}` });
    return { updated, duplicate, repairedNotification: duplicate };
  }
  // Role recovery is independent of delivery/DM logs and duplicate webhooks.
  await syncCustomerRolesNow(client, payment.updated.guild_id, payment.updated.customer_id).catch((error) => {
    console.error('[CUSTOMER-ROLES] Payment role sync deferred:', error.code || error.name);
  });
  const delivery = await deliverPaidOrder(client, order.order_code);
  const autoDelivered = delivery.delivered;
  const finalOrder = delivery.updated || getOrderByCode(order.order_code) || payment.updated;

  // A replay repairs a webhook that committed payment but failed before the
  // Discord confirmation. The staff log is the durable notification marker.
  if (payment.duplicate && hasPaymentConfirmationLog(finalOrder.order_code)) {
    return { updated: finalOrder, duplicate: true };
  }

  const guild = await client.guilds.fetch(finalOrder.guild_id).catch(() => null);
  if (guild) {
    await updateOrderLogMessage(guild, finalOrder);
    if (finalOrder.status !== 'CANCELLED') {
      await sendPaymentConfirmedFlow({
        guild,
        order: finalOrder,
        amount: finalOrder.amount_paid,
        transactionContent,
      });
    }

    if (autoDelivered) {
      // Ghi log giao hàng tự động thành công
      await emitStaffLog(client, { guildId: finalOrder.guild_id, targetId: finalOrder.customer_id, action: 'ORDER_DELIVERED', detail: 'Hệ thống tự động giao hàng từ kho', relatedOrderCode: finalOrder.order_code });
      
      // Gửi log thông báo trong ticket channel
      const ticketChannel = await guild.channels.fetch(finalOrder.ticket_channel_id).catch(() => null);
      if (ticketChannel?.isTextBased()) {
        const { buildDeliveryLogText } = await import('../utils/embeds.js');
        await ticketChannel.send(buildDeliveryLogText(finalOrder)).catch(() => null);
      }
    } else {
      const latePayment = finalOrder.status === 'CANCELLED';
      const recoveredConfirmation = payment.duplicate && finalOrder.status !== 'CANCELLED';
      await emitStaffLog(client, {
        guildId: finalOrder.guild_id,
        targetId: finalOrder.customer_id,
        action: latePayment
          ? 'PAYMENT_RECEIVED_AFTER_CANCEL'
          : recoveredConfirmation
            ? 'PAYMENT_CONFIRMED_RECOVERED'
            : 'PAYMENT_CONFIRMED_PENDING_DELIVERY',
        detail: latePayment
          ? `Thanh toán đến sau khi hủy: ${transactionContent}`
          : recoveredConfirmation
            ? `Khôi phục thông báo xác nhận thanh toán sau lỗi xử lý trước đó: ${transactionContent}`
            : `Đã nhận tiền, đang chờ kho hoặc thử lại giao hàng: ${transactionContent}`,
        relatedOrderCode: finalOrder.order_code,
      });
    }
  }

  return {
    updated: finalOrder,
    duplicate: payment.duplicate,
    repairedNotification: payment.duplicate,
  };
}

export async function handlePayOSWebhook({ client, body }) {
  const payload = normalizePayOSWebhookBody(body);
  if (!verifyPayOSWebhookSignature(payload.data, payload.signature)) {
    return { ok: false, status: 400, body: { ok: false, message: 'Invalid PayOS signature' } };
  }

  const payosOrderCode = Number(payload.data.orderCode);
  const dedicated = isBookingPayosCode(payosOrderCode);
  if (dedicated) {
    const bound = getOrderByPayOSCode(payosOrderCode);
    const invoice = getBookingInvoiceForOrder(db, bound);
    if (!invoice || !isBookingPayOSReceipt(bound, invoice, payload.data) || Number(payload.data.amount) !== invoice.amount) {
      return { ok: true, status: 200, body: { ok: true, message: 'Ignored mismatched booking invoice identity' } };
    }
  }

  // Retired identities are checked before any wallet/boost/description fallback.
  const incomingResult = String(payload.data.code ?? payload.code ?? '').trim();
  const incomingSuccess = payload.success === true || (payload.success === null && incomingResult === '00');
  if (!dedicated && incomingSuccess && incomingResult === '00') {
    const retired = recordRetiredQrReceipt(payload.data);
    if (retired) return {ok:true,status:200,body:{ok:true,message:'Replaced QR payment retained for manual reconciliation',order_code:retired.orderCode}};
  }

  // 1. Kiểm tra xem có phải đơn NẠP TIỀN ví không
  if (!dedicated && Number.isFinite(payosOrderCode)) {
    const topup = getTopupByPayOSCode(payosOrderCode);
    if (topup) {
      const resultCode = String(payload.data.code ?? payload.code ?? '').trim();
      const isSuccess = payload.success === true || (payload.success === null && resultCode === '00');

      if (isSuccess && resultCode === '00' && Number(payload.data.amount ?? 0) >= topup.amount) {
        const topupResult = finalizeTopup(topup.topup_code);
          
          if (topupResult && global.discordClient) {
            try {
              const user = await global.discordClient.users.fetch(topupResult.customer_id);
              if (user) {
                const E = createEmojiResolver(topupResult.guild_id);
                const container = new ContainerBuilder().setAccentColor(0x2ECC71);
                container.addTextDisplayComponents(
                  new TextDisplayBuilder().setContent(`## ${E('payment_success')} NẠP TIỀN THÀNH CÔNG!\n\nBạn đã nạp thành công **${topupResult.amount.toLocaleString('vi-VN')}đ** vào ví.\n> ${E('order_id')} Giao dịch: \`${topupResult.topup_code}\``)
                );
                await user.send({ components: [container], flags: MessageFlags.IsComponentsV2 });
              }
            } catch (err) {
              console.error('[TOPUP DM ERROR]', err.message);
            }
          }

          return { ok: true, status: 200, body: { ok: true, message: 'Topup confirmed', topup_code: topup.topup_code } };
      }
      return { ok: true, status: 200, body: { ok: true, message: 'Ignored non-success topup' } };
    }
  }

  // 2. Kiểm tra xem có phải đơn BOOST SERVER không
  if (!dedicated && Number.isFinite(payosOrderCode)) {
    const resultCode = String(payload.data.code ?? payload.code ?? '').trim();
    const isSuccess  = payload.success === true || (payload.success === null && resultCode === '00');
    if (isSuccess && resultCode === '00') {
      const { getBoostOrderByPayOSCode, handleBoostPayOSWebhook } = await import('./boostServerService.js');
      const boostOrder = getBoostOrderByPayOSCode(payosOrderCode);
      if (boostOrder) {
        const confirmedBoost = await handleBoostPayOSWebhook({
          client,
          payosOrderCode,
          amount:      Number(payload.data.amount ?? 0),
          reference:   payload.data.reference ?? null,
          description: payload.data.description ?? null,
        });
        if (!confirmedBoost) {
          return { ok: true, status: 200, body: { ok: true, message: 'Ignored insufficient boost payment', order_code: boostOrder.order_code } };
        }
        return { ok: true, status: 200, body: { ok: true, message: 'Boost payment confirmed', order_code: boostOrder.order_code } };
      }
    }
  }

  // 2. Tìm đơn hàng thông thường
  let order = Number.isFinite(payosOrderCode) ? getOrderByPayOSCode(payosOrderCode) : null;
  const matched = dedicated ? {} : findOrderByIncomingPaymentCode({
    orderCode: payload.data.orderCode,
    description: payload.data.description,
    reference: payload.data.reference,
  });

  if (!order && !dedicated) {
    order = matched.order || getOrderByPaymentCode(String(payload.data.description ?? '').trim().toUpperCase());
  }

  if (order && matched.matchedCode && !isBookingPayosCode(order.payos_order_code)) {
    syncPaymentCodeIfPossible(order, matched.matchedCode);
  }

  if (!order) {
    return { ok: true, status: 200, body: { ok: true, message: 'No matching order found' } };
  }

  const resultCode = String(payload.data.code ?? payload.code ?? '').trim();
  const isSuccess = payload.success === true || (payload.success === null && resultCode === '00');
  if (!isSuccess || resultCode !== '00') {
    return { ok: true, status: 200, body: { ok: true, message: 'Ignored non-success event' } };
  }
  // A repriced order cannot be credited merely by reusing its human CN_ code.
  const mismatchedRevision = recordRetiredQrReceipt(payload.data, order);
  if (mismatchedRevision) return {ok:true,status:200,body:{ok:true,message:'QR payment identity retained for manual reconciliation',order_code:order.order_code}};
  const booking = getBookingInvoiceForOrder(db, order);
  if (isBookingPayosCode(order.payos_order_code) && (!booking || !dedicated)) {
    return { ok: true, status: 200, body: { ok: true, message: 'Ignored mismatched booking invoice identity' } };
  }
  if (booking && !isBookingPayOSReceipt(order, booking, payload.data)) {
    return { ok: true, status: 200, body: { ok: true, message: 'Ignored mismatched booking invoice identity' } };
  }

  if (Number(payload.data.amount ?? 0) < Number(order.total_amount ?? 0)) {
    return { ok: true, status: 200, body: { ok: true, message: 'Ignored insufficient amount' } };
  }

  const transactionId = payload.data.reference || payload.data.paymentLinkId || `PAYOS_${payload.data.orderCode}`;
  const transactionContent = payload.data.description || order.payment_code || order.order_code;
  const result = await finalizePaidOrder(client, order, payload.data, transactionId, transactionContent);

  return {
    ok: true,
    status: 200,
    body: {
      ok: true,
      message: result.duplicate ? 'Duplicate or already paid' : 'Payment confirmed',
      order_code: order.order_code,
      amount: formatCurrency(result.updated.amount_paid),
      matched_by: matched.matchedBy ?? (Number.isFinite(payosOrderCode) ? 'payos_order_code' : null),
    },
  };
}

export async function syncPaymentStatusFromPayOS({ client, orderCode = null, payosOrderCode = null }) {
  assertPaymentConfig();
  const order = orderCode
    ? getOrderByCode(orderCode)
    : getOrderByPayOSCode(payosOrderCode);

  if (!order) {
    throw new Error('Không tìm thấy đơn hàng cần đồng bộ PayOS.');
  }

  const info = await getPayOSPaymentInfo(order.payment_link_id || order.payos_order_code);
  const state = String(info.status ?? '').toUpperCase();
  assertPayOSLookupIdentity(order, info);

  if (order.fulfillment_mode === 'SUPPLIER' && order.payment_status === 'UNPAID' && state !== 'PAID'
    && (!['PENDING', 'CANCELLED', 'EXPIRED'].includes(state) || !verifiedZeroReceipt(order, info))) {
    return { order: getOrderByCode(order.order_code), state, synced: false, needsReview: true };
  }
  const booking = getBookingInvoiceForOrder(db, order);
  if (state === 'PAID' && isBookingPayosCode(order.payos_order_code)
    && (!booking || !isBookingPayOSReceipt(order, booking, info) || getPayOSReceivedAmount(info) !== booking.amount)) {
    return { order, state, synced: false, needsReview: true };
  }
  const needsNotificationRepair = order.payment_status === 'PAID'
    && (booking ? booking.status === 'PENDING' : !hasPaymentConfirmationLog(order.order_code));

  if (state === 'PAID' && (order.payment_status !== 'PAID' || needsNotificationRepair)) {
    const transaction = Array.isArray(info.transactions) ? info.transactions[0] : null;
    const result = await finalizePaidOrder(
      client,
      order,
      { ...info, invoiceAmount: info.amount, amount: getPayOSReceivedAmount(info) },
      transaction?.reference || order.paid_transaction_id || `PAYOS_LOOKUP_${info.id ?? order.payos_order_code}`,
      transaction?.description || order.paid_transaction_content || order.payment_code || order.order_code,
      'PAYOS', { order, info },
    );
    return { order: result.updated, state: 'PAID', synced: true, repairedNotification: needsNotificationRepair && result.repairedNotification === true };
  }

  if (['CANCELLED', 'EXPIRED'].includes(state) && order.status === 'PENDING_PAYMENT') {
    // Only an authoritative matching provider result releases a pending order.
    // A webhook may have committed payment while this lookup was in flight.
    const updated = applyPayOSTerminalInfo(order, info, state);
    if (updated && client?.guilds?.fetch) {
      const guild = await client.guilds.fetch(updated.guild_id).catch(() => null);
      if (guild) {
        await updateOrderLogMessage(guild, updated).catch(() => null);
      }
    }
    return { order: updated || getOrderByCode(order.order_code), state, synced: Boolean(updated) };
  }

  return { order, state, synced: false };
}

export async function reconcileRecentPayOSPayments(client, { limit = 20, lookbackHours = 24 } = {}) {
  if (!config.payosClientId || !config.payosApiKey || !config.payosChecksumKey) {
    return { scanned: 0, synced: 0, repairedNotifications: 0, failed: [] };
  }

  const safeLimit = Math.min(100, Math.max(1, Number(limit) || 20));
  const cutoff = new Date(Date.now() - Math.max(1, Number(lookbackHours) || 24) * 60 * 60 * 1000).toISOString();
  const actionPlaceholders = PAYMENT_CONFIRMATION_ACTIONS.map(() => '?').join(',');
  let supplierInvoiceFilter = '';
  let supplierNoticeFilter = '';
  const bookingInvoiceFilter = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='booking_invoices'").get()
    ? "AND NOT EXISTS (SELECT 1 FROM booking_invoices i WHERE i.order_id=o.id AND i.status IN ('PAID','NEEDS_REVIEW'))" : '';
  try {
    const table = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='supplier_autobuy_payment_notices'").get();
    if (table && db.prepare('PRAGMA table_info(supplier_autobuy_payment_notices)').all().some(column => column.name === 'order_code')) {
      supplierNoticeFilter = "AND NOT (o.fulfillment_mode='SUPPLIER' AND EXISTS (SELECT 1 FROM supplier_autobuy_payment_notices n WHERE n.order_code=o.order_code))";
    }
  } catch { /* A missing optional notice journal preserves reconciliation. */ }
  try {
    const methods = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='supplier_autobuy_payment_methods'").get();
    const columns = methods ? db.prepare('PRAGMA table_info(supplier_autobuy_payment_methods)').all() : [];
    if (['order_code', 'method'].every(name => columns.some(column => column.name === name))) {
      // Supplier orders receive a numeric payment identity before the customer
      // chooses a method. Only a stored link or method claim warrants a lookup.
      // Keep PAYOS/unknown claims: a create-link receipt may have been lost.
      supplierInvoiceFilter = `AND (COALESCE(o.fulfillment_mode,'LEGACY')!='SUPPLIER'
        OR COALESCE(o.payment_link_id,'')!=''
        OR EXISTS (SELECT 1 FROM supplier_autobuy_payment_methods m
          WHERE m.order_code=o.order_code AND COALESCE(m.method,'')!='WALLET'))`;
    }
  } catch { /* Missing/unusable claim schema retains the previous reconciliation path. */ }
  const candidates = db.prepare(`SELECT o.* FROM orders o
    WHERE o.payment_provider = 'PAYOS'
      AND o.payos_order_code IS NOT NULL
      AND o.created_at >= ?
      AND (
        (o.payment_status != 'PAID' AND o.status = 'PENDING_PAYMENT' ${supplierInvoiceFilter})
        OR (
          o.payment_status = 'PAID'
          ${supplierNoticeFilter}
          ${bookingInvoiceFilter}
          AND NOT EXISTS (
            SELECT 1 FROM staff_logs l
            WHERE l.related_order_code = o.order_code
              AND l.action IN (${actionPlaceholders})
          )
        )
      )
    ORDER BY o.id ASC
    LIMIT ?`).all(cutoff, ...PAYMENT_CONFIRMATION_ACTIONS, safeLimit);

  const report = { scanned: candidates.length, synced: 0, repairedNotifications: 0, failed: [] };
  for (const order of candidates) {
    try {
      const result = await syncPaymentStatusFromPayOS({ client, orderCode: order.order_code });
      if (result.synced) report.synced += 1;
      if (result.repairedNotification) report.repairedNotifications += 1;
    } catch (error) {
      report.failed.push({ orderCode: order.order_code, error: error.message });
    }
  }
  return report;
}

export async function confirmOrderPaidManually(guild, orderCode, amount = null) {
  const order = getOrderByCode(orderCode);
  if (!order) {
    throw new Error('Không tìm thấy đơn hàng.');
  }
  if (order.fulfillment_mode === 'SUPPLIER') {
    throw new OrderPaymentError('SUPPLIER_PAYMENT_REQUIRED', 'AutoBuy cần xác nhận qua PayOS hoặc ví. Vào Quản lý AutoBuy để đối soát.');
  }
  if (getBookingInvoiceForOrder(db, order)) {
    throw new Error('Hóa đơn booking cần xác minh qua PayOS. Trong phiếu dùng /cenar-booking kiem-tra-bill.');
  }

  const transactionId = `MANUAL_${Date.now()}`;
  const payment = recordOrderPayment({
    orderCode: order.order_code,
    provider: 'MANUAL',
    transactionId,
    amount: amount ?? order.total_amount,
    content: 'Manual confirmation',
    rawPayload: { source: 'discord_command' },
  });
  await syncCustomerRolesNow(guild.client, payment.updated.guild_id, payment.updated.customer_id).catch((error) => {
    console.error('[CUSTOMER-ROLES] Manual payment role sync deferred:', error.code || error.name);
  });
  const delivery = await deliverPaidOrder(guild.client, order.order_code);
  const updated = delivery.updated || payment.updated;

  await updateOrderLogMessage(guild, updated);
  await sendPaymentConfirmedFlow({
    guild,
    order: updated,
    amount: updated.amount_paid,
    transactionContent: 'Manual confirmation',
  });
  await emitStaffLog(guild.client, { guildId: updated.guild_id, action: 'PAYMENT_CONFIRMED_MANUAL', relatedOrderCode: updated.order_code, detail: 'Xác nhận tay QR/thanh toán' });

  return updated;
}

export function getLatestOrderForTicket(channelId) {
  return getLatestOrderByTicketChannel(channelId);
}
