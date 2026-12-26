import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { checkProduction, endpoints, SLOW_MS } from '../../scripts/check-production-health.mjs';

const period = 15 * 60_000;
const day = 24 * 60 * 60_000;
const names = Object.keys(endpoints);
const kinds = ['failed', 'recovered', 'slow'];

// Keep timestamps only on disk. The last verdict is intentionally not recycled
// across releases; a new launcher must collect its own evidence.
// A second file keeps when a sample failed, passed only on retry or was slow, so a fault that
// heals within a minute is still counted. It is separate because a rollback reads the first one.
export function startPublicMonitor({
  run = checkProduction, now = Date.now, log = console.log,
  file = '.vibehost/public-probe-times.json',
} = {}) {
  const troubleFile = file && file.replace(/(\.json)?$/, '-trouble.json');
  let samples = [];
  let trouble = [];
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
    try {
      trouble = JSON.parse(readFileSync(troubleFile, 'utf8'))
        .filter(row => Number.isSafeInteger(row?.at) && row.at > 0 && row.at <= started && kinds.includes(row.kind))
        .map(({ at, kind }) => ({ at, kind })).slice(-300);
    } catch (err) {
      if (err.code !== 'ENOENT') log('[PUBLIC-HEALTH] trouble history unavailable');
    }
  }
  function save(target, value) {
    try {
      writeFileSync(target + '.tmp', JSON.stringify(value), { mode: 0o600 });
      renameSync(target + '.tmp', target);
    } catch { log('[PUBLIC-HEALTH] history write failed'); }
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
    const recent = trouble.filter(row => row.at > now() - day);
    return {
      coverageStart: coveredSince,
      sampledAt: latest?.sampledAt ?? null,
      results: latest?.results ?? null,
      stale: age >= 2 * period,
      samples24h: history.length,
      gaps24h,
      trouble24h: {
        ...Object.fromEntries(kinds.map(kind => [kind, recent.filter(row => row.kind === kind).length])),
        lastAt: recent.at(-1)?.at ?? null,
      },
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
    const failedOnce = new Set();
    const slow = new Set();
    try {
      await run({ log: () => {}, onResult(name, result, elapsed) {
        if (!names.includes(name)) return;
        results[name] = result === 'ok' ? 'ok' : result === 'HTTP 403' ? 'denied' : 'failed';
        if (results[name] === 'failed') failedOnce.add(name);
        else if (results[name] === 'ok' && elapsed >= SLOW_MS) slow.add(name);
      } });
      if (stopped) return;
      if (names.some(key => !results[key])) throw new Error('incomplete');
      const sampledAt = now();
      latest = { sampledAt, results };
      samples = [...samples.filter(t => t > sampledAt - day), sampledAt].slice(-100);
      gapReported = false;
      const state = names.every(key => results[key] === 'ok') ? 'OK' : 'ALERT';
      // One entry per sample, the worst of the three.
      const kind = names.some(key => results[key] === 'failed' || (results[key] === 'denied' && failedOnce.has(key)))
        ? 'failed' : failedOnce.size ? 'recovered' : slow.size ? 'slow' : null;
      log('[PUBLIC-HEALTH] ' + state + ' ' + names.map(key => key + '=' + results[key]
        + (results[key] === 'ok' && failedOnce.has(key) ? '(retry)' : slow.has(key) ? '(slow)' : '')).join(' '));
      if (kind) trouble = [...trouble.filter(row => row.at > sampledAt - day), { at: sampledAt, kind }];
      if (file) {
        save(file, samples);
        if (kind) save(troubleFile, trouble);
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
