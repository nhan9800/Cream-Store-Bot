import { isGeminiSalePaused, GEMINI_PAUSE_NOTICE, publicSaleProduct } from '../config/geminiProAntigravity202611.js';
import { recordFunnel } from './webFunnel.js';
import { getMarketingPauseStatus } from './marketingPauseService.js';
import { startHostingDiskMonitor } from './hostingDiskMonitor.js';
import { AUTOMATIC_PRICE_BOARD_PAUSED } from '../config/marketingAutomationPolicy.js';
/**
 * ╔══════════════════════════════════════════════════════╗
 * ║       Bot API Routes — Read-only API cho web         ║
 * ║                                                      ║
 * ║  Cho phép Cenar Store (web) đọc data từ bot:         ║
 * ║   - Đơn hàng theo customer_id Discord                 ║
 * ║   - Profile khách + spending stats                   ║
 * ║   - Feedback, transactions                           ║
 * ║                                                      ║
 * ║  Auth: Header `X-Bot-Api-Key` phải khớp .env         ║
 * ║  Endpoint base: /api/bot/*                           ║
 * ╚══════════════════════════════════════════════════════╝
 */

import { db, nowIso } from '../database/db.js';
import { isCapcutProduct } from '../config/capcutCatalog.js';
import { CLAUDE_PRO_TERMS_VERSION, acceptClaudeProTerms, isClaudeProProduct } from '../config/claudeProTerms202611.js';
import { attachReferral, bindReferral } from './commissionService.js';
import { hasLiveCtvRole } from './ctvService.js';
import { registerCtvRoutes } from './ctvRoutes.js';
import { createTelegramLinks } from './telegramLinkService.js';
import { getTelegramShopUsername } from '../telegram/index.js';
import { getCapcutWebCheckoutPrice } from './capcutPricingService.js';
import { config } from '../config.js';
import { getAiKnowledge } from './aiKnowledgeService.js';
import { applyCors } from '../utils/cors.js';
import { createEmojiResolver } from '../utils/emojiHelper.js';
import { aiProductSubscriptionDuration } from '../utils/aiProductFacts.js';
import { safeEqual } from '../utils/crypto.js';
import { getAccountSecurity, getWebStaffMfaError, isWebAccountBanned, rejectBannedWebAccount } from './accountSecurityService.js';
import { runtimeCommitSha } from '../utils/revision.js';
import { publicStoreHealth } from '../utils/storeHealth.js';
import { discordCollectibleUrl, getDiscordBundleQuote, getDiscordCollectibleShopPrice } from './discordCollectiblePricing.js';
import { getCustomerDiscordRoleSnapshot, getCustomerMembershipProgress } from './roleService.js';
import { getPermissionSummary } from './operationsSnapshot.js';
import { MEMBER_ROLES } from '../config/membershipProgram.js';
import { getMembershipPresentationStatus } from './membershipPresentationService.js';
import { bookingStoreSetupStatus } from './bookingStoreSetupService.js';
import { getCustomerActivitySummary, getCustomerRecentActivities } from './customerActivityService.js';
import { getCustomerRoleSyncState } from './customerRoleSyncService.js';
import { getMemberRecoveryHealth } from './memberRecoveryHealthService.js';
import { getReminderRoutingHealth } from './reminderRoutingService.js';
import { getPremiumLayoutHealth, getStoreChannelRoutingHealth } from './storeLayoutHealthService.js';
import { getFeedbackTicketAutoCloseStatus } from './feedbackTicketAutoCloseService.js';
import { getPendingPaymentTicketPolicy } from './ticketAutoCloseService.js';
import { getDiscordNitroEligibility } from '../utils/discordNitro.js';
import { isInternationalGuild, STORE_ONE_GUILD_ID } from '../utils/locale.js';
import { nitroBoardHealth } from './nitroBoard.js';
import { memberNitro, setNitroInbox } from './memberNitro.js';
import { applyBirthday, memberRewards, updateRewards } from './memberRewards.js';
import { attachMemberCare } from './memberOrderCare.js';
import { internationalizeProduct } from '../utils/internationalCatalog.js';
import { recordStaffLog } from './staffLogService.js';
import { getLeaderboardRows } from './leaderboardService.js';
import {
    CARD_TOPUP_LEGACY_FEE_PERCENT,
    calculateCardTopupCredit,
    getCardTopupOptions,
    getChargingOrder,
    submitChargingCard,
} from './cardSwapService.js';
import {
    parseWebsiteRelay,
    presentArchivedSupportMessages,
    presentSupportMessage,
    SUPPORT_TEAM_NAME,
    websiteRelayPrefix,
} from './supportIdentity.js';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import {
    createQuestRequest,
    getQuestRequest,
    listCustomerQuestRequests,
    listQuestPlans,
} from './questService.js';
import { getPriceSyncStatus } from './priceSync.js';
import { readPublishedProducts } from './shopCatalogService.js';
import { PRICE_BOARD_VERSION } from './autoSetupPriceBoardService.js';
import { isCatalogProductPaused } from './productCatalogService.js';
import { scheduleFeedbackTicketAutoClose } from './feedbackService.js';
import { getOrderByCode, hasSubmittedFeedback, submitFeedback } from './orderService.js';
import { isDiscordCustomerId, resolveOrderCustomer } from './orderCustomerIdentity.js';
import { buildCustomerOrderView } from './orderCustomerView.js';
import { orderRefundStatus } from './orderRefundStatus.js';
import { getOrderProgress } from './orderProgressService.js';
import { readLatestTicketTranscript, readTranscriptArchive } from './transcriptService.js';
import {
  getPublicYoutubeWarrantyClaim,
  getYoutubeWarrantySyncState,
  refreshYoutubeWarrantyClaimNotification,
    submitYoutubeWarrantyGmail,
} from './youtubeWarrantyClaimService.js';
import { buildPublicFeedbackView, feedbackLimit } from './publicFeedbackView.js';
import { getMusicRuntimeStatus } from './musicPlayerService.js';
import { supplierAutobuyRuntime } from './supplierAutobuyRuntime.js';
import { getSupplierAutobuyPanelHealth, getSupplierAutobuyPanelsHealth } from './supplierAutobuyPanelService.js';
import { getSupplierCatalogHealth } from './supplierAutobuyCatalogService.js';
import { getSupplierAutobuyOrderHealth } from './supplierAutobuyOrderService.js';
import { getSupplierTicketOrderNoticeHealth } from './supplierAutobuyTicketNoticeService.js';
import { getSupplierAutobuyDeliveryHealth } from './supplierAutobuyDeliveryService.js';
import { getSupplierPaymentNoticeHealth } from './supplierAutobuyPaymentNoticeService.js';
import { getTelegramShopHealth } from '../telegram/index.js';
import { getNitroPriceUpdateHealth } from './nitroPriceUpdateService.js';
import { getVinhDanhHealth } from './vinhDanhService.js';
import { getCoreEmojiPackStatus } from './coreEmojiPackService.js';
import { getShopRelaunchReleaseHealth } from './shopRelaunchReleaseService.js';
import { getCompactSaleReleaseHealth } from './compactSaleReleaseService.js';
import { getDiscordRateLimitHealth } from './discordRateLimitHealthService.js';
import { getDiscordSafetyHealth } from './discordSafetyService.js';
import { getOAuthRequestGuardHealth } from './oauthBackupRoutes.js';
import { getBackupHealth } from './backupService.js';
import { getRefundSummary, getRevenueSummary } from './refundLedgerService.js';

let storeInviteCache = { url: '', expiresAt: 0 };
const websiteSupportProvisioning = new Map();
const WEBSITE_SUPPORT_LEASE_MS = 30_000;

function isDiscordChannelId(value) {
    return /^\d{15,22}$/.test(String(value || ''));
}

function transcriptSummary(archive) {
    if (!archive?.archive) return { available: false };
    return {
        available: true,
        archiveCode: archive.archive.code,
        createdAt: archive.archive.createdAt,
        expiresAt: archive.archive.expiresAt,
        messageCount: Number(archive.archive.messageCount ?? archive.messages?.length) || 0,
        partial: Boolean(archive.archive.partial),
    };
}

function archivedChatPayload(archive, { customerId, audienceRole, status = 'CLOSED' } = {}) {
    return {
        ok: true,
        messages: presentArchivedSupportMessages(archive?.messages, { customerId, audienceRole }),
        status,
        transcript: transcriptSummary(archive),
    };
}

async function loadArchivedTicketChat(ticket, { client = null, audienceRole = '' } = {}) {
    if (!ticket?.id) return null;
    try {
        const archive = await readLatestTicketTranscript({ ticketId: ticket.id, ticketCode: ticket.ticket_code }, { client });
        return archive ? archivedChatPayload(archive, {
            customerId: ticket.customer_id,
            audienceRole,
            status: ticket.status || 'CLOSED',
        }) : null;
    } catch (error) {
        console.warn(`[TRANSCRIPT_CHAT] Không thể đọc transcript ${ticket.ticket_code}:`, error.message);
        return null;
    }
}

function websiteSupportLeaseStartedAt(value) {
    const match = String(value || '').match(/^web-provisioning-(\d{10,})-/);
    return match ? Number(match[1]) : 0;
}

async function waitForWebsiteSupportChannel(guild, ticketId, timeoutMs = 2_500) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        const current = db.prepare('SELECT channel_id FROM tickets WHERE id = ?').get(ticketId);
        if (isDiscordChannelId(current?.channel_id)) {
            const channel = await guild.channels.fetch(current.channel_id).catch(() => null);
            if (channel?.isTextBased()) return channel;
        }
        await new Promise((resolve) => setTimeout(resolve, 250));
    }
    return null;
}

