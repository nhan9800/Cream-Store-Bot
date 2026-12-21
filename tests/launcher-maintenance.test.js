import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { it, expect } from 'vitest';

// Exercise the real supervisor handshake and proxy on Linux without loading
// either live store, its environment, dependencies, SQLite, or Discord.
it.runIf(process.platform === 'linux')('drains both child processes and serves maintenance until replacement', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cenar-drain-'));
  let child;
  try {
    fs.mkdirSync(path.join(dir, 'src/utils'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'src/services'));
    fs.mkdirSync(path.join(dir, 'src/database'));
    fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
    for (const file of ['index', 'services/bookingOperations', ...['ports', 'processLock', 'launcherConnection', 'launcherMonitor', 'storeHealth',
      'launcherResponse', 'oauthCallbackRouting', 'bookingPayos', 'startupCache', 'locale'].map(n => 'utils/' + n)]) {
      fs.copyFileSync('src/' + file + '.js', path.join(dir, 'src', file + '.js'));
    }
    fs.writeFileSync(path.join(dir, 'src/bootstrap.js'), `
      import fs from 'node:fs';
      export async function startBot() {
        fs.writeFileSync(process.env.ENV_FILE + '.live', 'yes');
        setInterval(() => {}, 1000);
        return {destroy() { fs.unlinkSync(process.env.ENV_FILE + '.live'); }};
      }`);
    fs.writeFileSync(path.join(dir, 'src/services/webhookServer.js'), 'export function stopWebhookServer() {}');
    for (const name of ['services/vinhDanhService', 'database/db']) {
      fs.writeFileSync(path.join(dir, 'src/' + name + '.js'), 'export function stopVinhDanhMaintenance() {}');
    }
    fs.writeFileSync(path.join(dir, 'functions.sh'), fs.readFileSync('scripts/vibehost-supervisor.sh', 'utf8').split('trap shutdown_supervisor')[0]);
    const listener = net.createServer().listen(0, '127.0.0.1');
    await once(listener, 'listening');
    const port = listener.address().port;
    await new Promise(resolve => listener.close(resolve));
    child = spawn('/bin/bash', ['-c', `
      export VIBEHOST_APP_ROOT="$PWD"
      source functions.sh
      SUPERVISOR_EXCLUSIVE=true
      node src/index.js &
      BOT_PID=$!
      trap stop_bot EXIT
      for n in {1..50}; do
        [[ -f .env.live && -f .env.store2.live ]] && break
        sleep 0.1
      done
      [[ -f .env.live && -f .env.store2.live ]] || exit 11
      prepare_update
      [[ ! -f .env.live && ! -f .env.store2.live && -n "$BOT_PID" ]] || exit 12
      echo DRAIN_OK
      read -t 5 -r finished
    `], { cwd: dir, env: { PATH: process.env.PATH, SERVER_PORT: String(port) } });
    const exit = once(child, 'exit');
    let output = '';
    for await (const line of child.stdout.iterator({ destroyOnReturn: false })) {
      output += line;
      if (!output.includes('DRAIN_OK')) continue;
      for (const url of ['/api/health', '/store2/api/health', '/webhooks/payos']) {
        const response = await fetch('http://127.0.0.1:' + port + url, { method: url.includes('payos') ? 'POST' : 'GET' });
        expect(response.status).toBe(503);
        expect(response.headers.get('retry-after')).toBe('5');
        expect((await response.json()).ok).toBe(false);
      }
      child.stdin.end('done\n');
      break;
    }
    expect((await exit)[0]).toBe(0);
    expect(output).toContain('DRAIN_OK');
    expect(fs.existsSync(path.join(dir, '.vibehost/launcher.lock'))).toBe(false);
  } finally {
    child?.stdin.end();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}, 25_000);
