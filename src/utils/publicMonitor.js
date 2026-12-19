import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { checkProduction, endpoints } from '../../scripts/check-production-health.mjs';

const period = 15 * 60_000;
const day = 24 * 60 * 60_000;
const names = Object.keys(endpoints);

// Keep timestamps only on disk. The last verdict is intentionally not recycled
// across releases; a new launcher must collect its own evidence.
export function startPublicMonitor({
  run = checkProduction, now = Date.now, log = console.log,
  file = '.vibehost/public-probe-times.json',
} = {}) {
  let samples = [];
  let stopped = false;
  let latest = null;
  let timer;
  let gapReported = false;
  const started = now();
  if (file) {
    try {
      const saved = JSON.parse(readFileSync(file, 'utf8'));
      samples = saved.filter(t => Number.isSafeInteger(t) && t > 0 && t <= started)
        .sort((a, b) => a - b).slice(-100);
    } catch (err) {
      if (err.code !== 'ENOENT') log('[PUBLIC-HEALTH] history unavailable');
    }
  }
  function checkGap() {
    if (!gapReported && now() - (samples.at(-1) ?? started) >= 2 * period) {
      gapReported = true;
      log('[PUBLIC-HEALTH] ALERT missing two consecutive samples');
    }
  }
  function status() {
    const age = now() - (samples.at(-1) ?? started);
    const history = samples.filter(t => t > now() - day);
    let coveredSince = history[0] ?? null;
    let gaps24h = 0;
    for (let i = 1; i < history.length; i++) {
      if (history[i] - history[i - 1] >= 2 * period) {
        coveredSince = history[i];
        gaps24h++;
      }
    }
    return {
      coverageStart: coveredSince,
      sampledAt: latest?.sampledAt ?? null,
      results: latest?.results ?? null,
      stale: age >= 2 * period,
      samples24h: history.length,
      gaps24h,
    };
  }
  function schedule(ms) {
    timer = setTimeout(tick, ms);
    timer.unref?.();
  }
  async function tick() {
    checkGap();
    const begin = now();
    const results = {};
    try {
      await run({ log: () => {}, onResult(name, result) {
        if (!names.includes(name)) return;
        results[name] = result === 'ok' ? 'ok' : result === 'HTTP 403' ? 'denied' : 'failed';
      } });
      if (stopped) return;
      if (names.some(key => !results[key])) throw new Error('incomplete');
      const sampledAt = now();
      latest = { sampledAt, results };
      samples = [...samples.filter(t => t > sampledAt - day), sampledAt].slice(-100);
      gapReported = false;
      const state = names.every(key => results[key] === 'ok') ? 'OK' : 'ALERT';
      log('[PUBLIC-HEALTH] ' + state + ' ' + names.map(key => key + '=' + results[key]).join(' '));
      if (file) {
        try {
          writeFileSync(file + '.tmp', JSON.stringify(samples), { mode: 0o600 });
          renameSync(file + '.tmp', file);
        } catch { log('[PUBLIC-HEALTH] history write failed'); }
      }
    } catch {
      if (!stopped) log('[PUBLIC-HEALTH] ALERT monitor run incomplete');
    } finally {
      if (!stopped) schedule(Math.max(60_000, period - (now() - begin)));
    }
  }
  checkGap();
  schedule(75_000);
  const watchdog = setInterval(checkGap, 60_000);
  watchdog.unref?.();
  return { status, stop() { stopped = true; clearTimeout(timer); clearInterval(watchdog); } };
}
