import { it, expect, vi } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, chmodSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { enableStartupCache } from '../src/utils/startupCache.js';

it('supports old Node versions', () => {
  expect(enableStartupCache({ runtime: {} })).toBeUndefined();
});

it.runIf(process.platform === 'linux')('only uses a private trusted cache and respects opt out', () => {
  const root = mkdtempSync(join(tmpdir(), 'cenar-cache-'));
  const parent = join(root, '.vibehost');
  const dir = join(parent, 'compile-cache');
  const runtime = { enableCompileCache: vi.fn(directory => ({ directory })), flushCompileCache: vi.fn() };
  const boot = (env = {}) => enableStartupCache({ root, runtime, env });
  try {
    expect(boot()).toBeUndefined();
    mkdirSync(parent, { mode: 0o700 });
    expect(boot({ NODE_DISABLE_COMPILE_CACHE: '1' })).toBeUndefined();
    symlinkSync(root, dir);
    expect(boot()).toBeUndefined();
    rmSync(dir);
    boot()();
    expect(runtime.flushCompileCache).toHaveBeenCalledOnce();
    boot();
    chmodSync(dir, 0o777);
    expect(boot()).toBeUndefined();
    expect(runtime.enableCompileCache).toHaveBeenCalledTimes(2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
