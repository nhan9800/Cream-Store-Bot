import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
const hour = 3600_000;
const vHostMiB = 3072;
let monitor;

// statfs can report the node's entire filesystem on a shared host. Measure
// allocated blocks below the container instead. Never follow symlinks or mounts.
export async function allocatedKiB() {
  const { stdout } = await run('du', ['-skx', '.'], {
    timeout: 30_000, maxBuffer: 4096, windowsHide: true,
  });
  const kiB = Number(stdout.match(/^(\d+)\s+\.\s*$/)?.[1]);
  if (!Number.isSafeInteger(kiB) || kiB < 1) throw new Error('Invalid disk measurement');
  return kiB;
}

export function createDiskMonitor({ measure = allocatedKiB, quotaMiB = vHostMiB, now = Date.now, log = console.log } = {}) {
  let busy = false;
  let lastSample;
  let status = 'pending';
  async function sample() {
    if (busy) return;
    busy = true;
    try {
      if (!Number.isSafeInteger(quotaMiB) || quotaMiB <= 0) throw new Error('Invalid quota');
      const used = await measure();
      const percent = used / (quotaMiB * 1024) * 100;
      status = percent >= 90 ? 'critical' : percent >= 80 ? 'warning' : 'ok';
      log(`[hosting-disk] ${status} allocatedMiB=${Math.ceil(used / 1024)} quotaMiB=${quotaMiB}`);
    } catch {
      status = 'unknown';
      log('[hosting-disk] sample unavailable');
    } finally {
      lastSample = now();
      busy = false;
    }
  }
  return {
    sample,
    read: () => lastSample != null && now() - lastSample > 2 * hour ? 'stale' : status,
  };
}

export function startHostingDiskMonitor() {
  // Both stores share one volume. The second process never scans it.
  if (process.env.IS_CHILD_BOT !== 'true' || process.env.ENV_FILE !== '.env'
    || process.platform !== 'linux' || process.env.NODE_ENV !== 'production') return () => undefined;
  if (!monitor) {
    monitor = createDiskMonitor({ quotaMiB: Number(process.env.VIBEHOST_QUOTA_MIB || vHostMiB) });
    setTimeout(monitor.sample, 15_000).unref();
    setInterval(monitor.sample, hour).unref();
  }
  return monitor.read;
}
