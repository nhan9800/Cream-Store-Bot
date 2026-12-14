import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

// Public probes only. Never print response bodies, customer data or redirect destinations.
export const endpoints = {
  live: 'https://cenarstore.xyz/api/health/live',
  ready: 'https://cenarstore.xyz/api/health/ready',
  catalog: 'https://cenarstore.xyz/products',
  store1: 'https://api.cenarstore.xyz/api/health',
  store2: 'https://api.cenarstore.xyz/store2/api/health',
};

export async function probe(name, request = fetch, log = () => {}) {
  try {
    const response = await request(endpoints[name], {
      signal: AbortSignal.timeout(12_000), redirect: 'manual',
      headers: {
        'cache-control': 'no-cache', 'user-agent': 'Cenar-Health/1.0',
        ...(name === 'ready' ? { 'x-cenar-check': 'catalog' } : {}),
      },
    });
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
    if (data?.ok !== true) return 'unhealthy';
    if (name === 'store1' || name === 'store2') {
      if (data.discordReady !== true) return 'Discord disconnected';
      if (name === 'store1' && data.hostingDisk !== 'ok') {
        if (data.hostingDisk === 'warning') return 'disk >=80%';
        if (data.hostingDisk === 'critical') return 'disk >=90%';
        return 'disk sample unavailable';
      }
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
    return error.name === 'TimeoutError' ? 'timeout' : 'connection or format error';
  }
}

export async function checkProduction({ wait = delay, log = console.log, check = name => probe(name, fetch, log) } = {}) {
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
      const start = Date.now();
      const result = await check(name);
      log(`${name} ${Date.now() - start} ms — ${result}`);
      if (result === 'ok') {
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
