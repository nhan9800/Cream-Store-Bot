// Every verdict a store may publish about itself. Anything else is not repeated into a log.
const VERDICTS = new Set(['ok', 'disk >=80%', 'disk >=90%', 'disk sample unavailable',
  'Discord authentication failed', 'Discord safeguard inactive', 'rate-limit monitor missing',
  'AutoBuy stopped', 'AutoBuy heartbeat stale']);

// Shared by the external GitHub probe and the supervisor's local safety net.
// Only fixed, non-identifying status strings may reach either log.
export function storeHealth(name, data, now = Date.now()) {
  if (data?.ok !== true) return 'unhealthy';
  if (data.discordReady !== true) return 'Discord disconnected';
  // Without the API key a store answers with its own verdict instead of the details behind it.
  if ('check' in data) return VERDICTS.has(data.check) ? data.check : 'unhealthy';
  if (name === 'store1' && data.hostingDisk !== 'ok') {
    if (data.hostingDisk === 'warning') return 'disk >=80%';
    if (data.hostingDisk === 'critical') return 'disk >=90%';
    return 'disk sample unavailable';
  }
  const safety = data.discordSafety;
  if (safety?.invalidAuthentication) return 'Discord authentication failed';
  if ((name === 'store1' || safety?.complianceHold || safety?.applicationQuarantined) &&
    (safety?.directMessagesPaused !== true || safety?.memberRecoveryPaused !== true)) {
    return 'Discord safeguard inactive';
  }
  if (!['MONITORING', 'RATE_LIMIT_OBSERVED'].includes(data.discordRateLimits?.status)) {
    return 'rate-limit monitor missing';
  }
  // The HTTP port opens before provider discovery and the first worker tick.
  if (name === 'store1' && !(Number.isFinite(data.uptime) && data.uptime >= 0 && data.uptime < 180)) {
    const worker = data.supplierAutobuyOrders;
    if (worker?.workerRunning !== true) return 'AutoBuy stopped';
    const age = now - Date.parse(worker.lastRunAt);
    if (!Number.isFinite(age) || age > 180_000 || age < -60_000) return 'AutoBuy heartbeat stale';
  }
  return 'ok';
}

// The health page is open to everyone. Outside readers get whether the store works and which release
// runs; suppliers, prices, customer counts and Discord ids stay behind the API key.
export function publicStoreHealth(name, data) {
  const { ok, service, commitSha, discordReady, hostingDisk, backup, telegramShop, uptime, timestamp } = data;
  return {
    ok, service, commitSha, discordReady, check: storeHealth(name, data), hostingDisk, backup,
    telegramShop: telegramShop && { status: telegramShop.status, customEmoji: telegramShop.customEmoji },
    uptime, timestamp,
  };
}
