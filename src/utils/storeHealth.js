// Shared by the external GitHub probe and the supervisor's local safety net.
// Only fixed, non-identifying status strings may reach either log.
export function storeHealth(name, data, now = Date.now()) {
  if (data?.ok !== true) return 'unhealthy';
  if (data.discordReady !== true) return 'Discord disconnected';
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
