import { afterEach, describe, expect, it, vi } from 'vitest';
import { probeTelegramTransport, telegramBackupRequest } from '../src/services/backupTelegramTransport.js';
import { scheduledBackupReason } from '../src/services/backupStartupPolicy.js';

afterEach(() => vi.unstubAllGlobals());
const send = () => telegramBackupRequest('private-token', 'sendDocument', {}, Buffer.from('encrypted'));
const networkError = (code, syscall) => Object.assign(new TypeError('fetch failed with private-token'), {
  cause: { code, syscall, message: 'private-token' },
});

describe('Telegram backup transport', () => {
  it('uses one isolated IPv4 retry after a connection failure', async () => {
    const fetchMock = vi.fn().mockRejectedValueOnce(networkError('ENETUNREACH'))
      .mockResolvedValueOnce({ json: async () => ({ ok: true, result: { message_id: 42 } }) });
    vi.stubGlobal('fetch', fetchMock);
    await expect(send()).resolves.toMatchObject({ result: { message_id: 42 } });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [[url, first], [retryUrl, retry]] = fetchMock.mock.calls;
    expect(url).toBe(retryUrl);
    expect(retry.body).toBe(first.body);
    expect(retry.signal).toBeInstanceOf(AbortSignal);
    expect(retry.dispatcher).toBeTruthy();
    expect(retry.redirect).toBe('error');
  });

  it.each(['ECONNRESET', 'ETIMEDOUT', 'UND_ERR_SOCKET', 'ERR_TLS_CERT_ALTNAME_INVALID', 'private-token'])(
    'never immediately repeats a possible upload or leaks details on %s', async code => {
      const mock = vi.fn().mockRejectedValue(networkError(code));
      vi.stubGlobal('fetch', mock);
      await expect(send()).rejects.toThrow(code === 'private-token' ? 'NETWORK_ERROR' : code);
      expect(mock).toHaveBeenCalledOnce();
    });

  it('bounds unavailable connections and probes without credentials or body', async () => {
    const mock = vi.fn().mockRejectedValue(networkError('ETIMEDOUT', 'connect'));
    vi.stubGlobal('fetch', mock);
    expect(await probeTelegramTransport()).toBe('ETIMEDOUT/IPV4_ETIMEDOUT');
    expect(mock).toHaveBeenCalledTimes(2);
    for (const [url, opts] of mock.mock.calls) {
      expect(url).toBe('https://api.telegram.org/');
      expect(opts.method).toBe('HEAD');
      expect(opts.body).toBeUndefined();
      expect(opts.headers).toBeUndefined();
    }
  });

  it('persists an upstream wait longer than the normal hourly retry window', async () => {
    const now = Date.now();
    const mock = vi.fn().mockResolvedValue({ status: 429, json: async () => ({
      ok: false, description: 'private-token', parameters: { retry_after: 7500 },
    }) });
    vi.stubGlobal('fetch', mock);
    const err = await send().catch(error => error);
    expect(err.message).toBe('HTTP_429');
    expect(mock).toHaveBeenCalledOnce();
    const status = { completedAt: new Date(now).toISOString(), telegram: { status: 'failed', retryAt: err.retryAt } };
    const env = { TELEGRAM_BACKUP_TOKEN: 't', TELEGRAM_BACKUP_CHAT_ID: 'c' };
    expect(scheduledBackupReason(status, { now: now + 7200_000, env })).toBeNull();
    expect(scheduledBackupReason(status, { now: now + 7600_000, env })).toBe('telegram_slot_due');
  });
});
