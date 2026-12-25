import QRCode from 'qrcode';
import { ContainerBuilder, MessageFlags, TextDisplayBuilder } from 'discord.js';
import { config } from '../config.js';
import { db } from '../database/db.js';
import { createEmojiResolver } from '../utils/emojiHelper.js';
import { STORE_ONE_GUILD_ID } from '../utils/locale.js';
import { accentFor } from '../utils/uiKit.js';
import { CommissionError, commissionAdmin, commissionSettings, ctvPage, decidePayout, payoutTransfer, requestPayout, saveCommissionSettings, saveOrderRate, saveProductRate } from './commissionService.js';
import { getCtvRecruitmentSnapshot, getCtvSettings, getPendingCtvApplication, hasLiveCtvRole } from './ctvService.js';
import { publishCtvRecruitmentPanel } from './ctvRecruitmentPanelService.js';
import { submitCtvApplication } from './partnerAndCtvHandlers.js';
import { getTelegramShopUsername } from '../telegram/index.js';

const money = value => `${Number(value).toLocaleString('vi-VN')}đ`;

/** Errors we wrote for people are shown; anything else stays in the log. */
const handle = work => async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  try {
    if (config.guildId !== STORE_ONE_GUILD_ID) return res.status(404).json({ ok: false, error: 'Chương trình CTV chỉ có ở Cenar Store.' });
    const data = await work(req, res);
    if (!res.headersSent) res.json({ ok: true, data });
  } catch (error) {
    if (error instanceof CommissionError) return res.status(409).json({ ok: false, code: error.code, error: error.message });
    console.error('[CTV API]', error?.code || error?.name);
    return res.status(503).json({ ok: false, error: 'Chưa làm được bước này. Vui lòng thử lại sau.' });
  }
};

/** Tells staff there is a withdrawal to look at. No bank details. */
async function announcePayout(client, payout, ctvId) {
  const channelId = getCtvSettings(config.guildId)?.approve_channel_id, E = createEmojiResolver(config.guildId);
  const channel = channelId && await client?.channels?.fetch(channelId).catch(() => null);
  if (!channel?.isTextBased()) return;
  const url = config.storeWebsiteUrl ? new URL('/admin/ctv', config.storeWebsiteUrl).href : null;
  const container = new ContainerBuilder().setAccentColor(accentFor('warning')).addTextDisplayComponents(new TextDisplayBuilder().setContent([
    `## ${E('cenar_wallet')} CTV yêu cầu rút tiền`, `**CTV:** <@${ctvId}>`, `**Số tiền:** ${money(payout.amount)}`, url && `Admin duyệt tại ${url}`].filter(Boolean).join('\n')));
  await channel.send({ components: [container], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } });
}

