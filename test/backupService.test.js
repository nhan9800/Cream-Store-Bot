import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const testPaths = vi.hoisted(() => {
  const token = `${process.pid}-${Date.now()}`;
  const database = `./data/test-backup-${token}.sqlite`;
  const backups = `./data/test-backups-${token}`;
  process.env.ENV_FILE = '.env.test-backup-not-present';
  process.env.DATABASE_PATH = database;
  process.env.BACKUP_DIRECTORY = backups;
  process.env.ENCRYPTION_KEY = 'test-backup-key';
  return { database, backups };
});

import { db, initDatabase } from '../src/database/db.js';
import { backupDatabase, readLatestBackupStatus, verifyBackupRestore } from '../src/services/backupService.js';

describe('backup restore verification and status reporting', () => {
  beforeAll(() => initDatabase());

  beforeEach(() => {
    delete process.env.TELEGRAM_BACKUP_TOKEN;
    delete process.env.TELEGRAM_BACKUP_CHAT_ID;
    delete process.env.GD_CLIENT_EMAIL;
    delete process.env.GD_PRIVATE_KEY;
    delete process.env.GD_FOLDER_ID;
    delete process.env.BACKUP_ENCRYPTION_KEY;
    vi.unstubAllGlobals();
  });

  afterAll(() => {
    db.close();
    const databasePath = path.resolve(process.cwd(), testPaths.database);
    for (const suffix of ['', '-shm', '-wal']) fs.rmSync(`${databasePath}${suffix}`, { force: true });
    fs.rmSync(path.resolve(process.cwd(), testPaths.backups), { recursive: true, force: true });
  });

  it('restores every scheduled backup and reports unconfigured remote targets accurately', async () => {
    const first = await backupDatabase({ snapshot: false });
    const second = await backupDatabase({ snapshot: false });

    expect(first.backupPath).not.toBe(second.backupPath);
    expect(second).toMatchObject({
      overallStatus: 'local_only',
      local: { status: 'success' },
      restoreVerification: { status: 'success', integrity: 'ok' },
      telegram: { status: 'skipped', reason: 'not_configured' },
      googleDrive: { status: 'skipped', reason: 'not_configured' },
    });
    expect(second.restoreVerification.tableCount).toBeGreaterThan(0);

    const savedStatus = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), testPaths.backups, 'latest-status.json'), 'utf8'));
    expect(savedStatus.backupPath).toBe(second.backupPath);
    expect(savedStatus.overallStatus).toBe('local_only');

    const storeStatusPath = path.resolve(process.cwd(), testPaths.backups, 'latest-status-shopbot-store1.json');
    expect(JSON.parse(fs.readFileSync(storeStatusPath, 'utf8')).backupPath).toBe(second.backupPath);
    expect(readLatestBackupStatus()).toMatchObject({ backupPath: second.backupPath, overallStatus: 'local_only' });
  });

  it('marks partial Telegram configuration as failed instead of successful', async () => {
    process.env.TELEGRAM_BACKUP_TOKEN = 'configured-without-chat-id';
    const report = await backupDatabase({ snapshot: false });

    expect(report.overallStatus).toBe('degraded');
    expect(report.telegram).toEqual({ status: 'failed', reason: 'incomplete_configuration' });
  });

  it('never uploads a plaintext database when the encryption key is missing or weak', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    process.env.TELEGRAM_BACKUP_TOKEN = 'telegram-token';
    process.env.TELEGRAM_BACKUP_CHAT_ID = '-100123';

    const missing = await backupDatabase({ snapshot: false });
    expect(missing.telegram).toEqual({ status: 'failed', reason: 'encryption_key_missing' });
    expect(missing.overallStatus).toBe('degraded');

    process.env.BACKUP_ENCRYPTION_KEY = 'too-short';
    const weak = await backupDatabase({ snapshot: false });
    expect(weak.telegram).toEqual({ status: 'failed', reason: 'encryption_key_too_short' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('leaves existing copies alone without a message receipt, even after an HTTP success', async () => {
    const mock = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ ok: true, result: {} }) }));
    vi.stubGlobal('fetch', mock);
    process.env.TELEGRAM_BACKUP_TOKEN = 'telegram-token';
    process.env.TELEGRAM_BACKUP_CHAT_ID = '-100123';
    process.env.BACKUP_ENCRYPTION_KEY = 'k'.repeat(40);
    const report = await backupDatabase({ snapshot: false });
    expect(report.telegram).toMatchObject({ status: 'failed', error: 'NO_RECEIPT' });
    expect(report.restoreVerification.integrity).toBe('ok');
    expect(mock.mock.calls.map(([, options]) => options.method)).toEqual(['HEAD', 'POST']);
  });

  it('uploads only the encrypted copy to Telegram and removes the temporary file', async () => {
    const bodies = [];
    vi.stubGlobal('fetch', vi.fn(async (_url, init) => {
      if (init.method === 'HEAD') return { status: 302 };
      bodies.push(Buffer.from(init.body));
      return { json: async () => ({ ok: true, result: { message_id: 42 } }) };
    }));
    process.env.TELEGRAM_BACKUP_TOKEN = 'telegram-token';
    process.env.TELEGRAM_BACKUP_CHAT_ID = '-100123';
    process.env.BACKUP_ENCRYPTION_KEY = 'k'.repeat(40);

    const report = await backupDatabase({ snapshot: false });
    expect(report.telegram).toEqual({ status: 'success', messageId: 42, slot: expect.stringMatching(/@(03|15)$/), retention: { keep: 1, deleted: 0, failed: 0 } });
    expect(report.encryption).toMatchObject({ status: 'success', algorithm: 'aes-256-gcm+scrypt' });
    expect(report.overallStatus).toBe('success');
    expect(bodies).toHaveLength(1);
    expect(bodies[0].includes(Buffer.from('SQLite format 3'))).toBe(false);
    expect(bodies[0].includes(Buffer.from('CENARBK1'))).toBe(true);
    expect(bodies[0].includes(Buffer.from('.sqlite.gz.cenc'))).toBe(true);
    const leftovers = fs.readdirSync(path.resolve(process.cwd(), testPaths.backups)).filter((name) => name.endsWith('.cenc'));
    expect(leftovers).toEqual([]);
  });

  it('keeps only the newest Telegram backup by deleting the previous message', async () => {
    const statePath = path.resolve(process.cwd(), testPaths.backups, 'remote-state-shopbot-store1.json');
    // Giả lập bản của hôm qua (đã gửi 24 giờ trước) để bot được phép gửi ở lượt hiện tại.
    const previous = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    expect(previous.telegram.map((entry) => entry.messageId)).toEqual([42]);
    fs.writeFileSync(statePath, JSON.stringify({
      telegram: [
        { messageId: 40, chatId: '-100123', sentAt: new Date(Date.now() - 60 * 3600 * 1000).toISOString() },
        { messageId: 41, chatId: '-100123', sentAt: new Date(Date.now() - 30 * 3600 * 1000).toISOString() },
        { ...previous.telegram[0], sentAt: new Date(Date.now() - 24 * 3600 * 1000).toISOString() },
      ],
    }));
    const { __resetTelegramDayForTests } = await import('../src/services/backupService.js');
    __resetTelegramDayForTests();
    const calls = [];
    vi.stubGlobal('fetch', vi.fn(async (url, init) => {
      calls.push({ url: String(url), method: init.method, body: init.body });
      if (init.method === 'HEAD') return { status: 302 };
      if (String(url).endsWith('/deleteMessage')) return { json: async () => ({ ok: true, result: true }) };
      return { json: async () => ({ ok: true, result: { message_id: 43 } }) };
    }));
    process.env.TELEGRAM_BACKUP_TOKEN = 'telegram-token';
    process.env.TELEGRAM_BACKUP_CHAT_ID = '-100123';
    process.env.BACKUP_ENCRYPTION_KEY = 'k'.repeat(40);

    const report = await backupDatabase({ snapshot: false });
    expect(report.telegram).toMatchObject({ status: 'success', messageId: 43, retention: { keep: 1, deleted: 2, failed: 0, expired: 1 } });
    const deletedIds = calls.filter((c) => c.url.endsWith('/deleteMessage')).map((c) => JSON.parse(c.body).message_id).sort();
    expect(deletedIds).toEqual([41, 42]);
    const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    expect(state.telegram.map((entry) => entry.messageId)).toEqual([43]);

    // Cùng lượt giờ (03:00 hoặc 15:00 VN) thì không gửi thêm, kể cả sau khi bot khởi động lại.
    __resetTelegramDayForTests();
    const again = await backupDatabase({ snapshot: false });
    expect(again.telegram).toMatchObject({ status: 'skipped', reason: 'already_sent_this_slot' });
    expect(again.telegram.slot).toMatch(/^\d{4}-\d{2}-\d{2}@(03|15)$/);
    expect(calls.map(call => call.method)).toEqual(['HEAD', 'POST', 'POST', 'POST']);
  });

  it('does not upload or repeat the probe while Telegram requests a delay', async () => {
    const statePath = path.resolve(process.cwd(), testPaths.backups, 'remote-state-shopbot-store1.json');
    fs.writeFileSync(statePath, JSON.stringify({ telegram: [] }));
    const { __resetTelegramDayForTests } = await import('../src/services/backupService.js');
    __resetTelegramDayForTests();
    process.env.TELEGRAM_BACKUP_TOKEN = 'telegram-token';
    process.env.TELEGRAM_BACKUP_CHAT_ID = '-100123';
    process.env.BACKUP_ENCRYPTION_KEY = 'k'.repeat(40);
    const mock = vi.fn(async () => ({ status: 429, headers: { get: () => '7500' } }));
    vi.stubGlobal('fetch', mock);
    const before = Date.now();
    const report = await backupDatabase({ snapshot: false });
    expect(report.telegram).toMatchObject({ status: 'failed', error: 'HTTP_429' });
    expect(Date.parse(report.telegram.retryAt)).toBeGreaterThanOrEqual(before + 7500_000);
    const second = await backupDatabase({ snapshot: false });
    expect(second.telegram).toMatchObject({ reason: 'rate_limited', retryAt: report.telegram.retryAt });
    expect(mock).toHaveBeenCalledExactlyOnceWith('https://api.telegram.org/', expect.objectContaining({ method: 'HEAD' }));
  });

  it('rejects a file that cannot be restored as SQLite', () => {
    const corruptPath = path.resolve(process.cwd(), testPaths.backups, 'corrupt.sqlite');
    fs.mkdirSync(path.dirname(corruptPath), { recursive: true });
    fs.writeFileSync(corruptPath, 'not a sqlite database');
    expect(() => verifyBackupRestore(corruptPath)).toThrow();
  });
});
