import { ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, MessageFlags } from 'discord.js';
import { STORE_ONE_GUILD_ID as STORE } from '../utils/locale.js';
import { createEmojiResolver } from '../utils/emojiHelper.js';
import { withUniqueCustomEmoji } from '../utils/uniqueCustomEmoji.js';
import { getGuildConfig } from './guildConfigService.js';
import { STORE_ONE_REMINDER_CHANNEL_ID } from './reminderRoutingService.js';
import { restrictedToManagers } from './supplierAutobuyAlertService.js';
import { getSupplierCatalogHealth } from './supplierAutobuyCatalogService.js';
import { workSummary } from './followUp.js';
import { scanNitro } from './nitroCycles.js';
import { readProbeSummary, readStoreHealth } from './operationsSnapshot.js';
import { readWaitingTickets } from './ticketWaiting.js';
import { lateTotals } from './lateOrders.js';
import { dueTotals } from './orderDueDates.js';

const dayMs = 86400000;
const vnDate = ms => new Date(ms + 7 * 3600000).toISOString().slice(0, 10);
const dueToday = ms => Date.parse(vnDate(ms) + 'T08:00:00+07:00');
const providers = ['cdkvietnam', 'dopermind'];
const names = ['CDK Vietnam', 'Dopermind'];

function sourceSnapshot(provider, read, now) {
  const missing = status => ({ provider, status });
  try {
    const p = read(provider);
    if (p?.enabled === false) return missing('DISABLED');
    if (!p?.enabled || p.status !== 'READY') return missing('UNAVAILABLE');
    const age = now - Date.parse(p.checkedAt);
    if (!Number.isFinite(age) || age < 0 || age > 3600000) return missing('STALE');
    // The original four fields are required for the alert to be actionable.
    // New blocked-catalog details are optional so older supplier adapters remain
    // compatible while they roll out the richer inventory response.
    const counts = {
      stockouts: p.outOfStockCount,
      blocked: p.blockedReasons?.NO_PROFITABLE_PRICE ?? 0,
      changes: p.changedCostCount,
      available: p.availableCount,
    };
    if (Object.values(counts).some(n => !Number.isSafeInteger(n) || n < 0)) return missing('UNAVAILABLE');
    const detail = {
      blockedTotal: Number.isSafeInteger(p.blockedCount) && p.blockedCount >= 0 ? p.blockedCount : null,
      unreviewed: Number.isSafeInteger(p.unreviewedCount) && p.unreviewedCount >= 0 ? p.unreviewedCount : null,
      locked: Number.isSafeInteger(p.lockedCount) && p.lockedCount >= 0 ? p.lockedCount : null,
      policyExcluded: Number.isSafeInteger(p.blockedReasons?.POLICY_EXCLUDED)
        && p.blockedReasons.POLICY_EXCLUDED >= 0 ? p.blockedReasons.POLICY_EXCLUDED : null,
    };
    return { provider, status: 'READY', ...counts, ...detail, expiring: p.pricingStatus === 'EXPIRING' };
  } catch { return missing('UNAVAILABLE'); }
}

// Match adminHistory's Vietnam calendar filter across the whole guild, not the visible page.
// Only aggregate counters are stored. Never enumerate buyers, order codes or supplier secrets.
export function dailySnapshot(db, now, read = getSupplierCatalogHealth) {
  const queue = db.prepare(`SELECT
    COUNT(CASE WHEN status='PROCESSING' THEN 1 END) processing,
    COUNT(CASE WHEN status='PROCESSING' AND date(created_at,'+7 hours')<=date(?,'-7 days') THEN 1 END) aged,
    MIN(CASE WHEN status='PROCESSING' THEN date(created_at,'+7 hours') END) oldest,
    COUNT(CASE WHEN status='REFUND_PENDING' THEN 1 END) refunds
    FROM orders WHERE guild_id=? AND status IN ('PROCESSING','REFUND_PENDING')`).get(vnDate(now), STORE);
  let work = null;
  try { work = workSummary(db,STORE,now,scanNitro(now).rows); }
  catch { /* Keep the rest of the private report usable during a degraded scan. */ }
  return { at: now, ...queue, work, sources: providers.map(p => sourceSnapshot(p, read, now)) };
}