/** `self(req)` returns the signed-in person's own Discord ID, or null. */
export function registerCtvRoutes(app, { self }) {
  const own = work => handle(async (req, res) => {
    const id = self(req);
    if (!id) return res.status(403).json({ ok: false, error: 'Forbidden' });
    return work(id, req, res);
  });

  // The terms on the recruitment page. Nothing about any person.
  app.get('/api/bot/ctv/program', handle(async () => {
    const { active, isFull, remaining, capacity } = getCtvRecruitmentSnapshot(config.guildId), settings = commissionSettings(config.guildId);
    return { percent: settings.rate_bp / 100, holdDays: settings.hold_days, linkDays: settings.link_days, minPayout: settings.min_payout, recruitment: { active, isFull, remaining, capacity } };
  }));

  app.get('/api/bot/ctv/me', own(async (id, req) => {
    const page = ctvPage(config.guildId, id, { hasRole: await hasLiveCtvRole(config.guildId, id, req.app.locals.discordClient) });
    if (page.isCtv) return { ...page, telegram: getTelegramShopUsername() };
    const { active, isFull, remaining, capacity } = getCtvRecruitmentSnapshot(config.guildId), pending = getPendingCtvApplication(config.guildId, id);
    const settings = commissionSettings(config.guildId);
    return { isCtv: false, recruitment: { active, isFull, remaining, capacity }, pending: pending ? { id: pending.id, createdAt: pending.created_at } : null,
      percent: settings.rate_bp / 100, holdDays: settings.hold_days, minPayout: settings.min_payout };
  }));

  app.get('/api/bot/ctv/prices', own(async (id, req) => {
    if (!await hasLiveCtvRole(config.guildId, id, req.app.locals.discordClient)) return [];
    return db.prepare(`SELECT id,ctv_price AS price FROM product_catalog WHERE guild_id='WEB' AND is_active=1 AND ctv_price>0 AND ctv_price<price`).all();
  }));

  app.post('/api/bot/ctv/applications', own(async (id, req, res) => {
    const client = req.app.locals.discordClient, guild = client?.guilds?.cache?.get(config.guildId);
    if (!guild) return res.status(503).json({ ok: false, error: 'Bot Discord đang khởi động. Vui lòng thử lại sau ít phút.' });
    if (await hasLiveCtvRole(config.guildId, id, client)) return res.status(409).json({ ok: false, code: 'ALREADY_CTV', error: 'Bạn đã là CTV của shop.' });
    // The role can only be given to someone who is in the server.
    const member = guild.members.cache.get(id) ?? await guild.members.fetch(id).catch(() => null);
    if (!member) return res.status(409).json({ ok: false, code: 'NOT_IN_SERVER', error: 'Bạn cần vào server Discord của shop trước khi gửi hồ sơ.' });
    const { name, phone, zalo, source, reason } = req.body || {};
    const result = await submitCtvApplication(guild, id, { name, phone, zalo, source, reason });
    if (!result.created) {
      return res.status(409).json({ ok: false, code: result.reason, error: { INVALID: result.message, FULL: 'Đợt tuyển này đã đủ người.', PENDING: 'Hồ sơ của bạn đang chờ shop duyệt.' }[result.reason] });
    }
    return { id: result.application.id };
  }));

  app.post('/api/bot/ctv/payouts', own(async (id, req, res) => {
    const client = req.app.locals.discordClient;
    if (!await hasLiveCtvRole(config.guildId, id, client)) return res.status(403).json({ ok: false, error: 'Trang này chỉ dành cho CTV.' });
    const { amount, bank, account, name } = req.body || {};
    const payout = requestPayout(config.guildId, id, { amount, bank, account, name });
    await announcePayout(client, payout, id).catch(error => console.warn('[CTV] Chưa báo được yêu cầu rút:', error.code || error.name));
    return payout;
  }));
}

/** System admins only: see requiresSystemAdmin. */
export function registerCtvAdminRoutes(app, requireAdmin) {
  const actor = req => req.header('x-user-id');
  app.get('/api/bot/admin/ctv', requireAdmin, handle(() => commissionAdmin(config.guildId)));
  app.put('/api/bot/admin/ctv/settings', requireAdmin, handle(req => {
    saveCommissionSettings(config.guildId, req.body || {}, actor(req));
    // The recruitment post states these terms, so it follows them.
    const guild = req.app.locals.discordClient?.guilds?.cache?.get(config.guildId);
    if (guild) publishCtvRecruitmentPanel(guild).catch(error => console.warn('[CTV] Chưa cập nhật được bảng tuyển:', error.code || error.name));
  }));
  app.put('/api/bot/admin/ctv/products/:id', requireAdmin, handle(req => { saveProductRate(config.guildId, Number(req.params.id), req.body?.percent ?? null, actor(req)); }));
  app.put('/api/bot/admin/ctv/orders/:code', requireAdmin, handle(req => { saveOrderRate(config.guildId, req.params.code, req.body?.percent, actor(req)); }));
  app.get('/api/bot/admin/ctv/payouts/:id', requireAdmin, handle(async req => {
    const { qr, ...transfer } = payoutTransfer(config.guildId, Number(req.params.id));
    return { ...transfer, qrImage: await QRCode.toDataURL(qr, { width: 480, margin: 2 }) };
  }));
  app.post('/api/bot/admin/ctv/payouts/:id/decision', requireAdmin, handle(req => decidePayout(config.guildId, Number(req.params.id),
    { paid: req.body?.paid === true, amount: req.body?.amount, reason: req.body?.reason }, actor(req))));
}
