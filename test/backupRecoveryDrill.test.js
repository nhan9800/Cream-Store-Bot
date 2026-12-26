import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import Database from 'better-sqlite3';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// Losing the hosting leaves only the encrypted Telegram file and the two keys. This drill
// starts from exactly that and ends with a bot database that opens and reads every record.
const root = vi.hoisted(() => {
  const value = `./data/test-drill-${process.pid}-${Date.now()}`;
  process.env.ENV_FILE = '.env.backup-drill-not-present';
  process.env.DATABASE_PATH = `${value}/hosting/shopbot.sqlite`;
  process.env.BACKUP_DIRECTORY = `${value}/hosting/backups`;
  process.env.GUILD_ID = '987654321098765432';
  process.env.ENCRYPTION_KEY = 'drill-field-encryption-key';
  return value;
});

import { db, initDatabase } from '../src/database/db.js';
import { backupDatabase, getBackupHealth } from '../src/services/backupService.js';
import { createOrder } from '../src/services/orderService.js';
import { createTicket } from '../src/services/ticketService.js';
import { encrypt } from '../src/utils/crypto.js';

const run = promisify(execFile);
const key = 'drill-backup-passphrase-that-is-long-enough';
const folder = path.resolve(process.cwd(), root);
const file = path.join(folder, 'downloaded.sqlite.gz.cenc');

async function decryptOnNewMachine(name, env = {}, input = file) {
  const output = path.join(folder, 'new-machine', name);
  const result = await run(process.execPath, ['scripts/decrypt-backup.js', input, output], {
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, BACKUP_ENCRYPTION_KEY: key,
      ENCRYPTION_KEY: 'drill-field-encryption-key', ...env },
  }).then((done) => ({ code: 0, ...done }), (error) => error);
  return { output, code: result.code, text: result.stdout + result.stderr };
}

describe('recovering the shop from the off-host copy', () => {
  beforeAll(async () => {
    initDatabase();
    const customerId = '123456789012345678';
    const ticket = createTicket({ guildId: process.env.GUILD_ID, channelId: 'web-drill', customerId,
      openedById: customerId, ticketType: 'ORDER', supportSource: 'WEBSITE_ORDER' });
    createOrder({ orderCode: 'CN_770001', guildId: process.env.GUILD_ID, ticketId: ticket.id,
      ticketChannelId: ticket.channel_id, customerId, productName: 'Netflix Web', quantity: 1, totalAmount: 75_000,
      durationMonths: 1, orderLogChannelId: 'unavailable-log', createdById: customerId });
    db.prepare('UPDATE orders SET credential_password = ? WHERE order_code = ?').run(encrypt('mật-khẩu-giả'), 'CN_770001');

    vi.stubGlobal('fetch', vi.fn(async (_url, init) => {
      if (init.method === 'HEAD') return { status: 302 };
      const body = Buffer.from(init.body);
      const start = body.indexOf('application/octet-stream\r\n\r\n') + 'application/octet-stream\r\n\r\n'.length;
      fs.writeFileSync(file, body.subarray(start, body.lastIndexOf('\r\n--')));
      return { json: async () => ({ ok: true, result: { message_id: 7 } }) };
    }));
    process.env.TELEGRAM_BACKUP_TOKEN = 'drill-token';
    process.env.TELEGRAM_BACKUP_CHAT_ID = '-100123';
    process.env.BACKUP_ENCRYPTION_KEY = key;
    const report = await backupDatabase({ snapshot: false });
    expect(report.telegram.status).toBe('success');
  });
  afterAll(() => {
    vi.unstubAllGlobals();
    db.close();
    fs.rmSync(folder, { recursive: true, force: true });
  });

  it('brings back every table and lets a fresh bot read the protected fields', async () => {
    const { output, code, text } = await decryptOnNewMachine('shopbot.sqlite');
    expect(code).toBe(0);
    expect(text).toContain('integrity=ok');
    expect(text).toMatch(/987654321098765432 · 1 đơn/);
    expect(text).toContain('ENCRYPTION_KEY đúng');
    expect(text).not.toMatch(/mật-khẩu-giả|enc:v1:/);

    const restored = new Database(output, { readonly: true });
    const tables = "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name";
    const names = db.prepare(tables).pluck().all();
    expect(restored.prepare(tables).pluck().all()).toEqual(names);
    for (const name of names) {
      expect(restored.prepare(`SELECT * FROM "${name}"`).all(), name).toEqual(db.prepare(`SELECT * FROM "${name}"`).all());
    }
    restored.close();

    const boot = `const { db, initDatabase } = await import('./src/database/db.js');
      const { decrypt } = await import('./src/utils/crypto.js');
      initDatabase();
      const row = db.prepare("SELECT credential_password AS p FROM orders WHERE order_code = 'CN_770001'").get();
      console.log('READ=' + decrypt(row.p) + ' ' + db.pragma('integrity_check', { simple: true }));
      process.exit(0);`;
    const { stdout } = await run(process.execPath, ['--input-type=module', '-e', boot], {
      env: { ...process.env, DATABASE_PATH: path.relative(process.cwd(), output) },
    });
    expect(stdout).toContain('READ=mật-khẩu-giả ok');
  });

  it('explains a wrong key or a broken file and leaves nothing half-restored', async () => {
    const wrong = await decryptOnNewMachine('wrong.sqlite', { BACKUP_ENCRYPTION_KEY: `${key}-other` });
    expect(wrong.code).toBe(1);
    expect(wrong.text).toContain('BACKUP_ENCRYPTION_KEY không đúng');
    expect(wrong.text).not.toMatch(/\bat .*\.js/);

    const cut = path.join(folder, 'cut.cenc');
    fs.writeFileSync(cut, fs.readFileSync(file).subarray(0, 30));
    const partial = await decryptOnNewMachine('partial.sqlite', {}, cut);
    expect(partial.code).toBe(1);
    expect(partial.text).toContain('Hãy tải lại tệp');
    expect(fs.readdirSync(path.join(folder, 'new-machine')).filter((name) => /wrong|partial/.test(name))).toEqual([]);
  });

  it('warns when the field key does not belong to this data', async () => {
    const other = await decryptOnNewMachine('other-key.sqlite', { ENCRYPTION_KEY: 'a-different-field-key' });
    expect(other.code).toBe(3);
    expect(other.text).toContain('ENCRYPTION_KEY không khớp');
    expect(fs.existsSync(other.output)).toBe(true);
  });

  it('reports the fresh off-host copy as healthy, and a stopped one as late', () => {
    expect(getBackupHealth()).toEqual({ state: 'READY', localAt: expect.any(Number), offsiteAt: expect.any(Number) });
    expect(getBackupHealth(Date.now() + 27 * 3600_000).state).toBe('LOCAL_LATE');
  });
});
