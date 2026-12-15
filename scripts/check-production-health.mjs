import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { storeHealth } from '../src/utils/storeHealth.js';

// Public probes only. Never print response bodies, customer data or redirect destinations.
export const endpoints = {
  live: 'https://cenarstore.xyz/api/health/live',
  ready: 'https://cenarstore.xyz/api/health/ready',
  catalog: 'https://cenarstore.xyz/products',
  store1: 'https://api.cenarstore.xyz/api/health',
  store2: 'https://api.cenarstore.xyz/store2/api/health',
};

export async function probe(name, request = fetch, log = () => {}, now = Date.now) {
  const start = now();
  const signal = AbortSignal.timeout(12_000);
  let headersMs;
  try {
    const response = await request(endpoints[name], {
      signal, redirect: 'manual',
      headers: {
        'cache-control': 'no-cache', 'user-agent': 'Cenar-Health/1.0',
        ...(name === 'ready' ? { 'x-cenar-check': 'catalog' } : {}),
      },
    });
    headersMs = now() - start;
    if (response.status !== 200) {
      if (response.status === 403) {
        // Ray IDs let the owner find the matching event. A Ray alone does not
        // establish whether the origin or the edge denied the request.
        const ray = response.headers.get('cf-ray') || '';
        const challenge = response.headers.get('cf-mitigated') === 'challenge';
        log(`${name} denied. Ray ${/^[a-f0-9]{12,32}-[A-Z]{3}$/.test(ray) ? ray : 'unavailable'}. ${challenge ? 'Edge challenge.' : 'Source unconfirmed.'}`);
      }
      await response.body?.cancel();
      return 'HTTP ' + response.status;
    }
    if (name === 'catalog') {
      const html = await response.text();
      return /href=["']\/products\/[1-9]\d*["']/.test(html) && html.includes('Cenar') ? 'ok' : 'catalog unavailable';
    }
    const data = await response.json();
    if ((name === 'ready' || name === 'live') && Number.isFinite(data?.uptime) && data.uptime >= 0) {
      log(`${name} web process uptime ${Math.floor(data.uptime)}s.`);
    }
    if (data?.ok !== true) return 'unhealthy';
    if (name === 'store1' || name === 'store2') {
      const result = storeHealth(name, data, now());
      // main's push probe precedes production promotion. The previous
      // Booking release has no dedicated REST listener until that promotion.
      if (name === 'store2' && result === 'rate-limit monitor missing'
        && data.discordRateLimits?.status === 'DISABLED_OTHER_STORE' && data.discordSafety
        && !('pauseReason' in data.discordSafety) && process.env.GITHUB_EVENT_NAME === 'push') {
        log('::warning::Booking still running with its previous rate-limit configuration. Verify after promotion.');
        return 'ok';
      }
      return result;
    } else {
      if (data.revisionReady !== true) return 'revision mismatch';
      if (name === 'ready' && !(data.dependencies?.store1 === true && data.dependencies?.store2 === true)) {
        return 'upstream unavailable';
      }
      if (name === 'ready') {
        if (data.catalogReady === true) log('Catalog data verified by the website. Public HTML checked separately.');
        else if ('catalogReady' in data) return 'catalog unavailable';
        else log('Catalog data check not supported by this web release.');
      }
    }
    return 'ok';
  } catch (error) {
    if (signal.aborted || error?.name === 'TimeoutError') {
      log(`${name} timeout ${headersMs === undefined ? 'before headers' : 'reading body'}.`);
      return 'timeout';
    }
    return 'connection or format error';
  } finally {
    if (headersMs !== undefined) {
      log(`${name} headers ${headersMs} ms, body ${Math.max(0, now() - start - headersMs)} ms.`);
    }
  }
}

export async function checkProduction({ wait = delay, log = console.log, now = Date.now, check = name => probe(name, fetch, log, now) } = {}) {
  let pending = Object.keys(endpoints);
  const web = ['live', 'ready', 'catalog'];
  const denied = new Set();
  const stopped = new Set();
  const confirmed = new Set();
  for (const pause of [0, 20_000, 40_000]) {
    if (pause) await wait(pause);
    const failures = [];
    // Sequential across the shared hosting. Retry only the failing checks.
    for (const name of pending) {
      const start = now();
      const result = await check(name);
      const elapsed = now() - start;
      log(`${name} ${elapsed} ms — ${result}`);
      if (result === 'ok') {
        if (pause) log(`::warning::${name} recovered on retry. Check the earlier failure in this run.`);
        if (elapsed >= 5000) log(`::warning::${name} slow response (${elapsed} ms).`);
        confirmed.add(name);
      } else if (result === 'HTTP 403') {
        // A denied runner cannot determine health. Do not retry an access
        // denial or let it mask a previous 5xx, timeout or invalid response.
        if (!web.includes(name) || pause) stopped.add(name);
        else denied.add(name);
        log(`::warning::${name} denied this monitoring request (HTTP 403). Status unknown.`);
      } else {
        failures.push(name);
      }
    }
    pending = failures;
    if (!pending.length) break;
  }
  // A ready response already verifies liveness. If ready is unavailable to
  // this runner, require a working website and both independent bot checks.
  if (denied.size && !web.some(name => confirmed.has(name))) {
    log('::error::Website could not be verified from this runner.');
    return [...pending, ...stopped, ...denied];
  }
  return [...pending, ...stopped];
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const failed = await checkProduction();
  if (failed.length) {
    console.error('::error::Cenar production checks failed after retries - ' + failed.join(', '));
    process.exitCode = 1;
  }
}
