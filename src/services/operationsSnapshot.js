import { STORE_FORUMS } from '../config/storeForums202611.js';
import { PermissionFlagsBits } from 'discord.js';
import { resolveLauncherPorts } from '../utils/ports.js';
import { BACKUP_STATES } from './backupHealth.js';

const core = ['ViewChannel', 'ReadMessageHistory', 'SendMessages', 'EmbedLinks', 'ManageChannels'];
export function getPermissionSummary(client, guildId) {
  const guild = client?.guilds?.cache?.get(guildId);
  const member = guild?.members?.me;
  if (!member?.permissions?.has) return null;
  const missing = core.filter(name => !member.permissions.has(PermissionFlagsBits[name]));
  const forum = guild.channels?.cache?.get(STORE_FORUMS.priceForumId);
  const effective = forum?.permissionsFor?.(member);
  const forumMissing = effective ? [...core.slice(0, 4), 'SendMessagesInThreads']
    .filter(name => !effective.has(PermissionFlagsBits[name])) : null;
  return { missing, forumMissing };
}

const count = n => Number.isSafeInteger(n) && n >= 0 ? n : null;
const flag = v => typeof v === 'boolean' ? v : null;
const SUPPLIER_REASON_KEYS = ['NO_PROFITABLE_PRICE','POLICY_EXCLUDED','NOT_REVIEWED','SOURCE_LOCKED','SOURCE_CHANGED','REFERENCE_UNVERIFIED','REFERENCE_STALE','INVALID_PRICING_POLICY','TERMS_UNVERIFIED','INVALID_OVERRIDE','SUPPLIER_DURATION_UNCONFIRMED','SUPPLIER_ACTIVATION_UNCONFIRMED'];
const supplierReasonCounts = value => Object.fromEntries(SUPPLIER_REASON_KEYS
  .filter(key => Number.isSafeInteger(value?.[key]) && value[key] >= 0)
  .map(key => [key, value[key]]));
const time = value => Number.isSafeInteger(value) && value > 0 ? value : null;
const backupSummary = value => BACKUP_STATES.includes(value?.state)
  ? { state: value.state, localAt: time(value.localAt), offsiteAt: time(value.offsiteAt) } : null;
const safePauseReason = value => typeof value === 'string' && value.length <= 120 ? value : null;
// The independent launcher records the last public probe. Never trigger a fresh probe here.
export async function readProbeSummary(request = fetch, env = process.env) {
  try {
    const { publicPort } = resolveLauncherPorts(env);
    const response = await request('http://127.0.0.1:' + publicPort + '/api/health/monitor', {
      signal: AbortSignal.timeout(1000), redirect: 'error',
    });
    if (response.status !== 200) return null;
    const row = await response.json();
    const checks = ['live','ready','catalog','store1','store2'];
    if (!count(row.sampledAt) || typeof row.stale !== 'boolean' || !row.results) return null;
    const trouble = row.trouble24h;
    return { checkedAt:row.sampledAt, stale:row.stale, samples:count(row.samples24h),
      gaps:count(row.gaps24h), failed:checks.filter(name => row.results[name] !== 'ok'),
      trouble: trouble ? { failed:count(trouble.failed), recovered:count(trouble.recovered),
        slow:count(trouble.slow), lastAt:time(trouble.lastAt) } : null };
  } catch { return null; }
}

export async function readStoreHealth(request = fetch, env = process.env) {
  const { store1Port, store2Port } = resolveLauncherPorts(env);
  // Loopback only. Without the key a store answers with the short public summary.
  const key = env.BOT_API_KEY?.trim();
  const headers = key ? { 'x-bot-api-key': key } : undefined;
  return Promise.all([store1Port, store2Port].map(async (port, index) => {
    const store = index + 1;
    try {
      const response = await request('http://127.0.0.1:' + port + '/api/health', {
        signal: AbortSignal.timeout(1500), redirect: 'error', headers,
      });
      const data = await response.json();
      if (data?.service !== 'cenar-store-bot' || typeof data.discordReady !== 'boolean'
        || ![200, 503].includes(response.status)) throw Error('Unexpected health response');
      const safety = data.discordSafety;
      return {
        store, ready: response.status === 200 && data.discordReady,
        uptime: count(Math.floor(data.uptime ?? NaN)),
        revision: /^[a-f0-9]{40}$/.test(data.commitSha || '') ? data.commitSha.slice(0,8) : null,
        backup: backupSummary(data.backup),
        rateLimits: count(data.discordRateLimits?.eventCount),
        blocked: count(safety?.blockedRequests),
        booking: store === 2 && typeof data.bookingStore?.status === 'string' ? data.bookingStore.status === 'ready' : null,
        overdue: store === 1 ? count(data.supplierAutobuyOrders?.monitor?.overdue) : null,
        reminderPaused: flag(safety?.reminderDmPaused),
        paused: flag(safety?.directMessagesPaused), quarantine: flag(safety?.applicationQuarantined),
        complianceHold: flag(safety?.complianceHold), pauseReason: safePauseReason(safety?.pauseReason),
        permissionBlocks: count(safety?.permissionBlocks), missing: count(data.permissionChecks?.missing),
        forumMissing: count(data.permissionChecks?.forumMissing),
        prices: store === 1 && data.priceSync?.status === 'checked' ? {
          pending: count(data.priceSync.pending), skipped: count(data.priceSync.skipped),
          prices: count(data.priceSync.prices), products: count(data.priceSync.products),
          content: count(data.priceSync.content), presentation: count(data.priceSync.presentation),
          checkedAt: Number.isFinite(data.priceSync.checkedAt) ? data.priceSync.checkedAt : null,
        } : null,
        suppliers: ['cdkvietnam', 'dopermind'].flatMap(name => {
          const source = data.supplierAutobuyCatalogs?.[name];
          if (!source?.enabled) return [];
          if (source.status !== 'READY') return [{ name, ready: false }];
          return [{ name, ready: true, stockouts: count(source.outOfStockCount),
            available: count(source.availableCount),
            checkedAt: Number.isFinite(Date.parse(source.checkedAt)) ? Date.parse(source.checkedAt) : null,
            costChanges: count(source.changedCostCount),
            // Keep loss warnings separate from the whole blocked catalog. The latter also includes
            // policy exclusions, unreviewed SKUs and locked supplier rows.
            blocked: count(source.blockedReasons?.NO_PROFITABLE_PRICE ?? 0),
            blockedTotal: count(source.blockedCount),
            unreviewed: count(source.unreviewedCount),
            locked: count(source.lockedCount),
            policyExcluded: count(source.blockedReasons?.POLICY_EXCLUDED ?? 0),
            blockedReasons: supplierReasonCounts(source.blockedReasons),
          }];
        }),
      };
    } catch {
      return { store, ready: null };
    }
  }));
}
