import { storeHealth } from './storeHealth.js';

// Loopback only. The parent stays independent of either Discord event loop.
// Never call a supplier, retry a write, restart the bots or notify a user.
export function startLauncherMonitor(ports, { request = fetch, log = console.log } = {}) {
  let stopped = false;
  let timer;
  let previous;
  async function check(name, port) {
    try {
      const response = await request('http://127.0.0.1:' + port + '/api/health', {
        signal: AbortSignal.timeout(5000), redirect: 'error',
      });
      if (response.status !== 200) {
        await response.body?.cancel();
        return 'unavailable';
      }
      return storeHealth(name, await response.json());
    } catch { return 'unreachable'; }
  }
  function schedule(ms) {
    timer = setTimeout(tick, ms);
    timer.unref?.();
  }
  async function tick() {
    const [first, second] = await Promise.all([check('store1', ports.store1Port), check('store2', ports.store2Port)]);
    if (stopped) return;
    const result = 'store1=' + first + ' store2=' + second;
    const healthy = first === 'ok' && second === 'ok';
    if (healthy || previous !== result) log('[LOCAL-HEALTH] ' + result);
    previous = result;
    schedule(healthy ? 15 * 60_000 : 60_000);
  }
  schedule(60_000);
  return () => { stopped = true; clearTimeout(timer); };
}