const storeNames = ['Cenar Store', 'Cenar Booking'];
const backupText = {
  LOCAL_FAILED: '**Sao lưu đang lỗi**, chưa có bản mới dùng được',
  LOCAL_LATE: '**Đã quá 26 giờ chưa có bản sao lưu mới**',
  OFFSITE_OFF: 'Chưa bật gửi bản sao lưu ra ngoài hosting',
  OFFSITE_LATE: '**Bản gửi ra ngoài hosting đã ngừng**, kiểm tra bot sao lưu Telegram trên VibeHost',
  UNKNOWN: 'Chưa ghi nhận lần sao lưu nào',
};
// Each store reports on itself. A copy that silently stops is only noticed when it is needed.
function backupLine(backup, index) {
  const when = backup?.offsiteAt ? 'bản ngoài hosting <t:' + Math.floor(backup.offsiteAt / 1000) + ':f>' : null;
  const text = !backup ? 'Chưa đọc được tình trạng sao lưu'
    : backup.state === 'READY' ? 'Đang ổn' : backupText[backup.state];
  return storeNames[index] + ' · ' + [text, when].filter(Boolean).join(' · ');
}

// Measured from VibeHost every 15 minutes. A fault that heals on the retry still reached a customer.
function probeLine(probe) {
  if (!probe) return 'Chưa đọc được kết quả đo';
  const { failed, recovered, slow, lastAt } = probe.trouble ?? {};
  const found = [
    failed ? '**' + failed + ' lần lỗi**' : null,
    recovered ? recovered + ' lần lỗi ngắn, thử lại thì được' : null,
    slow ? slow + ' lần chậm từ 5 giây' : null,
  ].filter(Boolean);
  return [(probe.samples ?? 0) + ' lần đo', ...(found.length ? found : ['Không ghi nhận lỗi']),
    ...(found.length && lastAt ? ['gần nhất <t:' + Math.floor(lastAt / 1000) + ':t>'] : []),
    ...(probe.stale ? ['**quá 30 phút chưa đo lại**'] : [])].join(' · ');
}

// The shop owes these customers the next message.
function waitingLines(waiting) {
  if (!waiting) return 'Chưa đọc được các ticket đang mở';
  return [
    waiting.total ? '**' + waiting.total + ' ticket** · Từ 3 ngày: ' + waiting.three + ' · Từ 7 ngày: ' + waiting.week
      : 'Không có khách nào đang chờ',
    ...waiting.oldest.map(row => '<#' + row.channel + '> · <t:' + Math.floor(row.since / 1000) + ':R>'),
    ...(waiting.unread ? [waiting.unread + ' ticket chưa đọc được'] : []),
  ].join('\n');
}

// Buyers of late orders who already chose, so the next step is the shop's.
function lateLine(late) {
  const parts = late ? [['refund', 'muốn hoàn tiền'], ['swap', 'muốn đổi gói'], ['talk', 'nhắn shop']]
    .filter(([key]) => late[key]).map(([key, label]) => late[key] + ' ' + label) : [];
  return parts.length ? '\n**Khách đơn trễ đã chọn** · ' + parts.join(' · ') + ' · `/don-tre`' : '';
}

// Dates the shop promised to buyers.
function dueLine(due) {
  const parts = due ? [['late', 'đơn quá hẹn'], ['today', 'đơn đến hạn hôm nay']].filter(([key]) => due[key]).map(([key, label]) => due[key] + ' ' + label) : [];
  return parts.length ? '\n**Hẹn giao** · ' + parts.join(' · ') + ' · `/hen-giao xem`' : '';
}