async function provisionWebsiteSupportChannel({ client, ticket, contact, context }) {
    if (!client) throw new Error('Discord client is not ready');

    const guild = await client.guilds.fetch(ticket.guild_id).catch(() => null);
    if (!guild) throw new Error('Discord guild is unavailable');

    const currentTicket = db.prepare('SELECT * FROM tickets WHERE id = ?').get(ticket.id) || ticket;
    if (currentTicket.status !== 'OPEN') throw new Error('Website support ticket is no longer open');

    if (isDiscordChannelId(currentTicket.channel_id)) {
        const existingChannel = await guild.channels.fetch(currentTicket.channel_id).catch(() => null);
        if (existingChannel?.isTextBased()) return existingChannel;
    }

    const leaseStartedAt = websiteSupportLeaseStartedAt(currentTicket.channel_id);
    if (leaseStartedAt && Date.now() - leaseStartedAt < WEBSITE_SUPPORT_LEASE_MS) {
        const connected = await waitForWebsiteSupportChannel(guild, ticket.id);
        if (connected) return connected;
        throw new Error('Website support channel provisioning is already in progress');
    }

    const previousChannelId = String(currentTicket.channel_id || '');
    const leaseId = `web-provisioning-${Date.now()}-${process.pid}-${Math.random().toString(36).slice(2, 10)}`;
    const claimed = db.prepare(`
        UPDATE tickets SET channel_id = ?
        WHERE id = ? AND channel_id = ? AND status = 'OPEN' AND support_source = 'WEBSITE_AI'
    `).run(leaseId, ticket.id, previousChannelId);
    if (claimed.changes !== 1) {
        const connected = await waitForWebsiteSupportChannel(guild, ticket.id);
        if (connected) return connected;
        throw new Error('Website support channel provisioning was claimed by another process');
    }

    const { getGuildConfig } = await import('./guildConfigService.js');
    const guildConfig = getGuildConfig(ticket.guild_id);
    if (!guildConfig) throw new Error('Ticket configuration is missing');

    const { ChannelType, PermissionFlagsBits } = await import('discord.js');
    const { TICKET_MEMBER_PERMISSIONS } = await import('../utils/permissions.js');
    const overwrites = [
        { id: guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
        {
            id: client.user.id,
            allow: [
                PermissionFlagsBits.ViewChannel,
                PermissionFlagsBits.SendMessages,
                PermissionFlagsBits.ReadMessageHistory,
                PermissionFlagsBits.ManageChannels,
            ],
        },
    ];
    const staffRoleIds = [guildConfig.support_role_id, guildConfig.manager_role_id].filter(Boolean);
    for (const roleId of staffRoleIds) {
        overwrites.push({ id: roleId, allow: TICKET_MEMBER_PERMISSIONS });
    }
    const member = await guild.members.fetch(ticket.customer_id).catch(() => null);
    if (member) overwrites.push({ id: ticket.customer_id, allow: TICKET_MEMBER_PERMISSIONS });

    const channelName = `web-${ticket.ticket_code.toLowerCase().replace('_', '-')}`;
    let channel = null;
    let persisted = false;
    try {
        const channels = await guild.channels.fetch().catch(() => null);
        channel = channels?.find((candidate) => candidate?.name === channelName && candidate.isTextBased()) || null;
        if (!channel) {
            channel = await guild.channels.create({
                name: channelName,
                type: ChannelType.GuildText,
                parent: guildConfig.support_category_id || guildConfig.ticket_category_id,
                permissionOverwrites: overwrites,
                reason: `Website AI support ${ticket.ticket_code}`,
            });
        }

        const saved = db.prepare(`
            UPDATE tickets
            SET channel_id = ?, support_source = 'WEBSITE_AI', last_activity_at = ?
            WHERE id = ? AND channel_id = ?
        `).run(channel.id, nowIso(), ticket.id, leaseId);
        if (saved.changes !== 1) {
            throw new Error('Website support provisioning lease was lost');
        }
        persisted = true;
    } catch (error) {
        if (channel && !persisted) {
            const adoptedElsewhere = db.prepare('SELECT channel_id FROM tickets WHERE id = ?').get(ticket.id)?.channel_id === channel.id;
            if (!adoptedElsewhere) {
                await channel.delete('Rollback duplicate website support channel').catch(() => null);
            }
        }
        db.prepare('UPDATE tickets SET channel_id = ? WHERE id = ? AND channel_id = ?')
            .run(previousChannelId, ticket.id, leaseId);
        throw error;
    }

    const { buildTicketWelcomeV2, buildTicketControlComponents } = await import('../utils/embeds.js');
    const { container, flags } = buildTicketWelcomeV2(
        ticket.ticket_code,
        ticket.customer_id,
        'SUPPORT',
        null,
        null,
        ticket.guild_id,
    );
    await channel.send({
        components: [container, ...buildTicketControlComponents(ticket.id, ticket.customer_id)],
        flags,
    });

    const staffMentions = staffRoleIds.map((roleId) => `<@&${roleId}>`).join(' ');
    const contextLine = context ? `\n> Nội dung gần nhất: ${context}` : '';
    await channel.send({
        content: [
            staffMentions,
            '**YÊU CẦU HỖ TRỢ TỪ WEBSITE AI**',
            `> Ticket: \`${ticket.ticket_code}\``,
            `> Khách: <@${ticket.customer_id}>`,
            `> Liên hệ: **${contact}**${contextLine}`,
            '> Nguồn: Website / Cenar AI / Gặp Admin',
        ].filter(Boolean).join('\n'),
        allowedMentions: {
            roles: staffRoleIds,
            users: [ticket.customer_id],
        },
    });

    console.log(`[WEB-SUPPORT] Discord notified for ${ticket.ticket_code} channel=${channel.id} roles=${staffRoleIds.length}`);
    return channel;
}

async function ensureWebsiteSupportChannel(input) {
    const key = Number(input.ticket.id);
    let task = websiteSupportProvisioning.get(key);
    if (!task) {
        task = provisionWebsiteSupportChannel(input)
            .finally(() => websiteSupportProvisioning.delete(key));
        websiteSupportProvisioning.set(key, task);
    }
    return task;
}

async function resolveStoreOneInvite(client, configuredUrl) {
    const explicit = String(configuredUrl || process.env.DISCORD_INVITE_URL || '').trim();
    if (/^https:\/\/(discord\.gg|discord\.com\/invite)\/[\w-]+/i.test(explicit)) return explicit;
    if (storeInviteCache.url && storeInviteCache.expiresAt > Date.now()) return storeInviteCache.url;

    const cachedGuild = client?.guilds?.cache?.get(config.guildId);
    const fetchedGuild = !cachedGuild && client?.guilds?.fetch
        ? await client.guilds.fetch(config.guildId).catch(() => null)
        : null;
    const guild = cachedGuild || fetchedGuild;
    if (!guild) return '';

    const vanity = guild.vanityURLCode
        || (guild.fetchVanityData
            ? (await guild.fetchVanityData().catch(() => null))?.code
            : null);
    if (vanity) {
        storeInviteCache = { url: `https://discord.gg/${vanity}`, expiresAt: Date.now() + 15 * 60_000 };
        return storeInviteCache.url;
    }

    const invites = guild.invites?.fetch
        ? await guild.invites.fetch().catch(() => null)
        : null;
    const existing = invites
        ? [...invites.values()]
            .filter((invite) => !invite.temporary && (!invite.maxAge || invite.maxAge === 0) && (!invite.maxUses || invite.maxUses === 0))
            .sort((left, right) => Number(right.uses || 0) - Number(left.uses || 0))[0]
        : null;
    if (existing?.url) {
        storeInviteCache = { url: existing.url, expiresAt: Date.now() + 15 * 60_000 };
        return existing.url;
    }
    return '';
}

const hasApiKey = (req) => {
    const expected = process.env.BOT_API_KEY?.trim();
    return Boolean(expected) && safeEqual((req.header('x-bot-api-key') || '').trim(), expected);
};

/**
 * Middleware xác thực API key
 */
function requireApiKey(req, res, next) {
    const expectedKey = process.env.BOT_API_KEY?.trim();
    if (!expectedKey) {
        return res.status(503).json({
            ok: false,
            error: 'BOT_API_KEY chưa cấu hình trong .env',
        });
    }

    const providedKey = (req.header('x-bot-api-key') || req.header('X-Bot-Api-Key') || '').trim();
    if (!safeEqual(providedKey, expectedKey)) {
        return res.status(401).json({ ok: false, error: 'Unauthorized' });
    }

    next();
}

function canAccessCustomerResource(req, customerId, selfOnly = false) {
    const requestUserId = String(req.header('x-user-id') || '').trim();
    if (isWebAccountBanned(requestUserId)) return false;
    const role = String(req.header('x-user-role') || '').trim().toLowerCase();
    if (!selfOnly && (role === 'admin' || role === 'staff')) {
        const userId = String(req.header('x-user-id') || '').trim();
        const current = userId
            ? db.prepare('SELECT role FROM web_users WHERE id = ? LIMIT 1').get(userId)
            : null;
        if (current?.role === 'admin' || current?.role === 'staff') {
            const security = getAccountSecurity(userId);
            const version = String(req.header('x-session-version') || '0');
            if (/^\d{1,10}$/.test(version) && Number(version) === security.session_version
                && !getWebStaffMfaError(userId, req.header('x-admin-step-up'))) return true;
        }
    }
    const discordId = String(req.header('x-discord-id') || '').trim();
    const userId = String(req.header('x-user-id') || '').trim();
    const user = userId ? db.prepare('SELECT discord_id FROM web_users WHERE id = ?').get(userId) : null;
    const security = user ? getAccountSecurity(userId) : null;
    const version = String(req.header('x-session-version') || '0');
    if (!security || !/^\d{1,10}$/.test(version) || Number(version) !== security.session_version) return false;
    return Boolean(user?.discord_id && discordId === user.discord_id && customerId && discordId === String(customerId));
}

function presentCardTopupOrder(order) {
    if (!order) return null;
    const cardValue = Number(order.value) || Number(order.declared_value) || 0;
    const feePercent = order.fee_percent === null || order.fee_percent === undefined
        ? CARD_TOPUP_LEGACY_FEE_PERCENT
        : Number(order.fee_percent);
    return {
        request_id: order.request_id,
        telco: order.telco,
        declared_value: Number(order.declared_value) || 0,
        card_value: Number(order.value) || null,
        fee_percent: feePercent,
        expected_amount: calculateCardTopupCredit(cardValue, feePercent),
        credited_amount: Number(order.credited_amount) || null,
        status: order.status,
        message: order.message || null,
        source: order.source || 'DISCORD',
        created_at: order.created_at,
        updated_at: order.updated_at,
    };
}

/**
 * Helper: chạy SQL an toàn, trả {ok, data} hoặc {ok:false, error}
 */
function safeQuery(fn) {
    try {
        const data = fn();
        return { ok: true, data };
    } catch (e) {
        console.error('[BOT_API] DB error:', e);
        return { ok: false, error: 'Lỗi máy chủ nội bộ.' };
    }
}

// Preserve purchases under the existing Netflix SKU's earlier display names.
// Order names are historical snapshots and must not be rewritten for branding.
// A single indexed lookup per name, including the three historical Netflix aliases.
const PUBLIC_ORDER_PRODUCT_MATCH = `LOWER(TRIM(o.product_name)) IN (
    LOWER(TRIM(pc.name)),
    CASE WHEN pc.product_key = 'netflix-extra-1-month-renewable' THEN LOWER('Netflix Slot 1 Tháng (Ổn Định · Có Gia Hạn)') END,
    CASE WHEN pc.product_key = 'netflix-extra-1-month-renewable' THEN LOWER('Netflix Extra 1 Tháng (Ổn Định · Có Gia Hạn)') END,
    CASE WHEN pc.product_key = 'netflix-extra-1-month-renewable' THEN LOWER('Netflix Extra Premium 1 Tháng (Cá Nhân)') END
)`;

export const PUBLIC_PRODUCT_COLUMNS = `
    pc.id, pc.guild_id, pc.name, pc.description, pc.price, pc.duration_months,
    pc.service_type, pc.emoji, pc.is_active, pc.sort_order, pc.original_price,
    pc.product_key, pc.is_featured, pc.image_url, pc.warranty_policy, pc.activation_method, pc.quota_value, pc.quota_unit,
    (
      SELECT COUNT(*)
      FROM account_stock stock
      WHERE stock.status = 'AVAILABLE'
        AND UPPER(COALESCE(pc.activation_method, '')) != 'OWN_ACCOUNT'
        AND LOWER(stock.service_type) IN (LOWER(pc.name),
          CASE WHEN UPPER(pc.service_type) != 'AI' THEN LOWER(pc.service_type) END)
    ) AS stock_count,
    COALESCE((
      SELECT SUM(COALESCE(o.quantity, 1))
      FROM orders o
      WHERE o.status != 'CANCELLED'
        AND o.payment_status = 'PAID'
        AND ${PUBLIC_ORDER_PRODUCT_MATCH}
    ), 0) AS purchase_count,
    COALESCE((
      SELECT SUM(COALESCE(o.quantity, 1))
      FROM orders o
      WHERE o.status = 'COMPLETED'
        AND o.payment_status = 'PAID'
        AND ${PUBLIC_ORDER_PRODUCT_MATCH}
    ), 0) AS completed_purchase_count,
    (
      SELECT MAX(o.created_at)
      FROM orders o
      WHERE o.status != 'CANCELLED'
        AND o.payment_status = 'PAID'
        AND ${PUBLIC_ORDER_PRODUCT_MATCH}
    ) AS last_paid_at,
    COALESCE((
      SELECT COUNT(*) FROM feedbacks f
      WHERE f.is_visible = 1
        AND (f.product_id = pc.id OR LOWER(TRIM(f.product_name)) = LOWER(TRIM(pc.name)))
    ), 0) AS review_count,
    COALESCE((
      SELECT ROUND(AVG(f.stars), 1) FROM feedbacks f
      WHERE f.is_visible = 1
        AND (f.product_id = pc.id OR LOWER(TRIM(f.product_name)) = LOWER(TRIM(pc.name)))
    ), 0) AS average_rating
`;

function listPublicProducts() {
    const publishedProducts = readPublishedProducts(PUBLIC_PRODUCT_COLUMNS).map(publicSaleProduct);
    return isInternationalGuild(config.guildId) ? publishedProducts.map(internationalizeProduct) : publishedProducts;
}

function findPublicProduct(query) {
    const normalized = String(query || '').trim().toLowerCase();
    return listPublicProducts().find((product) => (
        String(product.id) === normalized
        || String(product.product_key || '').toLowerCase() === normalized
        || String(product.name || '').toLowerCase() === normalized
        || String(product.display_name || '').toLowerCase() === normalized
        || String(product.name || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') === normalized
    )) || null;
}

function normalizeProductName(value) {
    return String(value || '').trim().toLocaleLowerCase('vi');
}

function webReviewInput(req, res) {
    const customerId = String(req.header('x-discord-id') || '').trim();
    const webUserId = String(req.header('x-user-id') || '').trim();
    if (!isDiscordCustomerId(customerId)) {
        res.status(401).json({ ok: false, error: 'Vui lòng đăng nhập và liên kết Discord để đánh giá.' });
        return null;
    }
    if (!db.prepare('SELECT 1 FROM web_users WHERE id = ? AND discord_id = ?').get(webUserId, customerId)) {
        res.status(403).json({ ok: false, error: 'Danh tính Discord không còn khớp tài khoản.' });
        return null;
    }
    const stars = Number(req.body?.stars);
    const content = typeof req.body?.content === 'string' ? req.body.content.trim() : '';
    if (!Number.isInteger(stars) || stars < 1 || stars > 5) {
        res.status(400).json({ ok: false, error: 'Số sao phải từ 1 đến 5.' });
        return null;
    }
    if (content.length < 10 || content.length > 1000) {
        res.status(400).json({ ok: false, error: 'Nội dung đánh giá cần từ 10 đến 1000 ký tự.' });
        return null;
    }
    return { customerId, stars, content };
}

function recordWebReview(order, input, req, res, productId = null) {
    const updatedOrder = submitFeedback({
        orderCode: order.order_code, ...input, feedbackChannelId: 'WEB', productId,
    });
    scheduleFeedbackTicketAutoClose(updatedOrder);
    const review = db.prepare('SELECT * FROM feedbacks WHERE order_id = ?').get(order.id);
    return res.status(201).json({ ok: true, data: buildPublicFeedbackView(enrichFeedbackAuthor(review, req)) });
}

function webReviewError(error, res) {
    if (error.code === 'FEEDBACK_ALREADY_SUBMITTED') {
        return res.status(409).json({ ok: false, code: error.code, error: error.message });
    }
    console.error('[BOT_API] Review submit error:', error);
    return res.status(500).json({ ok: false, error: 'Không thể lưu đánh giá lúc này.' });
}

function enrichFeedbackAuthor(feedback, req) {
    const client = req.app.locals.discordClient;
    const member = client?.guilds?.cache?.get(config.guildId)?.members?.cache?.get(feedback.customer_id) || null;
    const cachedUser = member?.user || client?.users?.cache?.get(feedback.customer_id) || null;
    const webUser = db.prepare('SELECT display_name, discord_username, discord_avatar FROM web_users WHERE discord_id = ? LIMIT 1').get(feedback.customer_id);
    const customerName = member?.displayName || cachedUser?.username || webUser?.discord_username || webUser?.display_name || `Khách #${String(feedback.customer_id).slice(-4)}`;
    const customerAvatar = cachedUser?.displayAvatarURL?.({ size: 128 }) || (/^https:\/\//i.test(webUser?.discord_avatar || '') ? webUser.discord_avatar : null);
    return { ...feedback, customer_name: customerName, customer_avatar: customerAvatar };
}

/**
 * Register all /api/bot/* routes lên app Express
 */
export function registerBotApiRoutes(app) {
    const diskStatus = startHostingDiskMonitor();
    // CORS — allowlist (server-to-server callers không gửi Origin nên không bị chặn)
    const corsHandler = (req, res, next) => {
        if (applyCors(req, res, {
            methods: 'GET, POST, OPTIONS',
            headers: 'Content-Type, X-Bot-Api-Key, x-bot-api-key, X-Idempotency-Key, x-idempotency-key, '
                + 'X-User-Id, X-User-Role, X-Discord-Id, X-Session-Version, X-Admin-Step-Up, X-Auth-Time',
        })) return;
        next();
    };

    // ── HEALTH (PUBLIC & BOT) ───────────────────────────────────
    app.get(['/api/health', '/api/bot/health'], (req, res) => {
        const discordReady = Boolean(req.app.locals.discordClient?.isReady?.());
        const summary = {
            ok: discordReady,
            service: 'cenar-store-bot',
            hostingDisk: diskStatus(),
            // State and times only, so a stopped off-host copy is noticed.
            backup: getBackupHealth(),
            commitSha: runtimeCommitSha,
            discordReady,
            discordRateLimits: getDiscordRateLimitHealth(req.app.locals.discordClient),
            discordSafety: getDiscordSafetyHealth(req.app.locals.discordClient),
            supplierAutobuyOrders: getSupplierAutobuyOrderHealth(),
            telegramShop: getTelegramShopHealth(),
            uptime: Math.floor(process.uptime()),
            timestamp: Date.now(),
        };
        res.set('Cache-Control', 'no-store').status(discordReady ? 200 : 503);
        if (!hasApiKey(req)) {
            return res.json(publicStoreHealth(config.guildId === STORE_ONE_GUILD_ID ? 'store1' : 'store2', summary));
        }
        const permissions = getPermissionSummary(req.app.locals.discordClient, config.guildId);
        return res.json({
            ...summary,
            permissionChecks: permissions && { missing: permissions.missing.length,
                forumMissing: permissions.forumMissing?.length ?? null },
            verificationRequests: getOAuthRequestGuardHealth(),
            // Cached, status-only startup probe; reading health never calls
            // the supplier or changes the store's Discord readiness.
            supplierAutobuy: supplierAutobuyRuntime.getHealth(),
            supplierAutobuyPanel: getSupplierAutobuyPanelHealth(),
            supplierAutobuyCatalog: getSupplierCatalogHealth(),
            supplierAutobuyTicketNotices: getSupplierTicketOrderNoticeHealth(),
            supplierAutobuyDelivery: getSupplierAutobuyDeliveryHealth(),
            supplierAutobuyPaymentNotices: getSupplierPaymentNoticeHealth(),
            nitroPriceUpdate: getNitroPriceUpdateHealth(),
            leaderboard: getVinhDanhHealth(req.app.locals.discordClient),
            supplierAutobuySources: supplierAutobuyRuntime.getAllHealth?.(),
            supplierAutobuyCatalogs: { cdkvietnam: getSupplierCatalogHealth('cdkvietnam'), dopermind: getSupplierCatalogHealth('dopermind') },
            supplierAutobuyPanels: getSupplierAutobuyPanelsHealth(),
            botUi: { icons: getCoreEmojiPackStatus(req.app.locals.discordClient) },
            shopRelaunch: getShopRelaunchReleaseHealth(),
            compactSale: getCompactSaleReleaseHealth(),
            unpaidTicketPolicy: getPendingPaymentTicketPolicy(),
            // Aggregate-only media readiness; never expose extractor paths,
            // subprocess output, cookies or proxy credentials on public health.
            music: (() => {
                const status = getMusicRuntimeStatus();
                return {
                    ready: status.ready,
                    ffmpegAvailable: status.ffmpegAvailable,
                    ytDlpAvailable: status.ytDlpAvailable,
                    youtubeStreamMode: status.youtubeStreamMode,
                    daveAvailable: status.daveAvailable,
                    daveProtocolVersion: status.daveProtocolVersion,
                };
            })(),
            youtubeWarrantySync: getYoutubeWarrantySyncState(),
            customerRoleSync: getCustomerRoleSyncState(),
            memberRecovery: getMemberRecoveryHealth(),
            reminderRouting: getReminderRoutingHealth(),
            nitroBoard: config.guildId === STORE_ONE_GUILD_ID ? nitroBoardHealth() : undefined,
            premiumLayout: getPremiumLayoutHealth(),
            storeChannelRouting: getStoreChannelRoutingHealth(),
            feedbackTicketAutoClose: getFeedbackTicketAutoCloseStatus(),
            membershipPresentation: getMembershipPresentationStatus(req.app.locals.discordClient),
            bookingStore: bookingStoreSetupStatus(req.app.locals.discordClient),
            priceSync: getPriceSyncStatus(),
            marketingAutomation: { ...getMarketingPauseStatus(), priceBoardResendPaused: AUTOMATIC_PRICE_BOARD_PAUSED },
        });
    });

    // Tất cả route /api/bot/* require API key
    app.use('/api/bot', corsHandler, requireApiKey, (req, res, next) => {
        const userId = String(req.header('x-user-id') || '').trim();
        if (isWebAccountBanned(userId)) return rejectBannedWebAccount(res);
        // Auth login, linking, recovery and MFA setup must remain reachable
        // with the current session so an Admin/Staff account can enroll. Every
        // other authenticated staff request needs a fresh step-up proof.
        if (!String(req.path || '').startsWith('/auth/')) {
            const mfaError = getWebStaffMfaError(userId, req.header('x-admin-step-up'));
            if (mfaError) {
                const { status, ...body } = mfaError;
                return res.status(status).json({ ok: false, ...body });
            }
        }
        next();
    });

    // One authenticated, read-only readiness check. Avoid Discord REST calls,
    // supplier probes and the large diagnostic payload on every web request.
    app.get('/api/bot/ready', (req, res) => {
        const discordReady = Boolean(req.app.locals.discordClient?.isReady?.());
        const databaseReady = safeQuery(() => db.prepare('SELECT key FROM system_settings LIMIT 1').get()).ok;
        const ok = discordReady && databaseReady;
        res.set('Cache-Control', 'no-store');
        return res.status(ok ? 200 : 503).json({
            ok, discordReady, databaseReady, uptime: Math.floor(process.uptime()),
        });
    });

    app.get('/api/bot/catalog-publication-status', async (req, res) => {
        res.set('Cache-Control', 'no-store');
        try {
            const { getCatalogPublicationStatus } = await import('./catalogPublicationStatusService.js');
            const data = await getCatalogPublicationStatus(req.app.locals.discordClient);
            return res.json({ ok: true, data });
        } catch {
            return res.status(503).json({ ok: false, error: 'PUBLICATION_STATUS_UNAVAILABLE' });
        }
    });

    app.get('/api/bot/payment-audit/:code', async (req, res) => {
        const code = String(req.params.code || '').trim().toUpperCase();
        if (!/^CN_[A-Z0-9_-]{4,40}$/.test(code)) return res.status(400).json({ ok: false, error: 'INVALID_ORDER_CODE' });
        try {
            const { auditOrderPayment } = await import('./paymentIncidentAuditService.js');
            const data = await auditOrderPayment(code);
            if (!data) return res.status(404).json({ ok: false, error: 'ORDER_NOT_FOUND' });
            res.set('Cache-Control', 'no-store');
            return res.json({ ok: true, data });
        } catch {
            return res.status(503).json({ ok: false, error: 'AUDIT_UNAVAILABLE' });
        }
    });

    // Existing service-key middleware protects this operator-only projection.
    // Scans are paged and never contact providers, decrypt credentials or repair data.
    app.get('/api/bot/order-integrity-audit', async (req, res) => {
        const number = (name, fallback) => req.query[name] === undefined ? fallback
            : /^\d{1,16}$/.test(String(req.query[name])) ? Number(req.query[name]) : NaN;
        try {
            const { auditOrderIntegrityPage } = await import('./orderIntegrityAuditService.js');
            const data = auditOrderIntegrityPage(db, { afterId: number('after_id', 0),
                snapshotId: number('snapshot_id', null), limit: number('limit', 250) });
            res.set('Cache-Control', 'private, no-store');
            return res.json({ ok: true, data });
        } catch (error) {
            return res.status(error?.message === 'INVALID_AUDIT_PAGE' ? 400 : 503)
                .json({ ok: false, error: error?.message === 'INVALID_AUDIT_PAGE' ? 'INVALID_AUDIT_PAGE' : 'AUDIT_UNAVAILABLE' });
        }
    });

    // ── PRIVATE TRANSCRIPT ARCHIVE ──────────────────────────────
    // This endpoint is server-to-server. The browser only holds the random
    // capability token; BOT_API_KEY remains inside the website runtime.
    app.get('/api/bot/transcripts/:token', async (req, res) => {
        res.set('Cache-Control', 'private, no-store, max-age=0');
        res.set('X-Robots-Tag', 'noindex, nofollow, noarchive');
        try {
            const archive = await readTranscriptArchive(req.params.token, {
                client: req.app.locals.discordClient,
            });
            if (!archive) {
                return res.status(404).json({ ok: false, error: 'Transcript không tồn tại, đã hết hạn hoặc đã bị thu hồi.' });
            }
            return res.json({ ok: true, data: archive });
        } catch (error) {
            console.error('[TRANSCRIPT_API] Không thể đọc archive:', error.message);
            return res.status(503).json({ ok: false, error: 'Bản lưu đang tạm thời không khả dụng. Vui lòng thử lại sau.' });
        }
    });

    // ── YOUTUBE WARRANTY CUSTOMER FORM ───────────────────────────
    // Website gọi server-to-server bằng BOT_API_KEY; trình duyệt chỉ nhìn thấy
    // access token ngẫu nhiên trong URL, không bao giờ nhận API key của bot.
    app.get('/api/bot/youtube-warranty/:token', (req, res) => {
        const claim = getPublicYoutubeWarrantyClaim(req.params.token);
        res.set('Cache-Control', 'no-store');
        if (!claim) return res.status(404).json({ ok: false, error: 'Liên kết bảo hành không tồn tại hoặc đã hết hiệu lực.' });
        return res.json({ ok: true, data: claim });
    });

    app.post('/api/bot/youtube-warranty/:token', async (req, res) => {
        try {
            const claim = submitYoutubeWarrantyGmail(req.params.token, req.body?.gmail, {
                guidanceAccepted: req.body?.guidanceAccepted === true,
            });
            await refreshYoutubeWarrantyClaimNotification(req.app.locals.discordClient, claim.id).catch((error) => {
                console.error(`[YOUTUBE-WARRANTY] Không thể cập nhật panel sau khi khách gửi Gmail (${claim.claimCode}):`, error);
            });
            const publicClaim = getPublicYoutubeWarrantyClaim(req.params.token);
            return res.json({ ok: true, data: publicClaim, message: 'Shop đã nhận Gmail bảo hành của bạn.' });
        } catch (error) {
            const status = error?.code === 'NOT_FOUND' ? 404
                : error?.code === 'ALREADY_COMPLETED' || error?.code === 'CANCELLED' ? 409
                    : error?.code === 'GUIDANCE_REQUIRED' ? 400
                    : 400;
            return res.status(status).json({ ok: false, error: error?.message || 'Không thể lưu Gmail bảo hành.' });
        }
    });

    // ── PUBLIC SETTINGS ──────────────────────────────────────────
    app.get('/api/bot/settings', async (req, res) => {
        const result = safeQuery(() => {
            const rows = db.prepare('SELECT * FROM system_settings').all();
            const settings = {};
            rows.forEach(r => {
                if ([
                  'shop_name', 'shop_description', 'hotline', 
                  'discord_link', 'facebook_link', 'support_email', 
                  'maintenance_mode',
                  // JSON notes the owner writes in the web admin; the website validates and shows them.
                  'service_status'
                ].includes(r.key)) {
                    settings[r.key] = r.value;
                }
            });
            return settings;
        });
        if (result.ok) {
            const client = req.app.locals.discordClient;
            const guild = client?.guilds?.cache?.get(config.guildId);
            result.data.discord_link = await resolveStoreOneInvite(client, result.data.discord_link);
            result.data.guild_id = config.guildId;
            result.data.guild_name = guild?.name || config.storeName || 'Cenar Store';
            result.data.store = 'STORE_1';
        }
        res.json(result);
    });

    // ── STORE OWNER PROFILE — dữ liệu công khai, lấy qua kết nối bot ──
    app.get('/api/bot/owner-profile/:discordId', async (req, res) => {
        const discordId = String(req.params.discordId || '').trim();
        const configuredOwners = new Set([
            '1138315103821889566',
            ...String(process.env.ADMIN_DISCORD_IDS || '').split(','),
            ...String(process.env.OWNER_DISCORD_IDS || '').split(','),
        ].map((value) => value.trim()).filter(Boolean));

        if (!/^\d{15,22}$/.test(discordId) || !configuredOwners.has(discordId)) {
            return res.status(404).json({ ok: false, error: 'Không tìm thấy hồ sơ chủ shop.' });
        }

        try {
            const client = req.app.locals.discordClient;
            const user = await client?.users?.fetch(discordId, { force: true }).catch(() => null);
            if (!user) return res.status(503).json({ ok: false, error: 'Discord tạm thời không phản hồi.' });

            const guild = client.guilds?.cache?.get(config.guildId)
                || await client.guilds?.fetch?.(config.guildId).catch(() => null);
            const member = guild
                ? await guild.members?.fetch?.(discordId).catch(() => null)
                : null;

            return res.json({
                ok: true,
                data: {
                    id: user.id,
                    username: user.username,
                    display_name: member?.displayName || user.globalName || user.username,
                    avatar_url: user.displayAvatarURL({ size: 512, extension: 'webp' }),
                    banner_url: user.bannerURL?.({ size: 1024, extension: 'webp' }) || null,
                    account_created_at: user.createdAt?.toISOString?.() || null,
                    server_joined_at: member?.joinedAt?.toISOString?.() || null,
                    role_count: member?.roles?.cache?.filter?.((role) => role.id !== guild?.id)?.size || 0,
                    store_name: guild?.name || config.storeName || 'Cenar Store',
                },
            });
        } catch (error) {
            console.error('[BOT_API] Owner profile error:', error);
            return res.status(500).json({ ok: false, error: 'Không thể tải hồ sơ chủ shop.' });
        }
    });

    // ── AI KNOWLEDGE (read-only) — web AI chat đọc tài liệu huấn luyện ──
    app.get('/api/bot/discord-entitlement/:discordId', async (req, res) => {
        const discordId = String(req.params.discordId || '').trim();
        if (!/^\d{15,22}$/.test(discordId)) {
            return res.status(400).json({ ok: false, error: 'Invalid Discord ID' });
        }
        if (!canAccessCustomerResource(req, discordId)) {
            return res.status(403).json({ ok: false, error: 'Forbidden' });
        }

        const client = req.app.locals.discordClient;
        const guild = client?.guilds?.cache?.get(config.guildId)
            || (client?.guilds?.fetch ? await client.guilds.fetch(config.guildId).catch(() => null) : null);
        if (!guild) return res.status(503).json({ ok: false, error: 'Discord guild unavailable' });

        const member = guild.members?.cache?.get(discordId)
            || (guild.members?.fetch ? await guild.members.fetch(discordId).catch(() => null) : null);
        if (!member) return res.status(404).json({ ok: false, error: 'Discord member not found' });

        const eligibility = getDiscordNitroEligibility({
            member,
            userId: discordId,
            configuredRoleIds: config.nitroRoleIds,
            configuredUserIds: config.nitroUserIds,
        });
        res.set('Cache-Control', 'private, max-age=120');
        return res.json({ ok: true, data: { discordId, ...eligibility } });
    });

    app.get('/api/bot/ai-knowledge', (req, res) => {
        const result = safeQuery(() => ({ content: getAiKnowledge('WEB') }));
        res.json(result);
    });

    // Anonymous product counters, batched by the website server.
    app.post('/api/bot/funnel', (req, res) => {
        try {
            const saved = recordFunnel(db, req.body?.events);
            if (saved === null) return res.status(400).json({ ok: false, error: 'Dữ liệu đếm không hợp lệ.' });
            return res.json({ ok: true, data: { saved } });
        } catch (error) {
            console.error('[WEB-FUNNEL] Không lưu được số liệu:', error.message);
            return res.status(500).json({ ok: false, error: 'Không lưu được số liệu.' });
        }
    });

    // ── STATS — số liệu tổng để hiển thị web admin ────────────
    app.get('/api/bot/stats', (req, res) => {
        const result = safeQuery(() => {
            const stats = {
                total_orders: db.prepare("SELECT COUNT(*) as c FROM orders").get()?.c ?? 0,
                completed_orders: db.prepare("SELECT COUNT(*) as c FROM orders WHERE status = 'COMPLETED'").get()?.c ?? 0,
                pending_orders: db.prepare("SELECT COUNT(*) as c FROM orders WHERE status IN ('PENDING_PAYMENT', 'PROCESSING')").get()?.c ?? 0,
                cancelled_orders: db.prepare("SELECT COUNT(*) as c FROM orders WHERE status = 'CANCELLED'").get()?.c ?? 0,
                // Doanh thu: chỉ tính đơn đã PAID + không bị hủy
                total_revenue: getRevenueSummary(db).net,
                total_customers: db.prepare("SELECT COUNT(DISTINCT customer_id) as c FROM customer_profiles").get()?.c ?? 0,
                total_feedbacks: db.prepare("SELECT COUNT(*) as c FROM feedbacks WHERE is_visible = 1").get()?.c ?? 0,
                avg_rating: db.prepare("SELECT ROUND(AVG(stars), 2) as r FROM feedbacks WHERE is_visible = 1").get()?.r ?? null,
                today_orders: db.prepare(`
                    SELECT COUNT(*) as c FROM orders
                    WHERE date(created_at, '+7 hours') = date('now', '+7 hours')
                `).get()?.c ?? 0,
                today_revenue: (db.prepare(`
                    SELECT COALESCE(SUM(amount_paid), 0) as s FROM orders
                    WHERE payment_status = 'PAID'
                      AND status != 'CANCELLED'
                      AND date(paid_at, '+7 hours') = date('now', '+7 hours')
                `).get()?.s ?? 0) - (getRefundSummary(db).count ? db.prepare(`
                    SELECT COALESCE(SUM(refund_amount), 0) as s FROM order_refunds
                    WHERE voided_at IS NULL AND date(refunded_at, '+7 hours') = date('now', '+7 hours')
                `).get()?.s ?? 0 : 0),
            };
            return stats;
        });
        res.json(result);
    });

    // ── ORDERS — lọc theo customer hoặc all ───────────────────
    app.get('/api/bot/orders', (req, res) => {
        const { customer_id, status, limit = 50, offset = 0 } = req.query;
        const lim = Math.min(200, Math.max(1, parseInt(limit, 10) || 50));
        const off = Math.max(0, parseInt(offset, 10) || 0);

        const result = safeQuery(() => {
            let sql = `
                SELECT
                    order_code, guild_id, customer_id, product_id, product_name, quantity,
                    total_amount, amount_paid, payment_provider, payment_status,
                    payment_code, status, status_changed_at,
                    duration_months, duration_days, expiry_at,
                    paid_at, completed_at, delivered_at, created_at, updated_at, warranty_text
                FROM orders
                WHERE 1=1
            `;
            const params = {};
            if (customer_id) { sql += ` AND customer_id = @customer_id`; params.customer_id = String(customer_id); }
            if (status) { sql += ` AND status = @status`; params.status = String(status).toUpperCase(); }
            const self = customer_id && ownsInbox(req,String(customer_id));
            let extra = self ? " AND guild_id IN (@store,'WEB')" : '';
            if (self) params.store = config.guildId;
            if (req.query.code || req.query.view === 'warranty') {
                if (!self) return {rows:[],total:0,limit:lim,offset:off};
                if (req.query.code) {
                    extra += ' AND order_code=@code';
                    params.code = String(req.query.code).toUpperCase();
                }
                if (req.query.view === 'warranty') {
                    extra += " AND (status IN ('WARRANTY','WARRANTY_OPEN') OR warranty_completed_at IS NOT NULL OR (status='COMPLETED' AND datetime(expiry_at)>=datetime('now')))";
                }
            }
            sql += extra;
            if (req.query.view === 'warranty') sql += " ORDER BY (status IN ('WARRANTY','WARRANTY_OPEN')) DESC, status_changed_at DESC";
            else sql += ' ORDER BY created_at DESC, id DESC';
            sql += ' LIMIT @lim OFFSET @off';
            params.lim = lim;
            params.off = off;
            const rows = db.prepare(sql).all(params);

            // Total count cho pagination
            if (self) attachMemberCare(rows, req.app.locals.discordClient);
            let countSql = `SELECT COUNT(*) as c FROM orders WHERE 1=1`;
            const countParams = {};
            if (customer_id) { countSql += ` AND customer_id = @customer_id`; countParams.customer_id = String(customer_id); }
            if (status) { countSql += ` AND status = @status`; countParams.status = String(status).toUpperCase(); }
            if (params.code !== undefined) countParams.code = params.code;
            if (self) countParams.store = params.store;
            const total = db.prepare(countSql + extra).get(countParams)?.c ?? 0;

            return { rows, total, limit: lim, offset: off };
        });
        res.json(result);
    });

    // ── ORDER DETAIL — 1 đơn cụ thể ───────────────────────────
    app.get('/api/bot/orders/:code', async (req, res) => {
        const code = String(req.params.code || '').toUpperCase();
        let order;
        try {
            order = db.prepare(`SELECT * FROM orders WHERE order_code = ?`).get(code);
        } catch (e) {
            return res.json({ ok: false, error: 'Lỗi máy chủ nội bộ.' });
        }
        if (!order) return res.status(404).json({ ok: false, error: 'Không tìm thấy đơn' });

        // Tạo QR on-the-fly cho đơn cũ chưa có payment_qr_code
        if (!order.payment_qr_code && order.status === 'PENDING_PAYMENT' && order.guild_id) {
            try {
                const { getGuildConfig } = await import('./guildConfigService.js');
                const guildCfg = getGuildConfig(order.guild_id);
                let bankBin = config.vietqrBankBin || '970418';
                let accountNo = config.vietqrAccountNo || '';
                let accountName = config.vietqrAccountName || 'CREAM STORE';
                
                if (guildCfg?.bank_bin && guildCfg?.bank_account_no) {
                    bankBin = guildCfg.bank_bin;
                    accountNo = guildCfg.bank_account_no;
                    accountName = guildCfg.bank_account_name || 'CREAM STORE';
                }
                
                if (accountNo) {
                    const content = order.payment_code || order.order_code;
                    const qrUrl = `https://img.vietqr.io/image/${bankBin}-${accountNo}-compact2.png?amount=${order.total_amount}&addInfo=${encodeURIComponent(content)}&accountName=${encodeURIComponent(accountName)}`;
                    order.payment_qr_code = qrUrl;
                    const { savePaymentLinkData } = await import('./orderService.js');
                    savePaymentLinkData(order.order_code, { paymentLinkId: null, checkoutUrl: null, qrCode: qrUrl, qrUrl });
                }
            } catch (_) {}
        }

        const identity = {
            userId: String(req.header('x-user-id') || '').trim(),
            discordId: String(req.header('x-discord-id') || '').trim(),
            role: String(req.header('x-user-role') || '').trim().toLowerCase(),
        };
        const hasIdentity = Boolean(identity.userId || identity.discordId);
        const creator = identity.userId && db.prepare('SELECT id FROM web_users WHERE id = ?').get(identity.userId);
        const canAccess = hasIdentity && (canAccessCustomerResource(req, order.customer_id)
            || Boolean(creator && creator.id === order.created_by_id));
        if (hasIdentity && !canAccess) {
            return res.status(403).json({ ok: false, error: 'Forbidden' });
        }
        return res.json({
            ok: true,
            data: buildCustomerOrderView(order, {
                includeDelivery: canAccess,
                includeOwnership: canAccess,
                ...(canAccess ? { progress: getOrderProgress(order), refund: orderRefundStatus(order), reviewSubmitted: hasSubmittedFeedback(order) } : {}),
            }),
        });
    });

    app.post('/api/bot/orders/:code/review', (req, res) => {
        try {
            const input = webReviewInput(req, res);
            if (!input) return;
            const code = String(req.params.code || '').trim().toUpperCase();
            const order = getOrderByCode(code);
            if (!order || order.customer_id !== input.customerId) {
                return res.status(404).json({ ok: false, error: 'Không tìm thấy đơn hàng của bạn.' });
            }
            if (order.status !== 'COMPLETED') {
                return res.status(400).json({ ok: false, error: 'Chỉ đánh giá được đơn đã hoàn thành.' });
            }
            return recordWebReview(order, input, req, res);
        } catch (error) {
            return webReviewError(error, res);
        }
    });

    // ── CUSTOMER PROFILE — info + spending stats ──────────────
    const ownsInbox = (req, id) => config.guildId === STORE_ONE_GUILD_ID && /^\d{17,20}$/.test(id)
        && canAccessCustomerResource(req, id, true);
    registerCtvRoutes(app, { self: req => {
        const id = String(req.header('x-discord-id') || '');
        return ownsInbox(req, id) ? id : null;
    } });
    // The website's version of /telegram on Discord: a one-time button for the signed-in person's own orders.
    app.post('/api/bot/telegram/link', (req, res) => {
        const id = String(req.header('x-discord-id') || '');
        res.set('Cache-Control','private, no-store');
        if (!ownsInbox(req,id)) return res.status(403).json({ok:false,error:'Forbidden'});
        const username = getTelegramShopUsername();
        if (!username) return res.status(503).json({ok:false,error:'Bot Telegram của shop đang tạm nghỉ. Bạn thử lại sau ít phút nhé.'});
        const links = createTelegramLinks(db), linked = links.isLinked(id);
        const token = links.issue(id, req.app.locals.discordClient?.users?.cache?.get(id)?.username);
        return res.json({ok:true,data:{url:`https://t.me/${username}?start=l_${token}`,linked}});
    });
    app.post('/api/bot/customer/:discord_id/rewards', (req, res) => {
        const id = req.params.discord_id;
        res.set('Cache-Control','private, no-store');
        if (!ownsInbox(req,id)) return res.status(403).json({ok:false});
        try {
            return res.json({ok:true, ...updateRewards(config.guildId,id,req.body || {})});
        } catch (error) {
            if (error.code === 'MEMBER_REWARD_INVALID') return res.status(409).json({ok:false,error:error.message});
            return res.status(503).json({ok:false,error:'Không thể cập nhật quyền lợi. Hãy tải lại để kiểm tra.'});
        }
    });
    app.post('/api/bot/customer/:discord_id/nitro', (req, res) => {
        const id = req.params.discord_id;
        res.set('Cache-Control','private, no-store');
        if (!ownsInbox(req,id)) return res.status(403).json({ok:false});
        if (typeof req.body?.enabled !== 'boolean') return res.status(400).json({ok:false});
        if (!setNitroInbox(config.guildId,id,req.body.enabled)) return res.status(409).json({ok:false});
        return res.json({ok:true,enabled:req.body.enabled});
    });

    app.get('/api/bot/customer/:discord_id', async (req, res) => {
        const discordId = String(req.params.discord_id || '').trim();
        if (!discordId) return res.status(400).json({ ok: false, error: 'Thiếu discord_id' });
        if (!canAccessCustomerResource(req, discordId)) {
            return res.status(403).json({ ok: false, error: 'Forbidden' });
        }

        const result = safeQuery(() => {
            const profiles = db.prepare(`
                SELECT * FROM customer_profiles WHERE customer_id = ?
            `).all(discordId);

            const flags = db.prepare(`
                SELECT * FROM customer_flags WHERE customer_id = ?
            `).all(discordId);

            const recentOrders = db.prepare(`
                SELECT order_code, product_name, quantity, total_amount, amount_paid,
                       status, payment_status, created_at, completed_at
                FROM orders WHERE customer_id = ?
                ORDER BY created_at DESC LIMIT 10
            `).all(discordId);

            const stats = db.prepare(`
                SELECT
                    COUNT(*) as total_orders,
                    SUM(CASE WHEN status = 'COMPLETED' THEN 1 ELSE 0 END) as completed,
                    SUM(CASE WHEN status = 'CANCELLED' THEN 1 ELSE 0 END) as cancelled,
                    -- Tổng đã chi: đơn đã thanh toán, trừ đơn hủy và đơn đã hoàn tiền (giống cách tính hạng trên Discord)
                    COALESCE(SUM(CASE WHEN payment_status = 'PAID' AND status NOT IN ('CANCELLED', 'REFUNDED') THEN amount_paid ELSE 0 END), 0) as total_spent,
                    MAX(created_at) as last_order_at
                FROM orders WHERE customer_id = ?
            `).get(discordId);

            const activitySummary = getCustomerActivitySummary(null, discordId);
            const activities = getCustomerRecentActivities(discordId, 10);

            const membership = getCustomerMembershipProgress({
                total_spent: stats?.total_spent || 0,
                total_completed_orders: stats?.completed || 0,
                service_spent: activitySummary.serviceSpent,
                service_activity_count: activitySummary.activityCount,
            });
            return {
                discord_id: discordId,
                profiles,
                nitro: ownsInbox(req,discordId) ? memberNitro(config.guildId,discordId) : undefined,
                rewards: ownsInbox(req,discordId) ? memberRewards(config.guildId,discordId) : undefined,
                flags,
                recentOrders,
                activities,
                activitySummary,
                stats: {
                    ...stats,
                    order_spent: Number(stats?.total_spent || 0),
                    service_spent: activitySummary.serviceSpent,
                    service_activity_count: activitySummary.activityCount,
                    total_spent: membership.totalSpent,
                },
                membership: {
                    ...membership,
                    perks: MEMBER_ROLES.find(role => role.key === membership.current?.key)?.perks ?? [],
                    loyalty: db.prepare('SELECT points, lifetime_points FROM loyalty_points WHERE guild_id = ? AND customer_id = ?')
                        .get(config.guildId, discordId) ?? { points: 0, lifetime_points: 0 },
                },
            };
        });
        if (result.ok) {
            result.data.discordRoleSnapshot = await getCustomerDiscordRoleSnapshot(
                req.app.locals.discordClient,
                discordId,
            ).catch((error) => ({
                guildId: config.guildId,
                guildName: null,
                memberFound: false,
                roles: [],
                syncedAt: new Date().toISOString(),
                error: error.message,
            }));
        }
        res.json(result);
    });

    // ── FEEDBACKS — lấy review của customer hoặc all ────────
    app.get('/api/bot/feedbacks', async (req, res) => {
        try {
            const { customer_id, min_stars, offset = 0, q = '' } = req.query;
            const lim = feedbackLimit(req.query);
            const off = Math.min(10_000, Math.max(0, parseInt(offset, 10) || 0));
            const minStars = min_stars
                ? Math.min(5, Math.max(1, parseInt(min_stars, 10) || 1))
                : null;
            const search = String(q || '').trim().slice(0, 80);

            let whereSql = 'WHERE is_visible = 1';
            const params = {};
            if (customer_id) {
                whereSql += ' AND customer_id = @customer_id';
                params.customer_id = String(customer_id);
            }
            if (minStars) {
                whereSql += ' AND stars >= @min_stars';
                params.min_stars = minStars;
            }
            if (search) {
                // This route is public. Search only user-facing review fields;
                // order/customer identifiers must not become an oracle.
                whereSql += ' AND (content LIKE @search OR product_name LIKE @search)';
                params.search = `%${search}%`;
            }

            const total = db.prepare(`SELECT COUNT(*) AS total FROM feedbacks ${whereSql}`).get(params)?.total ?? 0;
            const sql = `
                SELECT id, guild_id, order_code, customer_id, product_id, product_name, stars, content, created_at, updated_at
                FROM feedbacks ${whereSql}
                ORDER BY created_at DESC, id DESC
                LIMIT @lim OFFSET @offset
            `;
            params.lim = lim;
            params.offset = off;
            const feedbacks = db.prepare(sql).all(params);

            const client = req.app.locals.discordClient;
            const guildId = config.guildId;
            const guild = client?.guilds?.cache?.get(guildId) || null;
            const customerIds = [...new Set(feedbacks.map((feedback) => feedback.customer_id))];
            const webUsers = new Map();
            const oauthUsers = new Map();

            if (customerIds.length > 0) {
                const placeholders = customerIds.map(() => '?').join(',');
                for (const row of db.prepare(`
                    SELECT discord_id, discord_username, discord_avatar
                    FROM web_users
                    WHERE discord_id IN (${placeholders})
                `).all(...customerIds)) {
                    webUsers.set(row.discord_id, row);
                }
                for (const row of db.prepare(`
                    SELECT discord_id, username, avatar
                    FROM oauth_backups
                    WHERE guild_id IN (?, '') AND discord_id IN (${placeholders})
                    ORDER BY CASE WHEN guild_id = ? THEN 0 ELSE 1 END
                `).all(guildId, ...customerIds, guildId)) {
                    if (!oauthUsers.has(row.discord_id)) oauthUsers.set(row.discord_id, row);
                }
            }

            const richFeedbacks = feedbacks.map((fb) => {
                let displayName = `Khách #${fb.customer_id.slice(-4)}`;
                let avatar = null;
                const member = guild?.members?.cache?.get(fb.customer_id) || null;
                const cachedUser = member?.user || client?.users?.cache?.get(fb.customer_id) || null;
                const webUser = webUsers.get(fb.customer_id);
                const oauthUser = oauthUsers.get(fb.customer_id);

                displayName = member?.displayName
                    || cachedUser?.username
                    || webUser?.discord_username
                    || oauthUser?.username
                    || displayName;
                avatar = cachedUser?.displayAvatarURL?.({ size: 128 })
                    || webUser?.discord_avatar
                    || (oauthUser?.avatar
                        ? `https://cdn.discordapp.com/avatars/${fb.customer_id}/${oauthUser.avatar}.webp?size=128`
                        : null);

                if (avatar && !/^https:\/\//i.test(avatar)) {
                    avatar = null;
                }

                return {
                    ...buildPublicFeedbackView({
                        ...fb,
                        customer_name: displayName,
                        customer_avatar: avatar,
                    }),
                };
            });

            res.json({ ok: true, data: richFeedbacks, total, limit: lim, offset: off });
        } catch (error) {
            console.error('[BOT_API] Feedbacks error:', error);
            res.status(500).json({ ok: false, error: error.message });
        }
    });

    // ── LEADERBOARD — Bảng xếp hạng tuần/tháng ──────────────────
    app.get('/api/bot/leaderboard', async (req, res) => {
        try {
            const period = req.query.period || 'weekly'; // weekly or monthly
            const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 10));
            const result = getLeaderboardRows(config.guildId, period, new Date(), limit);
            const rows = result.rows;

            const client = req.app.locals.discordClient;
            const guildId = config.guildId;
            let guild = null;
            if (client) {
                guild = client.guilds?.cache?.get(guildId)
                    || await client.guilds.fetch(guildId).catch(() => null);
            }

            const webUsers = rows.length
                ? new Map(db.prepare(`SELECT discord_id, discord_username, display_name, discord_avatar FROM web_users WHERE discord_id IN (${rows.map(() => '?').join(',')})`).all(...rows.map((row) => row.customer_id)).map((user) => [user.discord_id, user]))
                : new Map();

            const richRows = rows.map((row) => {
                let displayName = `Khách #${row.customer_id.slice(-4)}`;
                let avatar = null;
                const member = guild?.members?.cache?.get(row.customer_id) || null;
                const cachedUser = member?.user || client?.users?.cache?.get(row.customer_id) || null;
                const webUser = webUsers.get(row.customer_id);
                displayName = member?.displayName || cachedUser?.username || webUser?.discord_username || webUser?.display_name || displayName;
                avatar = cachedUser?.displayAvatarURL?.({ size: 128 })
                    || (/^https:\/\//i.test(webUser?.discord_avatar || '') ? webUser.discord_avatar : null);

                return {
                    customer_id: row.customer_id,
                    orders: row.orders,
                    total_spent: row.total_spent,
                    last_order_at: row.last_order_at,
                    customer_name: displayName,
                    customer_avatar: avatar
                };
            });

            // no-store is also set by the website client; these fields make the
            // active period visible in diagnostics instead of looking stale.
            res.set('Cache-Control', 'no-store, max-age=0');
            res.json({
                ok: true,
                data: richRows,
                meta: {
                    period: result.bounds.period,
                    period_label: result.bounds.label,
                    period_start: result.bounds.start,
                    period_end: result.bounds.end,
                    timezone: 'Asia/Ho_Chi_Minh',
                },
            });
        } catch (error) {
            console.error('[BOT_API] Leaderboard error:', error);
            res.status(500).json({ ok: false, error: error.message });
        }
    });


    // ── QUEST ASSIST — OAuth Discord, không thu token tài khoản ──────────
    app.get('/api/bot/quest-service/plans', (req, res) => {
        try {
            return res.json({ ok: true, data: listQuestPlans() });
        } catch (error) {
            console.error('[QUEST-SERVICE] List plans failed:', error);
            return res.status(500).json({ ok: false, error: 'Không thể tải bảng giá Quest lúc này.' });
        }
    });

    app.get('/api/bot/quest-service/requests', (req, res) => {
        try {
            const discordId = String(req.header('x-discord-id') || '').trim();
            if (!/^\d{15,22}$/.test(discordId)) {
                return res.status(401).json({ ok: false, error: 'Vui lòng đăng nhập và liên kết Discord.' });
            }
            if (!canAccessCustomerResource(req, discordId)) return res.status(403).json({ ok: false, error: 'Danh tính Discord không còn khớp tài khoản.' });
            return res.json({ ok: true, data: listCustomerQuestRequests(discordId) });
        } catch (error) {
            console.error('[QUEST-SERVICE] List customer requests failed:', error);
            return res.status(400).json({ ok: false, error: String(error?.message || 'Không thể tải yêu cầu Quest.') });
        }
    });

    app.get('/api/bot/quest-service/requests/:id', (req, res) => {
        try {
            const discordId = String(req.header('x-discord-id') || '').trim();
            if (!/^\d{15,22}$/.test(discordId)) {
                return res.status(401).json({ ok: false, error: 'Vui lòng đăng nhập và liên kết Discord.' });
            }
            if (!canAccessCustomerResource(req, discordId)) return res.status(403).json({ ok: false, error: 'Danh tính Discord không còn khớp tài khoản.' });
            const request = getQuestRequest(req.params.id, { customerDiscordId: discordId });
            if (!request) return res.status(404).json({ ok: false, error: 'Không tìm thấy yêu cầu Quest.' });
            return res.json({ ok: true, data: request });
        } catch (error) {
            console.error('[QUEST-SERVICE] Read customer request failed:', error);
            return res.status(400).json({ ok: false, error: String(error?.message || 'Không thể tải yêu cầu Quest.') });
        }
    });

    app.post('/api/bot/quest-service/requests', (req, res) => {
        try {
            const discordId = String(req.header('x-discord-id') || '').trim();
            const webUserId = String(req.header('x-user-id') || '').trim();
            if (!/^\d{15,22}$/.test(discordId) || !webUserId) {
                return res.status(401).json({ ok: false, error: 'Vui lòng đăng nhập và liên kết Discord.' });
            }
            const webUser = db.prepare('SELECT discord_username FROM web_users WHERE id = ? AND discord_id = ?').get(webUserId, discordId);
            if (!webUser) return res.status(403).json({ ok: false, error: 'Liên kết Discord không khớp tài khoản website.' });
            const request = createQuestRequest({
                clientRequestId: req.body?.clientRequestId,
                webUserId,
                discordId,
                discordUsername: webUser.discord_username,
                planCode: req.body?.planCode,
                questName: req.body?.questName,
                gameName: req.body?.gameName,
                rewardName: req.body?.rewardName,
                region: req.body?.region,
                questDeadlineAt: req.body?.questDeadlineAt,
                customerNote: req.body?.customerNote,
                relatedOrderCode: req.body?.relatedOrderCode,
            });
            return res.status(201).json({ ok: true, data: request });
        } catch (error) {
            console.error('[QUEST-SERVICE] Create request failed:', error);
            return res.status(400).json({ ok: false, error: String(error?.message || 'Không thể tạo yêu cầu Quest.') });
        }
    });

    // ── PRODUCTS — bảng giá sản phẩm bot bán ───────────────
    app.get('/api/bot/products', (req, res) => {
        const result = safeQuery(listPublicProducts);
        res.set({
            'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
            Pragma: 'no-cache',
            Expires: '0',
            'X-Cenar-Catalog-Version': PRICE_BOARD_VERSION,
        });
        res.json({
            ...result,
            catalogVersion: PRICE_BOARD_VERSION,
            productCount: result.ok && Array.isArray(result.data) ? result.data.length : 0,
            syncedAt: new Date().toISOString(),
        });
    });

    app.get('/api/bot/product-images/:filename', (req, res) => {
        const filename = String(req.params.filename || '');
        if (!/^[a-f0-9]{64}\.(?:png|jpe?g|webp)$/i.test(filename)) {
            return res.status(404).end();
        }
        const imageDir = path.resolve(path.dirname(db.name), 'product-images');
        const filePath = path.resolve(imageDir, filename);
        if (!filePath.startsWith(`${imageDir}${path.sep}`) || !fs.existsSync(filePath)) {
            return res.status(404).end();
        }
        res.set('Cache-Control', 'public, max-age=31536000, immutable');
        return res.sendFile(filePath);
    });

    app.get('/api/bot/products/:slugOrId/reviews', (req, res) => {
        try {
            const product = findPublicProduct(req.params.slugOrId);
            if (!product) return res.status(404).json({ ok: false, error: 'Sản phẩm không tồn tại' });
            const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 20));
            const reviews = db.prepare(`
                SELECT id, guild_id, order_code, customer_id, product_id, product_name, stars, content, created_at, updated_at
                FROM feedbacks
                WHERE is_visible = 1
                  AND (product_id = ? OR LOWER(TRIM(product_name)) = LOWER(TRIM(?)))
                ORDER BY created_at DESC
                LIMIT ?
            `).all(product.id, product.name, limit)
                .map((review) => buildPublicFeedbackView(enrichFeedbackAuthor(review, req)));
            return res.json({ ok: true, data: reviews });
        } catch (error) {
            console.error('[BOT_API] Product reviews error:', error);
            return res.status(500).json({ ok: false, error: 'Không thể tải đánh giá sản phẩm.' });
        }
    });

    app.post('/api/bot/products/:slugOrId/reviews', (req, res) => {
        try {
            const input = webReviewInput(req, res);
            if (!input) return;
            const product = findPublicProduct(req.params.slugOrId);
            if (!product) return res.status(404).json({ ok: false, error: 'Sản phẩm không tồn tại' });

            const requestedOrderCode = String(req.body?.order_code || '').trim().toUpperCase();

            const order = requestedOrderCode
                ? db.prepare(`SELECT * FROM orders WHERE order_code = ? AND customer_id = ? AND status = 'COMPLETED' LIMIT 1`).get(requestedOrderCode, input.customerId)
                : db.prepare(`
                    SELECT o.* FROM orders o
                    WHERE o.customer_id = ? AND o.status = 'COMPLETED'
                      AND LOWER(TRIM(o.product_name)) = LOWER(TRIM(?))
                      AND o.feedback_submitted_at IS NULL
                      AND NOT EXISTS (
                        SELECT 1 FROM feedbacks f
                        WHERE f.order_id = o.id OR (f.guild_id = o.guild_id AND f.order_code = o.order_code)
                      )
                    ORDER BY COALESCE(o.completed_at, o.created_at) DESC LIMIT 1
                  `).get(input.customerId, product.name);
            if (!order || normalizeProductName(order.product_name) !== normalizeProductName(product.name)) {
                return res.status(403).json({ ok: false, error: 'Bạn cần một đơn hoàn thành của sản phẩm này để gửi đánh giá.' });
            }
            return recordWebReview(order, input, req, res, product.id);
        } catch (error) {
            return webReviewError(error, res);
        }
    });

    // ── PRODUCT DETAIL BY SLUG OR ID ─────────────────────────
    app.get('/api/bot/products/:slugOrId', (req, res) => {
        const query = String(req.params.slugOrId || '').trim();
        const result = safeQuery(() => findPublicProduct(query));
        if (!result.ok) return res.status(500).json(result);
        if (!result.data) {
            return res.status(404).json({ ok: false, error: 'Sản phẩm không tồn tại' });
        }
        res.json({ ok: true, data: result.data });
    });

    // ── TOP CUSTOMERS — top N khách mua nhiều ─────────────
    app.get('/api/bot/top-customers', (req, res) => {
        const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 10));
        const result = safeQuery(() =>
            db.prepare(`
                SELECT customer_id,
                       COUNT(*) as orders,
                       COALESCE(SUM(amount_paid), 0) as total_spent,
                       MAX(created_at) as last_order_at
                FROM orders
                WHERE payment_status = 'PAID'
                  AND status NOT IN ('CANCELLED', 'REFUNDED')
                GROUP BY customer_id
                ORDER BY total_spent DESC
                LIMIT ?
            `).all(limit)
        );
        res.json(result);
    });

    // ── TOP PRODUCTS — top sản phẩm bán chạy ───────────────
    app.get('/api/bot/top-products', (req, res) => {
        const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 10));
        const result = safeQuery(() =>
            db.prepare(`
                SELECT product_name,
                       COUNT(*) as total_orders,
                       SUM(quantity) as total_qty,
                       COALESCE(SUM(amount_paid), 0) as total_revenue
                FROM orders
                WHERE payment_status = 'PAID'
                  AND status != 'CANCELLED'
                GROUP BY product_name
                ORDER BY total_orders DESC
                LIMIT ?
            `).all(limit)
        );
        res.json(result);
    });

    // ── WALLET API — Ví điện tử ───────────────
    app.get('/api/bot/wallet/:customerId', async (req, res) => {
        const customerId = req.params.customerId;
        if (!canAccessCustomerResource(req, customerId)) {
            return res.status(403).json({ ok: false, error: 'Forbidden' });
        }
        const guildId = config.guildId;
        try {
            const { getWalletBalance, getWalletTransactions } = await import('./walletService.js');
            const balance = getWalletBalance(guildId, customerId);
            const transactions = getWalletTransactions(guildId, customerId, 20);
            res.json({ ok: true, data: { balance, transactions } });
        } catch (e) {
            console.error('[WALLET GET]', e);
            res.status(500).json({ ok: false, error: 'Lỗi máy chủ nội bộ.' });
        }
    });

    app.post('/api/bot/wallet/topup', async (req, res) => {
        const customerId = String(req.body?.customerId || '').trim();
        const amount = Number(req.body?.amount);
        if (!canAccessCustomerResource(req, customerId)) {
            return res.status(403).json({ ok: false, error: 'Forbidden' });
        }
        if (!customerId || !Number.isSafeInteger(amount) || amount < 10000 || amount > 100000000) {
            return res.status(400).json({ ok: false, error: 'Số tiền phải từ 10.000đ đến 100.000.000đ' });
        }
        const guildId = config.guildId;
        try {
            const { createTopupCheckout } = await import('./walletService.js');
            const data = await createTopupCheckout(guildId, customerId, amount);
            res.json({ ok: true, data });
        } catch (e) {
            console.error('[WALLET TOPUP]', e);
            res.status(500).json({ ok: false, error: 'Lỗi tạo đơn nạp tiền PayOS' });
        }
    });

    // ── CARD TOP-UP — đồng bộ provider và ví với Discord bot ──
    app.get('/api/bot/card-topup/options', async (req, res) => {
        try {
            const data = await getCardTopupOptions(config.guildId);
            res.set('Cache-Control', 'no-store, max-age=0');
            return res.json({ ok: true, data });
        } catch (error) {
            console.error('[CARD TOPUP OPTIONS]', error.message);
            return res.status(503).json({ ok: false, error: 'Bảng mệnh giá đang tạm thời gián đoạn.' });
        }
    });

    app.post('/api/bot/card-topup', async (req, res) => {
        const customerId = String(req.body?.customerId || '').trim();
        const telco = String(req.body?.telco || '').trim().toUpperCase();
        const code = String(req.body?.code || '').trim();
        const serial = String(req.body?.serial || '').trim();
        const declaredValue = Number(req.body?.declaredValue);
        if (!canAccessCustomerResource(req, customerId)) {
            return res.status(403).json({ ok: false, error: 'Forbidden' });
        }
        if (!/^\d{15,22}$/.test(customerId)) {
            return res.status(400).json({ ok: false, error: 'Tài khoản chưa liên kết Discord.' });
        }

        try {
            const options = await getCardTopupOptions(config.guildId);
            const telcoOption = options.telcos.find((item) => item.code === telco);
            const denomination = telcoOption?.denominations.find((item) => item.value === declaredValue);
            if (!denomination) {
                return res.status(400).json({ ok: false, error: 'Nhà mạng hoặc mệnh giá không được hỗ trợ.' });
            }

            const result = await submitChargingCard(
                config.guildId,
                customerId,
                telco,
                code,
                serial,
                declaredValue,
                { source: 'WEBSITE', feePercent: denomination.fee_percent },
            );
            const order = getChargingOrder(result.request_id);
            res.set('Cache-Control', 'no-store, max-age=0');
            return res.status(202).json({ ok: true, data: presentCardTopupOrder(order) });
        } catch (error) {
            const message = String(error?.message || 'Không thể gửi thẻ lúc này.');
            const duplicate = message.includes('đã được gửi');
            console.error('[CARD TOPUP SUBMIT]', message);
            return res.status(duplicate ? 409 : 400).json({ ok: false, error: message });
        }
    });

    app.get('/api/bot/card-topup/:requestId', (req, res) => {
        const requestId = String(req.params.requestId || '').trim();
        if (!/^[a-f0-9]{20}$/i.test(requestId)) {
            return res.status(400).json({ ok: false, error: 'Mã giao dịch không hợp lệ.' });
        }
        const order = getChargingOrder(requestId);
        if (!order) return res.status(404).json({ ok: false, error: 'Không tìm thấy giao dịch.' });
        if (!canAccessCustomerResource(req, order.customer_id)) {
            return res.status(403).json({ ok: false, error: 'Forbidden' });
        }
        res.set('Cache-Control', 'no-store, max-age=0');
        return res.json({ ok: true, data: presentCardTopupOrder(order) });
    });

    // ── WEB ORDERS — nhận đơn hàng từ website ──────────────
    app.post('/api/bot/web-orders', async (req, res) => {
        if (process.env.WEB_CHECKOUT_ENABLED !== 'true') {
            return res.status(503).json({
                ok: false,
                code: 'CHECKOUT_MAINTENANCE',
                error: 'Web checkout đang tạm khóa để hoàn tất kiểm tra giá và thanh toán.',
            });
        }
        try {
            const { items } = req.body;
            if (!Array.isArray(items) || items.length !== 1) {
                return res.status(400).json({ ok: false, error: 'Mỗi lần checkout chỉ hỗ trợ một sản phẩm.' });
            }

            const customerId = String(req.header('x-discord-id') || '').trim();
            if (!/^\d{15,22}$/.test(customerId)) {
                return res.status(401).json({ ok: false, error: 'Discord login is required.' });
            }
            if (!canAccessCustomerResource(req, customerId)) {
                return res.status(403).json({ ok: false, error: 'Danh tính hoặc phiên đăng nhập không còn khớp tài khoản website.' });
            }
            const requestId = String(req.header('x-idempotency-key') || '').trim();
            if (!/^[A-Za-z0-9_-]{16,100}$/.test(requestId)) {
                return res.status(400).json({ ok: false, code: 'IDEMPOTENCY_KEY_REQUIRED', error: 'Mã yêu cầu checkout không hợp lệ.' });
            }

            const requestedItem = items[0] || {};
            const requestedProductId = String(requestedItem.id || requestedItem.product_id || '').trim();
            const quantity = Number(items[0]?.quantity ?? items[0]?.qty);
            if (!requestedProductId || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 10) {
                return res.status(400).json({ ok: false, error: 'Sản phẩm hoặc số lượng không hợp lệ.' });
            }

            const isDiscordCollectible = String(requestedItem.kind || '').toUpperCase() === 'DISCORD_COLLECTIBLE';
            let catalogProduct;
            let collectibleMetadata = null;
            if (isDiscordCollectible) {
                const label = String(requestedItem.label || '').trim().replace(/[\r\n<>]/g, ' ').slice(0, 100);
                const collectibleType = String(requestedItem.collectibleType || '').trim().toLowerCase();
                const originalPrice = Number(requestedItem.discordOriginalPrice);
                const nitroEligible = requestedItem.nitroEligible === true;
                const bundle = collectibleType === 'bundles'
                    ? getDiscordBundleQuote(requestedItem.bundleComponents, nitroEligible)
                    : null;
                const unitPrice = collectibleType === 'bundles'
                    ? (bundle?.originalPrice === originalPrice ? bundle.shopPrice : null)
                    : getDiscordCollectibleShopPrice(originalPrice, nitroEligible);
                if (!/^\d{15,22}$/.test(requestedProductId) || !label || !['decorations', 'effects', 'nameplates', 'frames', 'bundles'].includes(collectibleType)) {
                    return res.status(400).json({ ok: false, error: 'Collectible Discord không hợp lệ.' });
                }
                if (quantity !== 1) {
                    return res.status(400).json({ ok: false, error: 'Mỗi đơn Decor chỉ hỗ trợ một collectible.' });
                }
                if (!unitPrice) {
                    return res.status(409).json({ ok: false, code: 'DECOR_PRICE_UNAVAILABLE', error: 'Bậc giá Decor này chưa được cấu hình.' });
                }
                const productUrl = discordCollectibleUrl(requestedProductId);
                catalogProduct = {
                    id: requestedProductId,
                    name: `Discord Decor - ${label}`,
                    price: unitPrice,
                    duration_months: 120,
                };
                collectibleMetadata = {
                    skuId: requestedProductId,
                    productUrl,
                    originalPrice,
                    nitroEligible,
                    collectibleType,
                };
            } else {
                catalogProduct = db.prepare(`
                    SELECT id, name, price, duration_months, product_key, guild_id, service_type, ctv_price
                    FROM product_catalog
                    WHERE id = ? AND is_active = 1
                    LIMIT 1
                `).get(requestedProductId);
            }
            if (isCatalogProductPaused(catalogProduct)) {
                return res.status(409).json({
                    ok: false,
                    code: 'PRODUCT_TEMPORARILY_PAUSED',
                    error: 'Spotify đang tạm ngưng nhận đơn mới để rà soát nguồn hàng. Các đơn cũ vẫn được hỗ trợ trong ticket.',
                });
            }
            if (isGeminiSalePaused(catalogProduct)) {
                return res.status(409).json({ ok: false, code: 'PRODUCT_PAUSED', error: GEMINI_PAUSE_NOTICE });
            }
            let unitPrice = Number(catalogProduct?.price);
            if (!catalogProduct || !Number.isFinite(unitPrice) || unitPrice <= 0) {
                return res.status(400).json({ ok: false, error: 'Sản phẩm không thể checkout trực tuyến.' });
            }
            // Collaborators pay the collaborator price here too, like on Discord.
            const ctvPrice = Number(catalogProduct.ctv_price), hasCtvPrice = !collectibleMetadata && ctvPrice > 0 && ctvPrice < unitPrice;
            const buysAsCtv = hasCtvPrice && ownsInbox(req, customerId) && await hasLiveCtvRole(config.guildId, customerId, req.app.locals.discordClient);
            const retailPrice = unitPrice;
            if (buysAsCtv) unitPrice = ctvPrice;

            if (isClaudeProProduct(catalogProduct)) {
                const termsAccepted = req.body.claudeTermsAccepted === true;
                const termsVersion = String(req.body.claudeTermsVersion || '').trim();
                if (!termsAccepted || termsVersion !== CLAUDE_PRO_TERMS_VERSION) {
                    return res.status(409).json({
                        ok: false,
                        code: 'CLAUDE_TERMS_REQUIRED',
                        error: 'Vui lòng đọc và xác nhận điều khoản Claude Pro trước khi thanh toán.',
                    });
                }
                acceptClaudeProTerms({
                    guildId: config.guildId,
                    customerId,
                    productKey: catalogProduct.product_key,
                });
            }

            let totalAmount = unitPrice * quantity;
            if (!Number.isSafeInteger(totalAmount) || totalAmount <= 0) {
                return res.status(400).json({ ok: false, error: 'Tổng tiền không hợp lệ.' });
            }

            const requestedProvider = String(req.body.paymentProvider || 'VIETQR').trim().toUpperCase();
            if (!['VIETQR', 'PAYOS', 'WALLET'].includes(requestedProvider)) {
                return res.status(400).json({ ok: false, error: 'Phương thức thanh toán chưa được hỗ trợ.' });
            }
            const paymentProvider = requestedProvider;
            const birthday = req.body.birthdayCode;
            if (birthday !== undefined && (!ownsInbox(req,customerId) || typeof birthday !== 'string' || !/^BD-[A-F0-9]{16}$/.test(birthday))) {
                return res.status(409).json({ok:false,code:'MEMBER_REWARD_INVALID',error:'Mã sinh nhật không hợp lệ.'});
            }
            const contact = typeof req.body.contact === 'string' ? req.body.contact.trim().slice(0, 100) : '';
            const customerNote = typeof req.body.note === 'string' ? req.body.note.trim().slice(0, 1_000) : '';
            const collectibleQuotePrice = Number.isSafeInteger(requestedItem.expected_price) ? requestedItem.expected_price : unitPrice;
            const note = collectibleMetadata
                ? [
                    customerNote,
                    `Discord SKU: ${collectibleMetadata.skuId}`,
                    `Link Discord: ${collectibleMetadata.productUrl}`,
                    `Giá Discord: ${collectibleMetadata.originalPrice.toLocaleString('vi-VN')}đ`,
                    `Giá Cenar: ${collectibleQuotePrice.toLocaleString('vi-VN')}đ`,
                    `Nitro Boost: ${collectibleMetadata.nitroEligible ? 'Có' : 'Không'}`,
                  ].filter(Boolean).join('\n').slice(0, 1_000)
                : customerNote;
            // A quote is a new-order precondition, not a reason to replace an
            // existing invoice on retry. Keep legacy idempotency hashes stable.
            const requestHash = createHash('sha256').update(JSON.stringify({
                customerId,
                requestedProductId,
                quantity,
                paymentProvider,
                contact,
                note,
                deliveryEmail: String(req.body.deliveryEmail || '').trim().slice(0, 200),
                deliveryPhone: String(req.body.deliveryPhone || '').trim().slice(0, 30),
                collectibleMetadata,
                ...(birthday ? {birthday} : {}),
            })).digest('hex');
            
            // Lấy db helpers và orderService
            const { generateUniqueOrderCode, createOrder, getOrderByCode, saveOrderLogMessage } = await import('./orderService.js');
            
            const firstItem = catalogProduct;
            const nitroPricing = await import('../config/nitroPricing202611.js');
            if (nitroPricing.isNitroRenewalProduct(firstItem) && !nitroPricing.hasPriorNitroPurchase(db, customerId)) {
                return res.status(403).json({ ok: false, code: 'NOT_ELIGIBLE', error: nitroPricing.NITRO_RENEWAL_NOT_ELIGIBLE });
            }
            
            // Xử lý duration_months, tránh undefined/null
            let durationMonths = firstItem.duration_months;
            if (durationMonths == null || isNaN(durationMonths)) {
                durationMonths = null;
            } else {
                durationMonths = parseInt(durationMonths, 10);
            }
            
            const guildId = config.guildId;
            const { getGuildConfig } = await import('./guildConfigService.js');
            const guildConfig = getGuildConfig(guildId);

            // Giữ một channel ID placeholder để phần DB + thanh toán hoàn tất
            // ngay. Kênh Discord được provision sau khi đã trả response cho web,
            // tránh website timeout trong lúc Discord API chậm.
            let orderCode = null;
            let channelId = null;
            let ticketId = 0;
            let discordChannel = null;
            let customerLabel = null;
            let order = null;
            let reusedRequest = false;

            const requireTicketService = await import('./ticketService.js');
            const createOrReuseOrder = db.transaction(() => {
                const existing = db.prepare(`SELECT request_hash, order_code FROM checkout_requests
                    WHERE customer_id = ? AND request_id = ?`).get(customerId, requestId);
                if (existing) {
                    if (existing.request_hash !== requestHash) {
                        const conflict = new Error('Mã checkout đã được dùng cho nội dung khác.');
                        conflict.code = 'IDEMPOTENCY_CONFLICT';
                        throw conflict;
                    }
                    const existingOrder = getOrderByCode(existing.order_code);
                    if (!existingOrder) throw new Error('Đơn checkout cũ không còn tồn tại.');
                    return { order: existingOrder, reused: true };
                }

                // New CapCut orders require the exact price the customer confirmed.
                // This transaction runs after async imports; retries above retain their
                // historical order snapshot even when today's catalog price changed.
                if (collectibleMetadata && requestedItem.expected_price !== unitPrice) {
                    const error = new Error('Giá Decor đã thay đổi. Vui lòng thêm lại sản phẩm từ Discord Studio.');
                    error.code = 'DECOR_PRICE_CHANGED';
                    error.currentPrice = unitPrice;
                    throw error;
                }

                if (isCapcutProduct(catalogProduct)) {
                    unitPrice = getCapcutWebCheckoutPrice(catalogProduct.id, requestedItem.expected_price, buysAsCtv);
                    totalAmount = unitPrice * quantity;
                }

                // The cart still shows the other price: the buyer just became, or is no longer, a collaborator.
                if (hasCtvPrice && requestedItem.expected_price === (buysAsCtv ? retailPrice : ctvPrice)) {
                    throw Object.assign(new Error('Giá sản phẩm vừa cập nhật. Hãy kiểm tra giá mới rồi xác nhận lại.'),
                        { code: 'PRICE_CHANGED', current_price: unitPrice, product_id: catalogProduct.id });
                }

                const newOrderCode = generateUniqueOrderCode();
                if (birthday) {
                    if (requestedItem.expected_price !== unitPrice) {
                        throw Object.assign(new Error('Giá đã thay đổi. Hãy kiểm tra giỏ hàng.'),{code:'MEMBER_REWARD_INVALID'});
                    }
                    totalAmount = applyBirthday(guildId,customerId,birthday,totalAmount,newOrderCode);
                }
                if (paymentProvider === 'WALLET') {
                    const balance = Number(db.prepare(`SELECT wallet_balance FROM customer_profiles
                        WHERE guild_id = ? AND customer_id = ?`).get(guildId, customerId)?.wallet_balance || 0);
                    if (balance < totalAmount) {
                        const insufficient = new Error('Số dư ví không đủ.');
                        insufficient.name = 'WalletPaymentError';
                        insufficient.code = 'INSUFFICIENT_BALANCE';
                        throw insufficient;
                    }
                }

                const placeholderChannelId = `web-${newOrderCode.toLowerCase().replace('_', '-')}`;
                const { createTicket } = requireTicketService;
                const ticket = createTicket({
                    guildId,
                    channelId: placeholderChannelId,
                    customerId,
                    openedById: customerId,
                    ticketType: 'ORDER',
                    relatedOrderCode: newOrderCode,
                    supportSource: 'WEBSITE_ORDER',
                    clientRequestId: `checkout:${customerId}:${requestId}`,
                });
                const created = createOrder({
                    orderCode: newOrderCode,
                    guildId,
                    ticketId: ticket.id,
                    ticketChannelId: placeholderChannelId,
                    customerId,
                    productId: Number.isSafeInteger(Number(firstItem.id)) ? Number(firstItem.id) : null,
                    productName: firstItem.name,
                    serviceType: firstItem.service_type,
                    quantity,
                    totalAmount,
                    durationMonths,
                    durationDays: aiProductSubscriptionDuration(firstItem).days,
                    note: note || '',
                    orderLogChannelId: guildConfig?.order_log_channel_id || placeholderChannelId || 'default_log',
                    createdById: customerId,
                    discordSkuId: collectibleMetadata?.skuId || null,
                    discordProductUrl: collectibleMetadata?.productUrl || null,
                    discordOriginalPrice: collectibleMetadata?.originalPrice || null,
                    discordNitroEligible: collectibleMetadata?.nitroEligible || false,
                });
                db.prepare(`INSERT INTO checkout_requests
                    (customer_id, request_id, request_hash, order_code, created_at)
                    VALUES (?, ?, ?, ?, ?)`).run(customerId, requestId, requestHash, newOrderCode, nowIso());
                // Website purchases wait for staff in their live ticket.
                // Reused checkout requests preserve their historical mode.
                db.prepare("UPDATE orders SET fulfillment_mode='MANUAL' WHERE order_code=?").run(created.order_code);
                return { order: getOrderByCode(created.order_code), reused: false };
            });
            const created = createOrReuseOrder.immediate();
            order = created.order;
            reusedRequest = created.reused;
            if (!reusedRequest && ownsInbox(req, customerId)) {
                if (typeof req.body.refCode === 'string') bindReferral({ guildId, customerId, code: req.body.refCode, source: 'WEBSITE' });
                attachReferral(order);
            }
            // Never recalculate a reused invoice or wallet debit at today's price.
            totalAmount = Number(order.total_amount);
            orderCode = order.order_code;
            ticketId = order.ticket_id;
            channelId = order.ticket_channel_id;
            let currentOrder = order;
            let payment_qr_code = null;
            let finalStatus = order.status;

             let payment_checkout_url = null;

             if (paymentProvider === 'WALLET') {
                // Trừ ví + ghi ledger + xác nhận đơn trong một transaction duy nhất.
                const { payOrderWithWallet, cancelOrder } = await import('./orderService.js');
                let walletPayment;
                try {
                    walletPayment = payOrderWithWallet({
                        orderCode,
                        guildId,
                        customerId,
                        amount: totalAmount,
                    });
                } catch (walletError) {
                    cancelOrder(orderCode, `Thanh toán ví thất bại: ${walletError.code || 'UNKNOWN'}`);
                    const { closeTicket } = await import('./ticketService.js');
                    closeTicket(ticketId, 'SYSTEM_WALLET');
                    throw walletError;
                }
                currentOrder = walletPayment.order;
                finalStatus = currentOrder.status;
            } else {
                // Nếu cấu hình chính là PAYOS
                if (config.paymentProvider === 'PAYOS') {
                    try {
                        const { createOrLoadPayOSLink } = await import('./paymentService.js');
                        // Lấy đầy đủ bản ghi order vừa tạo
                        const payosOrder = await createOrLoadPayOSLink(order);
                        payment_checkout_url = payosOrder.payment_checkout_url || payosOrder.payment_qr_url;
                        payment_qr_code = payosOrder.payment_qr_code;
                    } catch (err) {
                        const freshInvoice = db.prepare('SELECT * FROM orders WHERE order_code=?').get(order.order_code);
                        const identityChanged = !freshInvoice || freshInvoice.guild_id !== order.guild_id
                            || freshInvoice.customer_id !== order.customer_id || freshInvoice.fulfillment_mode !== order.fulfillment_mode
                            || freshInvoice.total_amount !== order.total_amount
                            || freshInvoice.quantity !== order.quantity || freshInvoice.payos_order_code !== order.payos_order_code;
                        const guardedCode = ['PAYMENT_RECONCILIATION_REQUIRED', 'PAYMENT_IDENTITY_MISMATCH'].includes(err?.code)
                            ? err.code : identityChanged ? 'PAYMENT_IDENTITY_MISMATCH'
                            : freshInvoice.payment_link_id || freshInvoice.status !== 'PENDING_PAYMENT' || freshInvoice.payment_status !== 'UNPAID'
                                ? 'PAYMENT_RECONCILIATION_REQUIRED' : null;
                        if (guardedCode) {
                            // A known or changed invoice must retain its original
                            // identity; a bank fallback would expose another way
                            // to pay and clear the existing recovery receipt.
                            throw Object.assign(new Error('Hóa đơn cần được kiểm tra lại trước khi thanh toán.'), { code: guardedCode });
                        }
                        console.error('[WEB ORDER] Lỗi tạo cổng thanh toán PayOS:', err);
                        // Fallback sang VietQR thường bên dưới
                    }
                }
                
                // Fallback hoặc dùng VietQR thường nếu PayOS lỗi/không bật
                if (!payment_checkout_url) {
                    let bankBin = config.vietqrBankBin || '970418';
                    let accountNo = config.vietqrAccountNo || '';
                    let accountName = config.vietqrAccountName || 'CREAM STORE';

                    if (guildConfig && guildConfig.bank_bin && guildConfig.bank_account_no) {
                        bankBin = guildConfig.bank_bin;
                        accountNo = guildConfig.bank_account_no;
                        accountName = guildConfig.bank_account_name || 'CREAM STORE';
                    }

                    if (accountNo) {
                        const encodedContent = encodeURIComponent(orderCode);
                        const encodedName = encodeURIComponent(accountName);
                        payment_qr_code = `https://img.vietqr.io/image/${bankBin}-${accountNo}-compact2.png?amount=${totalAmount}&addInfo=${encodedContent}&accountName=${encodedName}`;
                        
                        const { savePaymentLinkData } = await import('./orderService.js');
                        savePaymentLinkData(orderCode, {
                            qrCode: payment_qr_code,
                            qrUrl: payment_qr_code
                        });
                    }
                }
            }
            
            // Trả về JSON cho Web Next.js
            res.json({
                ok: true,
                data: {
                    order_code: orderCode,
                    payment_checkout_url: payment_checkout_url,
                    payment_qr_code: payment_qr_code,
                    total_amount: totalAmount,
                    status: finalStatus,
                    reused: reusedRequest,
                }
            });

            // Response đã về tới khách; phần Discord dưới đây là hậu xử lý.
            // Nếu Discord API tạm chậm/lỗi, thanh toán và đơn vẫn giữ nguyên,
            // không còn làm trình duyệt báo thất bại sau khi đã trừ ví.
            if (currentOrder.payment_status === 'PAID') {
                const { syncCustomerRolesNow } = await import('./customerRoleSyncService.js');
                await syncCustomerRolesNow(req.app.locals.discordClient, guildId, customerId).catch((error) => {
                    console.error('[WEB ORDER] Customer role sync deferred:', error.code || error.name);
                });
            }
            if (!reusedRequest) try {
                const client = req.app.locals.discordClient;
                if (client) {
                    const guild = await client.guilds.fetch(guildId).catch(() => null);
                    if (guild && guildConfig) {
                        const { ChannelType, PermissionFlagsBits } = await import('discord.js');
                        const { TICKET_MEMBER_PERMISSIONS } = await import('../utils/permissions.js');
                        const overwrites = [
                            {
                                id: guild.roles.everyone.id,
                                deny: [PermissionFlagsBits.ViewChannel],
                            },
                            {
                                id: client.user.id,
                                allow: [
                                    PermissionFlagsBits.ViewChannel,
                                    PermissionFlagsBits.SendMessages,
                                    PermissionFlagsBits.ReadMessageHistory,
                                    PermissionFlagsBits.ManageChannels,
                                ],
                            },
                        ];
                        if (guildConfig.support_role_id) {
                            overwrites.push({ id: guildConfig.support_role_id, allow: TICKET_MEMBER_PERMISSIONS });
                        }
                        const member = await guild.members.fetch(customerId).catch(() => null);
                        customerLabel = (await resolveOrderCustomer(guild, customerId, member)).label;
                        if (member) {
                            overwrites.push({ id: customerId, allow: TICKET_MEMBER_PERMISSIONS });
                        }

                        const channel = await guild.channels.create({
                            name: `web-${orderCode.toLowerCase().replace('_', '-')}`,
                            type: ChannelType.GuildText,
                            parent: guildConfig.ticket_category_id,
                            permissionOverwrites: overwrites,
                        }).catch(() => null);
                        if (channel) {
                            discordChannel = channel;
                            channelId = channel.id;
                            const updatedAt = new Date().toISOString();
                            db.transaction(() => {
                                db.prepare('UPDATE tickets SET channel_id = ? WHERE id = ?').run(channelId, ticketId);
                                db.prepare('UPDATE orders SET ticket_channel_id = ?, updated_at = ? WHERE order_code = ?')
                                    .run(channelId, updatedAt, orderCode);
                            })();
                            currentOrder = db.prepare('SELECT * FROM orders WHERE order_code = ?').get(orderCode) || currentOrder;
                        }
                    }
                }
            } catch (err) {
                console.error('[WEB ORDER] Lỗi tạo kênh Discord hậu xử lý:', err);
            }

            // Gửi welcome embed và components vào kênh Discord mới
            if (!reusedRequest && discordChannel) {
                try {
                    const { buildTicketWelcomeV2, buildTicketControlComponents } = await import('../utils/embeds.js');
                    const { container: welcomeV2, flags: welcomeV2Flags } = buildTicketWelcomeV2(
                        orderCode, customerId, 'ORDER', null,
                        firstItem.service_type === 'exitlag' ? firstItem.name : null, guildId, { customerLabel },
                    );
                    await discordChannel.send({
                        components: [welcomeV2, ...buildTicketControlComponents(ticketId, customerId)],
                        flags: welcomeV2Flags,
                    }).catch(() => null);
                    
                    if (isDiscordCustomerId(customerId)) {
                        await discordChannel.send({
                            content: `${customerLabel} — Đơn hàng từ Web của bạn đã tạo ticket này!`,
                            allowedMentions: { parse: [] },
                        }).catch(() => null);
                    } else {
                        await discordChannel.send({ content: `Có đơn hàng mới từ Web (Khách Vãng Lai)! Đơn hàng: **${orderCode}**.` }).catch(() => null);
                    }
                } catch (welcomeErr) {
                    console.error('[WEB ORDER] Lỗi gửi welcome embed vào kênh Discord:', welcomeErr);
                }
            }
            
            // Gửi thông báo về kênh bot log
            if (!reusedRequest) try {
                const client = req.app.locals.discordClient;
                if (client) {
                    const guild = await client.guilds.fetch(guildId).catch(() => null);
                    if (guild) {
                        const { getGuildConfig } = await import('./guildConfigService.js');
                        const guildConfig = getGuildConfig(guildId);
                        if (guildConfig && guildConfig.order_log_channel_id) {
                            const orderLogChannel = await guild.channels.fetch(guildConfig.order_log_channel_id).catch(() => null);
                            if (orderLogChannel && orderLogChannel.isTextBased()) {
                                const { buildOrderCreatedV2 } = await import('../utils/embeds.js');
                                const { container, actionRow, flags } = buildOrderCreatedV2(currentOrder, guildConfig.order_log_channel_id);

                                const { TextDisplayBuilder } = await import('discord.js');
                                container.addTextDisplayComponents(
                                    new TextDisplayBuilder().setContent(
                                        `> **Khách hàng Web** — Contact: ${contact || 'Không có'} · Discord: <@${customerId}>\n` +
                                        `> **Ghi chú:** ${customerNote || 'Không có'}` +
                                        (collectibleMetadata
                                            ? `\n> **Decor Discord:** [Mở đúng sản phẩm trong Discord](${collectibleMetadata.productUrl}) · SKU \`${collectibleMetadata.skuId}\``
                                            : '')
                                    )
                                );

                                const orderLogMsg = await orderLogChannel.send({ components: [container, actionRow], flags }).catch(() => null);
                                if (orderLogMsg) {
                                    saveOrderLogMessage(orderCode, orderLogMsg.id);
                                }
                            }
                        }
                    }
                }
            } catch (e) {
                console.error('Lỗi gửi embed log Discord:', e);
            }
            
        } catch (e) {
            if (['PAYMENT_RECONCILIATION_REQUIRED', 'PAYMENT_IDENTITY_MISMATCH'].includes(e?.code)) {
                return res.status(409).json({ ok: false, code: e.code,
                    error: 'Hóa đơn cần được kiểm tra lại. Vui lòng kiểm tra trạng thái đơn trước khi thanh toán tiếp.' });
            }
            if (e?.code === 'DECOR_PRICE_CHANGED') {
                return res.status(409).json({ ok: false, code: e.code, current_price: e.currentPrice, error: e.message });
            }
            if (e?.code === 'CAPCUT_PRICE_CHANGED' || e?.code === 'PRICE_CHANGED') {
                return res.status(409).json({ ok: false, code: e.code, current_price: e.current_price,
                    product_id: e.product_id, error: e.message });
            }
            console.error('[WEB ORDERS API]', e);
            if (e?.name === 'WalletPaymentError') {
                const status = e.code === 'INSUFFICIENT_BALANCE' ? 400 : 409;
                return res.status(status).json({ ok: false, code: e.code, error: e.message });
            }
            if (e?.code === 'IDEMPOTENCY_CONFLICT' || e?.code === 'MEMBER_REWARD_INVALID') {
                return res.status(409).json({ ok: false, code: e.code, error: e.message });
            }
            res.status(500).json({ ok: false, error: 'Lỗi máy chủ nội bộ.' });
        }
    });

    // ── ORDER CHAT — đồng bộ tin nhắn 2 chiều ──────────────────
    app.get('/api/bot/orders/:code/chat', async (req, res) => {
        try {
            const code = String(req.params.code || '').toUpperCase();
            const order = db.prepare(`SELECT * FROM orders WHERE order_code = ?`).get(code);
            if (!order) {
                return res.status(404).json({ ok: false, error: 'Không tìm thấy đơn hàng' });
            }

            if (!canAccessCustomerResource(req, order.customer_id)) {
                return res.status(403).json({ ok: false, error: 'Forbidden' });
            }

            // Proxy check to route to the correct bot process
            if (order.guild_id && order.guild_id !== config.guildId) {
                const targetPort = order.guild_id === '1070676180103086132' ? 8080 : 5000;
                try {
                    const response = await fetch(`http://127.0.0.1:${targetPort}${req.originalUrl || req.url}`, {
                        method: 'GET',
                        headers: {
                            'X-Bot-Api-Key': req.header('X-Bot-Api-Key') || '',
                            'x-user-id': req.header('x-user-id') || '',
                            'x-discord-id': req.header('x-discord-id') || '',
                            'x-user-role': req.header('x-user-role') || ''
                        }
                    });
                    const data = await response.json();
                    return res.status(response.status).json(data);
                } catch (proxyError) {
                    console.error('[GET CHAT PROXY ERROR]', proxyError);
                    return res.status(502).json({ ok: false, error: 'Failed to proxy request to target bot' });
                }
            }

            const ticket = db.prepare(`SELECT * FROM tickets
                WHERE id = ? OR related_order_code = ?
                ORDER BY CASE WHEN id = ? THEN 0 ELSE 1 END, id DESC LIMIT 1`)
                .get(order.ticket_id, order.order_code, order.ticket_id);
            const audienceRole = String(req.header('x-user-role') || '').toLowerCase();
            const client = req.app.locals.discordClient;
            const archived = async () => loadArchivedTicketChat(ticket, { client, audienceRole });
            if (ticket?.status === 'CLOSED') {
                const history = await archived();
                if (history) return res.json(history);
            }

            const channelId = order.ticket_channel_id;
            if (!channelId || channelId === 'web' || channelId.startsWith('web-')) {
                const history = await archived();
                return res.json(history || {
                    ok: true,
                    messages: [],
                    status: ticket?.status || 'OPEN',
                    transcript: { available: false },
                });
            }

            if (!client) {
                const history = await archived();
                return res.json(history || {
                    ok: true,
                    messages: [],
                    status: ticket?.status || 'OPEN',
                    transcript: { available: false },
                });
            }

            const guildId = order.guild_id || config.guildId;
            const guild = await client.guilds.fetch(guildId).catch(() => null);
            if (!guild) {
                const history = await archived();
                return res.json(history || {
                    ok: true,
                    messages: [],
                    status: ticket?.status || 'OPEN',
                    transcript: { available: false },
                });
            }

            const channel = await guild.channels.fetch(channelId).catch(() => null);
            if (!channel || !channel.isTextBased()) {
                const history = await archived();
                return res.json(history || {
                    ok: true,
                    messages: [],
                    status: ticket?.status || 'OPEN',
                    transcript: { available: false },
                });
            }

            const messages = await channel.messages.fetch({ limit: 50 }).catch(() => []);
            if (!messages || messages.size === 0) {
                const history = await archived();
                return res.json(history || {
                    ok: true,
                    messages: [],
                    status: ticket?.status || 'OPEN',
                    transcript: { available: false },
                });
            }

            const formatted = Array.from(messages.values()).map(m => {
                let authorType = 'staff';
                let content = m.content || '';
                let authorName = m.author?.username || 'Hệ thống';
                let authorAvatar = m.author ? m.author.displayAvatarURL() : null;

                if (m.author?.bot) {
                    const relay = parseWebsiteRelay(content);
                    if (relay) {
                        ({ authorType, authorName, content } = relay);
                    } else {
                        authorType = 'system';
                    }
                } else {
                    if (m.author?.id === order.customer_id) {
                        authorType = 'customer';
                        authorName = m.member?.displayName || m.author?.displayName || m.author?.username || 'Khách hàng';
                    } else {
                        authorType = 'staff';
                        authorName = m.member?.displayName || m.author?.displayName || m.author?.username || 'Staff';
                    }
                }

                if (!content && m.embeds && m.embeds.length > 0) {
                    const embed = m.embeds[0];
                    content = embed.description || embed.title || '';
                    authorType = 'system';
                }

                return presentSupportMessage({
                    id: m.id,
                    authorType,
                    authorName,
                    authorAvatar,
                    content,
                    timestamp: m.createdAt.toISOString()
                }, audienceRole);
            }).reverse().filter(msg => msg.content || msg.authorType === 'system');

            res.json({
                ok: true,
                messages: formatted,
                status: ticket?.status || 'OPEN',
                transcript: { available: false },
            });
        } catch (e) {
            console.error('[CHAT GET API ERROR]', e);
            res.status(500).json({ ok: false, error: 'Lỗi máy chủ nội bộ.' });
        }
    });

    app.post('/api/bot/orders/:code/chat', async (req, res) => {
        try {
            const code = String(req.params.code || '').toUpperCase();
            const content = typeof req.body?.content === 'string' ? req.body.content.trim() : '';
            if (!content || content.length > 2000) {
                return res.status(400).json({ ok: false, error: 'Tin nhắn phải dài từ 1 đến 2.000 ký tự' });
            }

            const order = db.prepare(`SELECT * FROM orders WHERE order_code = ?`).get(code);
            if (!order) {
                return res.status(404).json({ ok: false, error: 'Không tìm thấy đơn hàng' });
            }

            if (!canAccessCustomerResource(req, order.customer_id)) {
                return res.status(403).json({ ok: false, error: 'Forbidden' });
            }

            // Proxy check to route to the correct bot process
            if (order.guild_id && order.guild_id !== config.guildId) {
                const targetPort = order.guild_id === '1070676180103086132' ? 8080 : 5000;
                try {
                    const response = await fetch(`http://127.0.0.1:${targetPort}${req.originalUrl || req.url}`, {
                        method: 'POST',
                        headers: {
                            'Content-Type': 'application/json',
                            'X-Bot-Api-Key': req.header('X-Bot-Api-Key') || '',
                            'x-user-id': req.header('x-user-id') || '',
                            'x-discord-id': req.header('x-discord-id') || '',
                            'x-user-role': req.header('x-user-role') || ''
                        },
                        body: JSON.stringify(req.body)
                    });
                    const data = await response.json();
                    return res.status(response.status).json(data);
                } catch (proxyError) {
                    console.error('[POST CHAT PROXY ERROR]', proxyError);
                    return res.status(502).json({ ok: false, error: 'Failed to proxy request to target bot' });
                }
            }

            const ticket = db.prepare(`SELECT status FROM tickets
                WHERE id = ? OR related_order_code = ?
                ORDER BY CASE WHEN id = ? THEN 0 ELSE 1 END, id DESC LIMIT 1`)
                .get(order.ticket_id, order.order_code, order.ticket_id);
            if (ticket?.status === 'CLOSED') {
                return res.status(409).json({ ok: false, code: 'TICKET_CLOSED', error: 'Phiên hỗ trợ của đơn này đã đóng và chỉ còn ở chế độ xem transcript.' });
            }

            let channelId = order.ticket_channel_id;
            const client = req.app.locals.discordClient;
            let channel = null;

            if (client) {
                const guild = await client.guilds.fetch(order.guild_id).catch(() => null);
                if (guild) {
                    if (!channelId || channelId === 'web' || channelId.startsWith('web-')) {
                        // Self-healing
                        const { getGuildConfig } = await import('./guildConfigService.js');
                        const guildConfig = getGuildConfig(order.guild_id);
                        if (guildConfig) {
                            const { ChannelType, PermissionFlagsBits } = await import('discord.js');
                            const { TICKET_MEMBER_PERMISSIONS } = await import('../utils/permissions.js');
                            
                            const overwrites = [
                                { id: guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
                                {
                                    id: client.user.id,
                                    allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.ManageChannels]
                                }
                            ];
                            if (guildConfig.support_role_id) {
                                overwrites.push({ id: guildConfig.support_role_id, allow: TICKET_MEMBER_PERMISSIONS });
                            }
                            if (order.customer_id && order.customer_id !== 'web_user') {
                                const member = await guild.members.fetch(order.customer_id).catch(() => null);
                                if (member) {
                                    overwrites.push({ id: order.customer_id, allow: TICKET_MEMBER_PERMISSIONS });
                                }
                            }
                            
                            const categoryId = guildConfig.ticket_category_id;
                            const newChannel = await guild.channels.create({
                                name: `web-${order.order_code.toLowerCase().replace('_', '-')}`,
                                type: ChannelType.GuildText,
                                parent: categoryId,
                                permissionOverwrites: overwrites,
                            }).catch(() => null);

                            if (newChannel) {
                                channel = newChannel;
                                channelId = newChannel.id;
                                db.prepare(`UPDATE orders SET ticket_channel_id = ?, updated_at = ? WHERE order_code = ?`).run(channelId, nowIso(), order.order_code);
                                
                                const { buildTicketWelcomeV2, buildTicketControlComponents } = await import('../utils/embeds.js');
                                const { container: welcomeV2, flags: welcomeV2Flags } = buildTicketWelcomeV2(
                                    order.order_code, order.customer_id, 'ORDER', null,
                                    order.service_type === 'exitlag' ? order.product_name : null, order.guild_id
                                );
                                await channel.send({
                                    components: [welcomeV2, ...buildTicketControlComponents(order.ticket_id, order.customer_id)],
                                    flags: welcomeV2Flags,
                                }).catch(() => null);
                            }
                        }
                    } else {
                        channel = await guild.channels.fetch(channelId).catch(() => null);
                    }
                }
            }

            if (channel && channel.isTextBased()) {
                await channel.send({ content: `**[Khách từ Web]**: ${content}` });
                return res.json({ ok: true });
            } else {
                return res.status(503).json({ ok: false, error: 'Đang không thể kết nối tới hỗ trợ Discord' });
            }
        } catch (e) {
            console.error('[CHAT POST API ERROR]', e);
            res.status(500).json({ ok: false, error: 'Lỗi máy chủ nội bộ.' });
        }
    });

    // ── GENERAL TICKETS — tạo ticket hỗ trợ trực tuyến ─────────
    app.post('/api/bot/tickets/start', async (req, res) => {
        try {
            const contact = typeof req.body?.contact === 'string'
                ? req.body.contact.trim().slice(0, 100)
                : '';
            const clientRequestId = typeof req.body?.requestId === 'string'
                ? req.body.requestId.trim().slice(0, 128)
                : '';
            const context = typeof req.body?.context === 'string'
                ? req.body.context.replace(/\s+/g, ' ').trim().slice(0, 500)
                : '';
            const customerId = String(req.header('x-discord-id') || '').trim();
            if (!customerId) {
                return res.status(401).json({ ok: false, error: 'Discord login is required' });
            }
            if (!contact) {
                return res.status(400).json({ ok: false, error: 'Contact information is required' });
            }
            if (clientRequestId && !/^[A-Za-z0-9_-]{12,128}$/.test(clientRequestId)) {
                return res.status(400).json({ ok: false, error: 'Invalid request ID' });
            }

            const { reserveWebsiteSupportTicket } = await import('./ticketService.js');
            const reservation = reserveWebsiteSupportTicket({
                guildId: config.guildId,
                customerId,
                contact,
                clientRequestId: clientRequestId || null,
            });
            const ticket = reservation.ticket;

            const provisioning = ensureWebsiteSupportChannel({
                client: req.app.locals.discordClient,
                ticket,
                contact,
                context,
            })
                .then(() => true)
                .catch((error) => {
                    console.error(`[WEB-SUPPORT] Discord provisioning failed for ${ticket.ticket_code}:`, error.message);
                    return false;
                });

            // Channel creation can take several seconds. Return the reserved ticket
            // promptly so a slow Discord request never looks like a failed handoff.
            const discordConnected = await Promise.race([
                provisioning,
                new Promise((resolve) => setTimeout(() => resolve(false), 1_200)),
            ]);

            return res.json({
                ok: true,
                data: {
                    ticket_code: ticket.ticket_code,
                    reused: reservation.reused,
                    source: 'WEBSITE_AI',
                    discord_connected: discordConnected,
                    provisioning: discordConnected ? 'CONNECTED' : 'IN_PROGRESS',
                },
            });
        } catch (error) {
            console.error('[WEB-SUPPORT] Start API error:', error);
            return res.status(500).json({ ok: false, error: 'Internal support service error' });
        }
    });

    app.all('/api/bot/tickets/start-legacy-disabled', (_req, res) => {
        return res.status(410).json({ ok: false, error: 'Legacy support endpoint is disabled' });
    });

    app.post('/api/bot/tickets/start-legacy-disabled', async (req, res) => {
        try {
            const contact = typeof req.body?.contact === 'string'
                ? req.body.contact.trim().slice(0, 100)
                : '';
            const authenticatedDiscordId = String(req.header('x-discord-id') || '').trim();
            if (!authenticatedDiscordId) {
                return res.status(401).json({ ok: false, error: 'Discord login is required' });
            }
            if (!contact) return res.status(400).json({ ok: false, error: 'Thiếu thông tin liên hệ (tên/SĐT)' });

            const guildId = config.guildId;
            const customerId = authenticatedDiscordId;
            
            let channelId = `live-${contact.toLowerCase().replace(/[^a-z0-9]/g, '-') || 'guest'}-${Math.random().toString().slice(2, 6)}`;
            let ticketId = 0;
            let discordChannel = null;

            const client = req.app.locals.discordClient;
            if (client) {
                const guild = await client.guilds.fetch(guildId).catch(() => null);
                if (guild) {
                    const { getGuildConfig } = await import('./guildConfigService.js');
                    const guildConfig = getGuildConfig(guildId);
                    if (guildConfig) {
                        const { ChannelType, PermissionFlagsBits } = await import('discord.js');
                        const { TICKET_MEMBER_PERMISSIONS } = await import('../utils/permissions.js');
                        
                        const overwrites = [
                            {
                                id: guild.roles.everyone.id,
                                deny: [PermissionFlagsBits.ViewChannel],
                            },
                            {
                                id: client.user.id,
                                allow: [
                                    PermissionFlagsBits.ViewChannel,
                                    PermissionFlagsBits.SendMessages,
                                    PermissionFlagsBits.ReadMessageHistory,
                                    PermissionFlagsBits.ManageChannels
                                ],
                            },
                        ];
                        
                        if (guildConfig.support_role_id) {
                            overwrites.push({ id: guildConfig.support_role_id, allow: TICKET_MEMBER_PERMISSIONS });
                        }
                        if (customerId && customerId !== 'web_user') {
                            const member = await guild.members.fetch(customerId).catch(() => null);
                            if (member) {
                                overwrites.push({ id: customerId, allow: TICKET_MEMBER_PERMISSIONS });
                            }
                        }
                        
                        const categoryId = guildConfig.support_category_id || guildConfig.ticket_category_id;
                        const channel = await guild.channels.create({
                            name: `live-${contact.toLowerCase().replace(/[^a-z0-9]/g, '-') || 'guest'}`,
                            type: ChannelType.GuildText,
                            parent: categoryId,
                            permissionOverwrites: overwrites,
                        }).catch(() => null);
                        
                        if (channel) {
                            discordChannel = channel;
                            channelId = channel.id;
                        }
                    }
                }
            }

            // Tạo ticket trong DB
            const { createTicket } = await import('./ticketService.js');
            const ticket = createTicket({
                guildId,
                channelId,
                customerId,
                openedById: customerId,
                ticketType: 'SUPPORT'
            });

            if (discordChannel) {
                try {
                    const { buildTicketWelcomeV2, buildTicketControlComponents } = await import('../utils/embeds.js');
                    const { container: welcomeV2, flags: welcomeV2Flags } = buildTicketWelcomeV2(
                        ticket.ticket_code, customerId, 'SUPPORT', null, null, guildId
                    );
                    await discordChannel.send({
                        components: [welcomeV2, ...buildTicketControlComponents(ticket.id, customerId)],
                        flags: welcomeV2Flags,
                    }).catch(() => null);

                    const E2 = createEmojiResolver(guildId);
                    await discordChannel.send({
                        content: `${E2('panel_order')} **YÊU CẦU HỖ TRỢ TRỰC TUYẾN TỪ WEB**\nLiên hệ: **${contact}**\nDiscord: ${customerId === 'web_user' ? 'Khách vãng lai' : `<@${customerId}>`}`
                    }).catch(() => null);
                } catch (err) {
                    console.error('[LIVE CHAT START] Lỗi gửi welcome embed:', err);
                }
            }

            res.json({ ok: true, data: { ticket_code: ticket.ticket_code } });
        } catch (e) {
            console.error('[LIVE CHAT START API ERROR]', e);
            res.status(500).json({ ok: false, error: 'Lỗi máy chủ nội bộ.' });
        }
    });

    // ── GENERAL TICKETS CHAT ──────────────────────────────────
    app.get('/api/bot/tickets/:code/chat', async (req, res) => {
        try {
            const code = String(req.params.code || '').toUpperCase();
            const ticket = db.prepare(`SELECT * FROM tickets WHERE ticket_code = ?`).get(code);
            if (!ticket) {
                return res.status(404).json({ ok: false, error: 'Không tìm thấy ticket' });
            }

            if (!canAccessCustomerResource(req, ticket.customer_id)) {
                return res.status(403).json({ ok: false, error: 'Forbidden' });
            }

            const ticketStatus = ticket.status; // OPEN, CLOSED, etc.
            const channelId = ticket.channel_id;
            const audienceRole = String(req.header('x-user-role') || '').toLowerCase();
            const client = req.app.locals.discordClient;
            const archived = async () => loadArchivedTicketChat(ticket, { client, audienceRole });
            if (ticketStatus === 'CLOSED') {
                const history = await archived();
                if (history) return res.json(history);
            }
            if (!channelId || channelId === 'web' || channelId.startsWith('live-')) {
                const history = await archived();
                return res.json(history || { ok: true, messages: [], status: ticketStatus, transcript: { available: false } });
            }

            if (!client) {
                const history = await archived();
                return res.json(history || { ok: true, messages: [], status: ticketStatus, transcript: { available: false } });
            }

            const guildId = ticket.guild_id || config.guildId;
            const guild = await client.guilds.fetch(guildId).catch(() => null);
            if (!guild) {
                const history = await archived();
                return res.json(history || { ok: true, messages: [], status: ticketStatus, transcript: { available: false } });
            }

            const channel = await guild.channels.fetch(channelId).catch(() => null);
            if (!channel || !channel.isTextBased()) {
                const history = await archived();
                return res.json(history || { ok: true, messages: [], status: ticketStatus, transcript: { available: false } });
            }

            const messages = await channel.messages.fetch({ limit: 50 }).catch(() => []);
            if (!messages || messages.size === 0) {
                const history = await archived();
                return res.json(history || { ok: true, messages: [], status: ticketStatus, transcript: { available: false } });
            }

            const formatted = Array.from(messages.values()).map(m => {
                let authorType = 'staff';
                let content = m.content || '';
                let authorName = m.author?.username || 'Hệ thống';
                let authorAvatar = m.author ? m.author.displayAvatarURL() : null;

                if (m.author?.bot) {
                    const relay = parseWebsiteRelay(content);
                    if (relay) {
                        ({ authorType, authorName, content } = relay);
                    } else {
                        authorType = 'system';
                    }
                } else {
                    if (m.author?.id === ticket.customer_id) {
                        authorType = 'customer';
                        authorName = m.member?.displayName || m.author?.displayName || m.author?.username || 'Khách hàng';
                    } else {
                        authorType = 'staff';
                        authorName = m.member?.displayName || m.author?.displayName || m.author?.username || 'Staff';
                    }
                }

                if (!content && m.embeds && m.embeds.length > 0) {
                    const embed = m.embeds[0];
                    content = embed.description || embed.title || '';
                    authorType = 'system';
                }

                return presentSupportMessage({
                    id: m.id,
                    authorType,
                    authorName,
                    authorAvatar,
                    content,
                    timestamp: m.createdAt.toISOString()
                }, audienceRole);
            }).reverse().filter(msg => msg.content && msg.content.trim());

            res.json({ ok: true, messages: formatted, status: ticketStatus, transcript: { available: false } });
        } catch (e) {
            console.error('[TICKET CHAT GET API ERROR]', e);
            res.status(500).json({ ok: false, error: 'Lỗi máy chủ nội bộ.' });
        }
    });

    app.post('/api/bot/tickets/:code/chat', async (req, res) => {
        try {
            const code = String(req.params.code || '').toUpperCase();
            const content = typeof req.body?.content === 'string' ? req.body.content.trim() : '';
            if (!content || content.length > 2000) {
                return res.status(400).json({ ok: false, error: 'Tin nhắn phải dài từ 1 đến 2.000 ký tự' });
            }

            const ticket = db.prepare(`SELECT * FROM tickets WHERE ticket_code = ?`).get(code);
            if (!ticket) {
                return res.status(404).json({ ok: false, error: 'Không tìm thấy ticket' });
            }

            if (!canAccessCustomerResource(req, ticket.customer_id)) {
                return res.status(403).json({ ok: false, error: 'Forbidden' });
            }

            if (ticket.status === 'CLOSED') {
                return res.status(400).json({ ok: false, error: 'Ticket này đã đóng. Không thể gửi thêm tin nhắn.' });
            }

            let channelId = ticket.channel_id;
            const client = req.app.locals.discordClient;
            let channel = null;

            if (ticket.support_source === 'WEBSITE_AI' && !isDiscordChannelId(channelId)) {
                channel = await ensureWebsiteSupportChannel({
                    client,
                    ticket,
                    contact: ticket.ticket_subject || `Discord ${ticket.customer_id}`,
                    context: '',
                }).catch((error) => {
                    console.error(`[WEB-SUPPORT] Message provisioning failed for ${ticket.ticket_code}:`, error.message);
                    return null;
                });
                channelId = channel?.id || channelId;
            }

            if (!channel && client) {
                const guild = await client.guilds.fetch(ticket.guild_id).catch(() => null);
                if (guild) {
                    if (!channelId || channelId.startsWith('live-')) {
                        // self-healing
                        const { getGuildConfig } = await import('./guildConfigService.js');
                        const guildConfig = getGuildConfig(ticket.guild_id);
                        if (guildConfig) {
                            const { ChannelType, PermissionFlagsBits } = await import('discord.js');
                            const { TICKET_MEMBER_PERMISSIONS } = await import('../utils/permissions.js');
                            
                            const overwrites = [
                                { id: guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
                                {
                                    id: client.user.id,
                                    allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.ManageChannels]
                                }
                            ];
                            if (guildConfig.support_role_id) {
                                overwrites.push({ id: guildConfig.support_role_id, allow: TICKET_MEMBER_PERMISSIONS });
                            }
                            if (ticket.customer_id && ticket.customer_id !== 'web_user') {
                                const member = await guild.members.fetch(ticket.customer_id).catch(() => null);
                                if (member) {
                                    overwrites.push({ id: ticket.customer_id, allow: TICKET_MEMBER_PERMISSIONS });
                                }
                            }
                            
                            const categoryId = guildConfig.support_category_id || guildConfig.ticket_category_id;
                            const newChannel = await guild.channels.create({
                                name: `live-help`,
                                type: ChannelType.GuildText,
                                parent: categoryId,
                                permissionOverwrites: overwrites,
                            }).catch(() => null);

                            if (newChannel) {
                                channel = newChannel;
                                channelId = newChannel.id;
                                db.prepare(`UPDATE tickets SET channel_id = ? WHERE ticket_code = ?`).run(channelId, ticket.ticket_code);
                                
                                const { buildTicketWelcomeV2, buildTicketControlComponents } = await import('../utils/embeds.js');
                                const { container: welcomeV2, flags: welcomeV2Flags } = buildTicketWelcomeV2(
                                    ticket.ticket_code, ticket.customer_id, 'SUPPORT', null, null, ticket.guild_id
                                );
                                await channel.send({
                                    components: [welcomeV2, ...buildTicketControlComponents(ticket.id, ticket.customer_id)],
                                    flags: welcomeV2Flags,
                                }).catch(() => null);
                            }
                        }
                    } else {
                        channel = await guild.channels.fetch(channelId).catch(() => null);
                    }
                }
            }

            if (channel && channel.isTextBased()) {
                const userId = req.header('x-user-id');
                let userRole = '';
                if (userId) {
                    const user = db.prepare('SELECT role FROM web_users WHERE id = ?').get(userId);
                    userRole = String(user?.role || '').toLowerCase();
                }
                const prefix = websiteRelayPrefix(userRole);
                await channel.send({ content: `${prefix}: ${content}` });
                db.prepare('UPDATE tickets SET last_activity_at = ? WHERE id = ?').run(nowIso(), ticket.id);
                if (userId && (userRole === 'admin' || userRole === 'staff')) {
                    try {
                        recordStaffLog({
                            guildId: ticket.guild_id || 'WEB',
                            actorId: userId,
                            targetId: ticket.customer_id,
                            action: 'WEB_SUPPORT_REPLY',
                            detail: `Replied publicly as ${SUPPORT_TEAM_NAME}`,
                            relatedOrderCode: ticket.related_order_code || null,
                            relatedTicketCode: ticket.ticket_code,
                        });
                    } catch (auditError) {
                        console.warn(`[WEB-SUPPORT] Failed to record reply audit for ${ticket.ticket_code}:`, auditError.message);
                    }
                }
                return res.json({ ok: true });
            } else {
                return res.status(503).json({ ok: false, error: 'Không thể kết nối với hỗ trợ Discord lúc này' });
            }
        } catch (e) {
            console.error('[TICKET CHAT POST API ERROR]', e);
            res.status(500).json({ ok: false, error: 'Lỗi máy chủ nội bộ.' });
        }
    });

    // Deploy slash commands — gọi từ GitHub Actions sau mỗi lần deploy
    console.log('[BOT_API] Registered /api/bot/* routes');
}
