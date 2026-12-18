import * as nodeModule from 'node:module';
import { lstatSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

// Reuse compiled JS between supervised restarts, never application state.
export function enableStartupCache({
  root = process.cwd(), platform = process.platform, runtime = nodeModule,
  uid = process.getuid?.(), env = process.env,
} = {}) {
  if (platform !== 'linux' || !runtime.enableCompileCache ||
      env.NODE_DISABLE_COMPILE_CACHE || env.NODE_COMPILE_CACHE) return;
  const parent = join(root, '.vibehost');
  const dir = join(parent, 'compile-cache');
  function trusted(path, mask) {
    const stat = lstatSync(path);
    return stat.isDirectory() && stat.uid === uid && !(stat.mode & mask);
  }
  try {
    if (!trusted(parent, 0o022)) return;
    try {
      mkdirSync(dir, { mode: 0o700 });
    } catch (err) {
      if (err.code !== 'EEXIST') return;
    }
    if (!trusted(dir, 0o077)) return;
    const result = runtime.enableCompileCache(dir);
    if (!result.directory) return;
    console.log('[BOOT] JS compile cache enabled');
    return () => {
      try { runtime.flushCompileCache?.(); } catch { /* best effort */ }
    };
  } catch {
    // A cold start must always be possible, including on read-only hosts.
    return;
  }
}
