import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getRemoteKeepCount, pruneGoogleDriveBackups, pruneTelegramBackups } from '../src/services/backupRemoteRetention.js';

afterEach(() => vi.unstubAllGlobals());

describe('remote backup retention', () => {
  it('saves the new receipt before pruning and stops immediately on flood control', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cenar-retention-'));
    try {
      const statePath = path.join(dir, 'state.json');
      const now = Date.now();
      const entries = [1, 2, 3].map(messageId => ({
        messageId, sentAt: new Date(now - (3 - messageId) * 1000).toISOString(),
      }));
      fs.writeFileSync(statePath, JSON.stringify({ telegram: entries.slice(0, 2) }));
      let persisted;
      const mock = vi.fn(async () => {
        persisted = JSON.parse(fs.readFileSync(statePath, 'utf8')).telegram[0];
        return { status: 429, json: async () => ({ ok: false, parameters: { retry_after: 3600 } }) };
      });
      vi.stubGlobal('fetch', mock);
      const result = await pruneTelegramBackups({ statePath, token: 't', chatId: 'c', keep: 1, now, newEntry: entries[2] });
      expect(persisted).toEqual(entries[2]);
      expect(mock).toHaveBeenCalledOnce();
      expect(Date.parse(result.retryAt)).toBeGreaterThanOrEqual(now + 3600_000);
      expect(JSON.parse(fs.readFileSync(statePath, 'utf8')).telegram).toEqual(entries.reverse());
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  it('defaults to keeping only the newest backup', () => {
    expect(getRemoteKeepCount({})).toBe(1);
    expect(getRemoteKeepCount({ BACKUP_REMOTE_KEEP: '3' })).toBe(3);
    expect(getRemoteKeepCount({ BACKUP_REMOTE_KEEP: '0' })).toBe(1);
    expect(getRemoteKeepCount({ BACKUP_REMOTE_KEEP: 'abc' })).toBe(1);
  });

  it('never submits expired Telegram messages and retains a failed recent receipt for retry', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cenar-retention-'));
    const statePath = path.join(dir, 'state.json');
    const now = Date.now();
    fs.writeFileSync(statePath, JSON.stringify({ telegram: [
      { messageId: 1, sentAt: new Date(now - 72 * 3600e3).toISOString() },
      { messageId: 4, sentAt: new Date(now - 48 * 3600e3).toISOString() },
      { messageId: 2, sentAt: new Date(now - 20 * 3600e3).toISOString() },
    ] }));
    const mock = vi.fn(async () => ({ status: 400, json: async () => ({ ok: false, description: 'Bad Request: message can\'t be deleted' }) }));
    vi.stubGlobal('fetch', mock);
    const result = await pruneTelegramBackups({
      statePath, token: 't', chatId: 'c', keep: 1, now,
      newEntry: { messageId: 3, sentAt: new Date(now).toISOString() },
    });
    expect(mock).toHaveBeenCalledOnce();
    expect(JSON.parse(mock.mock.calls[0][1].body).message_id).toBe(2);
    expect(result.expired).toBe(2);
    expect(result.failed).toEqual([{ messageId: 2, error: 'DELETE_NOT_ALLOWED' }]);
    const ids = JSON.parse(fs.readFileSync(statePath, 'utf8')).telegram.map((e) => e.messageId);
    expect(ids).toEqual([3, 2]);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('protects the new document, deduplicates per chat, and skips unsafe timestamps', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cenar-retention-'));
    try {
      const now = Date.now();
      const statePath = path.join(dir, 'state.json');
      const newEntry = { messageId: 7, chatId: 'c', sentAt: new Date(now).toISOString() };
      const previous = { messageId: 2, chatId: 'c', sentAt: new Date(now - 1000).toISOString() };
      fs.writeFileSync(statePath, JSON.stringify({ telegram: [
        { ...previous, messageId: '7' }, previous, { ...previous, messageId: '2' },
        { messageId: 5, sentAt: 'unknown' }, { messageId: 9, sentAt: new Date(now + 1000).toISOString() },
      ] }));
      const mock = vi.fn(async () => ({ status: 200, json: async () => ({ ok: true }) }));
      vi.stubGlobal('fetch', mock);
      await expect(pruneTelegramBackups({ statePath, token: 't', chatId: 'c', keep: 1, now,
        newEntry: { ...newEntry, messageId: 0 } })).rejects.toThrow('INVALID_RETENTION_INPUT');
      expect(mock).not.toHaveBeenCalled();
      expect(JSON.parse(fs.readFileSync(statePath, 'utf8')).telegram).toHaveLength(5);
      const result = await pruneTelegramBackups({ statePath, token: 't', chatId: 'c', keep: 1, now, newEntry });
      expect(mock).toHaveBeenCalledOnce();
      expect(JSON.parse(mock.mock.calls[0][1].body)).toEqual({ chat_id: 'c', message_id: 2 });
      expect(result).toMatchObject({ invalid: 2, expired: 0, failed: [], deleted: 1 });
      expect(JSON.parse(fs.readFileSync(statePath, 'utf8')).telegram).toEqual([newEntry]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('deletes older Google Drive copies of the same store only', async () => {
    const calls = [];
    vi.stubGlobal('fetch', vi.fn(async (url, init = {}) => {
      calls.push({ url: String(url), method: init.method || 'GET' });
      if (!init.method) {
        return { json: async () => ({ files: [
          { id: 'new', name: 'shopbot-store1-b.sqlite.gz.cenc' },
          { id: 'old', name: 'shopbot-store1-a.sqlite.gz.cenc' },
          { id: 'other', name: 'shopbot-store1-notes.txt' },
        ] }) };
      }
      return { status: 204, ok: true };
    }));
    const result = await pruneGoogleDriveBackups({ accessToken: 'x', folderId: 'f', prefix: 'shopbot-store1', keep: 1 });
    expect(result).toEqual({ deleted: 1, failed: [] });
    const deletes = calls.filter((c) => c.method === 'DELETE').map((c) => c.url);
    expect(deletes).toHaveLength(1);
    expect(deletes[0]).toContain('/files/old?');
    expect(new URL(calls[0].url).searchParams.get('q')).toContain("name contains 'shopbot-store1-'");
  });
});
