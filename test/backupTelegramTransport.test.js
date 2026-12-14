import { createServer } from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetch as fallback } from 'undici';
import { probeTelegramTransport, telegramBackupRequest } from '../src/services/backupTelegramTransport.js';
import { scheduledBackupReason } from '../src/services/backupStartupPolicy.js';

vi.mock('undici', async importOriginal => ({ ...await importOriginal(), fetch: vi.fn() }));
beforeEach(() => {
  fallback.mockImplementation((...args) => fetch(...args));
});
afterEach(() => {
  fallback.mockReset();
  vi.unstubAllGlobals();
});
const send = () => telegramBackupRequest('private-token', 'sendDocument', {}, Buffer.from('encrypted'));
const networkError = (code, syscall) => Object.assign(new TypeError('fetch failed with private-token'), {
  cause: { code, syscall, message: 'private-token' },
});

describe('Telegram backup transport', () => {
  it('sends the complete body through the actual fallback client to an IPv4 loopback server', async () => {
    const { fetch: realFetch } = await vi.importActual('undici');
    let received = '';
    const server = createServer((req, res) => {
      req.on('data', chunk => { received += chunk; });
      req.on('end', () => res.end(JSON.stringify({ ok: true, result: { message_id: 99 } })));
    });
    await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
    try {
      vi.stubGlobal('fetch', vi.fn().mockRejectedValue(networkError('UND_ERR_CONNECT_TIMEOUT')));
      fallback.mockImplementationOnce((_url, options) =>
        realFetch(`http://127.0.0.1:${server.address().port}/`, options));
      await expect(send()).resolves.toMatchObject({ result: { message_id: 99 } });
      expect(received).toBe('encrypted');
      expect(fallback).toHaveBeenCalledOnce();
    } finally {
      server.close();
      server.closeAllConnections();
    }
  });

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

  it('retries a dual-stack aggregate only when every attempt failed during connect', async () => {
    const cause = { code: 'ETIMEDOUT', errors: [
      { code: 'ETIMEDOUT', syscall: 'connect' }, { code: 'ENETUNREACH', syscall: 'connect' },
    ] };
    const mock = vi.fn().mockRejectedValueOnce(new Error('fetch failed', { cause }))
      .mockResolvedValueOnce({ json: async () => ({ ok: true, result: { message_id: 33 } }) });
    vi.stubGlobal('fetch', mock);
    await expect(send()).resolves.toMatchObject({ result: { message_id: 33 } });
    expect(mock).toHaveBeenCalledTimes(2);
    cause.errors[1] = { code: 'ECONNRESET', syscall: 'read' };
    mock.mockRejectedValueOnce(new Error('fetch failed', { cause }));
    await expect(send()).rejects.toThrow('ETIMEDOUT');
    expect(mock).toHaveBeenCalledTimes(3);
  });

  it('allows an ambiguous timeout to be retried only on the credential-free probe', async () => {
    const mock = vi.fn().mockRejectedValue(networkError('ETIMEDOUT'));
    vi.stubGlobal('fetch', mock);
    expect(await probeTelegramTransport()).toBe('ETIMEDOUT/IPV4_ETIMEDOUT');
    expect(mock).toHaveBeenCalledTimes(2);
    await expect(send()).rejects.toThrow('ETIMEDOUT');
    expect(mock).toHaveBeenCalledTimes(3);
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

  it('uses a proven IPv4 route on the next upload and never blindly resends it', async () => {
    const mock = vi.fn().mockRejectedValue(networkError('ETIMEDOUT'));
    vi.stubGlobal('fetch', mock);
    fallback.mockResolvedValueOnce({ status: 302 }).mockRejectedValueOnce(networkError('ECONNRESET'));
    expect(await probeTelegramTransport()).toBe('HTTP_302');
    await expect(send()).rejects.toThrow('IPV4_ECONNRESET');
    expect(mock).toHaveBeenCalledOnce();
    expect(fallback).toHaveBeenCalledTimes(2);
    expect(fallback.mock.calls[1][1].method).toBe('POST');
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