export function dailyMessage(report) {
  const E = createEmojiResolver(STORE);
  const display = content => new TextDisplayBuilder().setContent(content);
  const date = value => value.split('-').reverse().join('/');
  const label = { DISABLED: 'Đã tắt', STALE: 'Dữ liệu cũ, cần kiểm tra lại', UNAVAILABLE: 'Chưa đọc được nguồn' };
  const lines = report.sources.map((s,i) => {
    const title = E(i ? 'icon_cart' : 'order_product') + ' **' + names[i] + '**';
    if (s.status !== 'READY') return title + ' · ' + label[s.status];
    const scope = [
      Number.isSafeInteger(s.blockedTotal) ? s.blockedTotal + ' tổng tạm ẩn' : null,
      Number.isSafeInteger(s.policyExcluded) && s.policyExcluded ? s.policyExcluded + ' loại theo chính sách' : null,
      Number.isSafeInteger(s.unreviewed) && s.unreviewed ? s.unreviewed + ' chưa duyệt' : null,
      Number.isSafeInteger(s.locked) && s.locked ? s.locked + ' khóa nguồn' : null,
    ].filter(Boolean).join(' · ');
    return title + (s.available ? '' : ' · **Không còn gói bán được**') + (s.expiring ? ' · Sắp hết hạn giá tham chiếu' : '')
      + '\n' + s.stockouts + ' hết hàng · ' + s.blocked + ' chặn bán lỗ · ' + s.changes + ' đổi giá nhập trong 1 giờ'
      + (scope ? '\n' + scope : '');
  });
  const w = report.work, n = w?.nitro;
  const summary = w ? [
    E('clock')+' **Tuổi đơn** · 24–<72 giờ: '+w.day+' · 3–<7 ngày: '+w.three+' · Từ 7 ngày: '+w.week,
    ...(w.priority ? [
      '**Đơn đủ 168 giờ** · Ticket đóng '+w.priority.closed+' · Mở '+w.priority.open+' · Cần kiểm tra liên kết '+w.priority.needsLink,
      '**Gemini chờ hoàn** · '+w.priority.pending+' đơn trong nhóm bảo hành · Đã xác nhận tài khoản '+w.priority.confirmed+
        ' · Chờ khách '+w.priority.waiting+' · Cần đối chiếu '+w.priority.check,
    ] : ['Chưa đủ dữ liệu đối soát. Kiểm tra sổ hoàn và lịch sử từng đơn.']),
    E('shield')+' **Bảo hành** · Gemini '+w.gemini+' · Spotify '+w.spotify+' · Trễ hẹn '+w.warrantyLate,
    E('icon_search')+' Chưa phân công '+w.unassigned+' việc · Cần đối chiếu hoàn tiền '+w.refundReview,
    E('brand_nitro')+' **Nitro 12 tháng** · Còn 7 ngày: '+n.d7+' · 3 ngày: '+n.d3+' · 1 ngày: '+n.d1+
      '\nHôm nay '+n.today+' · Quá hạn '+n.late+' · Cần xác minh '+n.review,
  ].join('\n') : 'Chưa đọc được lịch xử lý. Kiểm tra lại trên trang quản trị.';
  const backups = report.backups ?? [];
  const probe = report.probe;
  const { waiting } = report;
  const alert = waiting?.three || waiting === null || backups.some(b => b?.state !== 'READY') || probe?.stale || probe?.trouble?.failed || !w || w.warrantyLate || w.unassigned || n.late || n.today || n.d1 || report.aged || report.refunds || report.due?.late || report.sources.some(s =>
    s.status !== 'READY' || !s.available || s.stockouts || s.blocked || s.changes || s.expiring);
  const card = new ContainerBuilder().setAccentColor(alert ? 0xf2ae55 : 0x48cba1)
    .addTextDisplayComponents(display('## ' + E('icon_chart') + ' Vận hành Cenar · ' + date(vnDate(report.at))),
      display(E('panel_order') + ' **' + report.processing + ' đơn đang xử lý** · ' + report.aged + ' đơn từ 7 ngày'
        + (report.oldest ? '\nĐơn cũ nhất tạo ngày ' + date(report.oldest) : '')
        + '\n' + E('icon_wallet') + ' **' + report.refunds + ' đơn chờ hoàn**' + dueLine(report.due) + lateLine(report.late)),
      ...(waiting !== undefined ? [display(E('ticket_open') + ' **Khách đang chờ shop trả lời**\n' + waitingLines(waiting))] : []))
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true))
    .addTextDisplayComponents(display(summary+'\n[Phân công và xem hạn xử lý](https://cenarstore.xyz/admin/follow-up)'),
      display(lines.join('\n\n')),
      ...(backups.length ? [display(E('icon_folder') + ' **Sao lưu dữ liệu**\n' + backups.map(backupLine).join('\n'))] : []),
      ...(probe !== undefined ? [display(E('icon_search') + ' **Website và bot trong 24 giờ**\n' + probeLine(probe))] : []),
      display('[Xem cảnh báo và xử lý đơn](https://cenarstore.xyz/admin/operations) · <t:' + Math.floor(report.at/1000) + ':t>'));
  return withUniqueCustomEmoji({ components: [card], flags: MessageFlags.IsComponentsV2,
    allowedMentions: { parse: [], users: [], roles: [], repliedUser: false } }, { guildId: STORE, seed: vnDate(report.at) });
}

let active;
export function readDailyCenter(guildId) {
  if (guildId !== STORE || !active) return null;
  try { return active.view(); } catch { return null; }
}

// One writer per date. A crash/timeout after the claim needs manual review, never a blind resend.
export function dailyRunner({ db, client, now = Date.now, read = getSupplierCatalogHealth,
  settings = getGuildConfig, warn = console.warn, readStores = readStoreHealth, readProbe = readProbeSummary,
  readWaiting = readWaitingTickets }) {
  let route = 'STARTING', busy = false, retryAt = 0;
  const last = db.prepare('SELECT day,state,summary FROM admin_daily_ops ORDER BY day DESC LIMIT 7');
  const find = db.prepare('SELECT state FROM admin_daily_ops WHERE day=?');
  const reserve = db.prepare("INSERT OR IGNORE INTO admin_daily_ops(day,state,summary) VALUES(?,'PENDING',?)");
  const mark = db.prepare('UPDATE admin_daily_ops SET state=? WHERE day=?');
  const view = () => {
    const time = now(), day = vnDate(time);
    const history = last.all().map(r => ({ day:r.day, state:r.state, ...JSON.parse(r.summary) }));
    const today = history.find(h => h.day === day);
    return { current: dailySnapshot(db, time, read), route, history,
      nextAt: dueToday(time) + (today ? dayMs : 0) };
  };
  async function tick() {
    if (busy || now() < retryAt) return;
    busy = true;
    try {
      const time = now(), day = vnDate(time);
      if (find.get(day)) { route = 'RECORDED'; retryAt = dueToday(time + dayMs); return; }
      const due = dueToday(time);
      const guild = client.guilds.cache.get(STORE);
      const channel = await guild?.channels.fetch(STORE_ONE_REMINDER_CHANNEL_ID, { force:true });
      if (!channel || channel.id !== STORE_ONE_REMINDER_CHANNEL_ID ||
          !restrictedToManagers(channel, guild, settings(STORE)?.manager_role_id, client.user.id)) {
        route = 'NO_PRIVATE_CHANNEL';
        retryAt = time < due ? Math.min(time + 300000, due) : time + 300000;
        return;
      }
      route = 'READY';
      if (time < due) { retryAt = Math.min(time + 3600000, due); return; }
      const [stores, probe, waiting] = await Promise.all([readStores(), readProbe(),
        readWaiting({ db, guild, now: time }).catch(() => null)]);
      const backups = stores.map(store => store.backup ?? null);
      if (day !== vnDate(now())) return;
      const report = { ...dailySnapshot(db, time, read), backups, probe };
      let late = null, promised = null;
      try { late = lateTotals(db); promised = dueTotals(db, time); } catch { /* The rest of the morning card is still useful. */ }
      const card = dailyMessage({ ...report, waiting, late, due: promised });
      if (!reserve.run(day, JSON.stringify(report)).changes) return;
      try {
        const sent = await channel.send({ ...card, flags: card.flags | MessageFlags.SuppressNotifications,
          nonce: 'ops-' + day, enforceNonce: true });
        mark.run(sent?.id ? 'SENT' : 'CHECK', day);
      } catch {
        mark.run('CHECK', day);
        warn('[DAILY-OPS] VERIFY_DISCORD');
      }
      db.prepare('DELETE FROM admin_daily_ops WHERE day < ?').run(vnDate(time - 6 * dayMs));
    } catch {
      route = 'UNAVAILABLE';
      retryAt = now() + 300000;
      warn('[DAILY-OPS] CHECK_REQUIRED');
    } finally { busy = false; }
  }
  return { view, tick };
}

export function startDailyCenter(db, client) {
  if (active) return;
  const runner = dailyRunner({ db, client });
  const timer = setInterval(runner.tick, 60000);
  timer.unref();
  active = { ...runner, timer };
  // The first interval also lets supplier probes and emoji setup finish on a cold boot.
}

export function stopDailyCenter() {
  if (active) clearInterval(active.timer);
  active = undefined;
}
