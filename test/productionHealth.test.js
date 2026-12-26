import { describe, expect, it, vi } from 'vitest';
import { createDiskMonitor } from '../src/services/hostingDiskMonitor.js';
import { checkProduction, coveredScheduleGap, endpoints, hasScheduleGap, monitorSample, probe } from '../scripts/check-production-health.mjs';
import { startPublicMonitor } from '../src/utils/publicMonitor.js';
import { startLauncherMonitor } from '../src/utils/launcherMonitor.js';
import { publicStoreHealth, storeHealth } from '../src/utils/storeHealth.js';
import { readProbeSummary } from '../src/services/operationsSnapshot.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const healthy = {
  ok: true, discordReady: true, hostingDisk: 'ok', uptime: 400,
  discordRateLimits: { status: 'MONITORING' },
  discordSafety: { complianceHold: true, directMessagesPaused: true, memberRecoveryPaused: true },
  supplierAutobuyOrders: { workerRunning: true, lastRunAt: new Date().toISOString() },
};

it('only downgrades delayed scheduling with continuous independent coverage and fresh successful probes', () => {
  const now = Date.now();
  const last = new Date(now - 3600000).toISOString();
  const sample = { coverageStart: now - 7200000, sampledAt: now - 180000, stale: false,
    results: Object.fromEntries(Object.keys(endpoints).map(k => [k, 'ok'])) };
  expect(coveredScheduleGap(last, sample, now)).toBe(true);
  for (const change of [{coverageStart:now-3500000},{stale:true},{sampledAt:now+1},
    {sampledAt:now-1800000},{results:{...sample.results,live:'failed'}},{results:{}}]) {
    expect(coveredScheduleGap(last, {...sample,...change}, now)).toBe(false);
  }
  expect(coveredScheduleGap('', sample, now)).toBe(false);
});

describe('VibeHost local monitor', () => {
  it('uses only internal ports, reports once per incident and returns to a 15 minute interval', async () => {
    vi.useFakeTimers();
    const log = vi.fn();
    let failing = true;
    const request = vi.fn(async url => {
      if (failing && url.includes(':5000/')) throw new Error('private');
      return Response.json({ ...healthy, supplierAutobuyOrders: { workerRunning: true, lastRunAt: new Date().toISOString() } });
    });
    const stop = startLauncherMonitor({ store1Port: 5000, store2Port: 8080 }, { request, log });
    try {
      await vi.advanceTimersByTimeAsync(120_000);
      expect(request.mock.calls.slice(0, 2).map(([url]) => url)).toEqual([
        'http://127.0.0.1:5000/api/health', 'http://127.0.0.1:8080/api/health',
      ]);
      expect(log).toHaveBeenCalledExactlyOnceWith('[LOCAL-HEALTH] store1=unreachable store2=ok');
      failing = false;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(log).toHaveBeenLastCalledWith('[LOCAL-HEALTH] store1=ok store2=ok');
      await vi.advanceTimersByTimeAsync(899_999);
      expect(request).toHaveBeenCalledTimes(6);
      await vi.advanceTimersByTimeAsync(1);
      expect(request).toHaveBeenCalledTimes(8);
      stop();
      await vi.advanceTimersByTimeAsync(900_000);
      expect(request).toHaveBeenCalledTimes(8);
    } finally { stop(); vi.useRealTimers(); }
  });
});

describe('hosting disk snapshot', () => {
  it.each([[79, 'ok'], [80, 'warning'], [90, 'critical'], [119, 'critical']])('buckets %i percent without triggering a scan on read', async (percent, expected) => {
    const measure = vi.fn(async () => percent * 1024);
    let time = 0;
    const monitor = createDiskMonitor({ quotaMiB: 100, measure, log: vi.fn(), now: () => time });
    expect(monitor.read()).toBe('pending');
    await Promise.all([monitor.sample(), monitor.sample()]);
    expect(monitor.read()).toBe(expected);
    time = 7_200_001;
    expect(monitor.read()).toBe('stale');
    expect(measure).toHaveBeenCalledTimes(1);
  });
  it('hides scan errors and retries on the next cycle', async () => {
    const log = vi.fn();
    const measure = vi.fn().mockRejectedValueOnce(new Error('private path')).mockResolvedValueOnce(500);
    const monitor = createDiskMonitor({ measure, log });
    await monitor.sample();
    expect(monitor.read()).toBe('unknown');
    expect(log.mock.calls.flat().join('')).not.toContain('private path');
    await monitor.sample();
    expect(monitor.read()).toBe('ok');
  });
});

describe('external probes', () => {
  const json = data => async () => Response.json({ ok: true, ...data });
  it('separates response timings and logs only numeric web uptime', async () => {
    const log = vi.fn();
    const clock = vi.fn().mockReturnValueOnce(100).mockReturnValueOnce(375).mockReturnValueOnce(625);
    expect(await probe('live', json({ revisionReady: true, uptime: 327.6, extra: 'private' }), log, clock)).toBe('ok');
    expect(log).toHaveBeenCalledWith('live web process uptime 327s.');
    expect(log).toHaveBeenCalledWith('live headers 275 ms, body 250 ms.');
    await probe('live', json({ revisionReady: true, uptime: 'private' }), log);
    expect(log.mock.calls.flat().join('')).not.toContain('private');
  });
  it('distinguishes waiting for headers from a stalled body without logging the payload', async () => {
    const log = vi.fn();
    const stall = async () => { throw new DOMException('private', 'TimeoutError'); };
    expect(await probe('live', stall, log)).toBe('timeout');
    expect(await probe('catalog', async () => ({ status: 200, text: stall }), log)).toBe('timeout');
    expect(log).toHaveBeenCalledWith('live timeout before headers.');
    expect(log).toHaveBeenCalledWith('catalog timeout reading body.');
    expect(log.mock.calls.flat().join('')).not.toContain('private');
  });
  it('warns for slow success and recovered failures without repeating healthy requests', async () => {
    let time = 0;
    let live = 0;
    const log = vi.fn();
    const check = vi.fn(name => {
      time += name === 'ready' ? 5000 : 4999;
      return name === 'live' && live++ === 0 ? 'timeout' : 'ok';
    });
    expect(await checkProduction({ check, now: () => time, wait: vi.fn(), log })).toEqual([]);
    expect(check.mock.calls.flat()).toEqual([...Object.keys(endpoints), 'live']);
    expect(log.mock.calls.filter(([line]) => line.startsWith('::warning::')).flat()).toEqual([
      '::warning::ready slow response (5000 ms).',
      '::warning::live recovered on retry. Check the earlier failure in this run.',
    ]);
  });
  it('checks the actual upstream, Discord, build, and disk signals', async () => {
    expect(await probe('live', json({ revisionReady: false }))).toBe('revision mismatch');
    expect(await probe('ready', json({ revisionReady: true, dependencies: { store1: true, store2: false } }))).toBe('upstream unavailable');
    expect(await probe('store2', json({ discordReady: false }))).toBe('Discord disconnected');
    expect(await probe('store2', json(healthy))).toBe('ok');
    expect(await probe('store2', json({ ...healthy, discordRateLimits: null }))).toBe('rate-limit monitor missing');
    expect(await probe('store1', json({ ...healthy, discordSafety: {} }))).toBe('Discord safeguard inactive');
    expect(await probe('store1', json({ ...healthy, supplierAutobuyOrders: { workerRunning: false } }))).toBe('AutoBuy stopped');
    expect(await probe('store1', json({ ...healthy, supplierAutobuyOrders: { workerRunning: true, lastRunAt: '2020-01-01' } }))).toBe('AutoBuy heartbeat stale');
    expect(await probe('store1', json({ ...healthy, uptime: 60, supplierAutobuyOrders: {} }))).toBe('ok');
    expect(await probe('store1', json({ ...healthy, discordRateLimits: { status: 'RATE_LIMIT_OBSERVED' } }))).toBe('ok');
    for (const [hostingDisk, result] of [['warning', 'disk >=80%'], ['critical', 'disk >=90%'], ['stale', 'disk sample unavailable'], ['ok', 'ok']]) {
      expect(await probe('store1', json({ ...healthy, hostingDisk }))).toBe(result);
    }
  });
  it('reaches the same verdict from the short public answer as from the full one', async () => {
    const old = { ...healthy, supplierAutobuyOrders: { workerRunning: true, lastRunAt: '2020-01-01' } };
    for (const [name, full] of [['store1', healthy], ['store1', { ...healthy, hostingDisk: 'critical' }], ['store1', old],
      ['store2', { ...healthy, discordSafety: { complianceHold: true } }], ['store2', { ...healthy, discordRateLimits: null }]]) {
      const short = publicStoreHealth(name, full);
      expect(short).not.toHaveProperty('discordSafety');
      expect(short).not.toHaveProperty('supplierAutobuyOrders');
      expect(await probe(name, json(short))).toBe(storeHealth(name, full));
    }
    expect(await probe('store1', json({ discordReady: true, check: 'private text' }))).toBe('unhealthy');
    expect(await probe('store1', json({ discordReady: false, check: 'ok' }))).toBe('Discord disconnected');
  });
  it('rejects outages, invalid pages and timeouts without revealing response data', async () => {
    expect(await probe('catalog', async () => new Response('private', { status: 503 }))).toBe('HTTP 503');
    expect(await probe('catalog', async () => new Response('error'))).toBe('catalog unavailable');
    expect(await probe('catalog', async () => new Response('Cenar /products/178'))).toBe('catalog unavailable');
    expect(await probe('catalog', async () => new Response('Cenar <a href="/products/178">Plan</a>'))).toBe('ok');
    expect(await probe('ready', async () => new Response('private'))).toBe('connection or format error');
    expect(await probe('ready', async () => { throw new DOMException('private', 'TimeoutError'); })).toBe('timeout');
  });
  it('requests an independent catalog signal only from readiness and keeps legacy replies explicit', async () => {
    const log = vi.fn();
    const health = { revisionReady: true, dependencies: { store1: true, store2: true } };
    const request = vi.fn(json({ ...health, catalogReady: true }));
    expect(await probe('ready', request, log)).toBe('ok');
    expect(request.mock.calls[0][1].headers['x-cenar-check']).toBe('catalog');
    expect(await probe('live', request, log)).toBe('ok');
    expect(request.mock.calls[1][1].headers['x-cenar-check']).toBeUndefined();
    expect(await probe('ready', json({ ...health, catalogReady: false }), log)).toBe('catalog unavailable');
    expect(await probe('ready', json(health), log)).toBe('ok');
    expect(log).toHaveBeenCalledWith(expect.stringContaining('not supported'));
  });
  it('prints only a validated Ray ID and challenge status and stops on a denied retry', async () => {
    const log = vi.fn();
    for (const ray of ['abcdef0123456789-SIN', 'private-secret']) {
      const denied = async () => new Response('private-body', { status: 403, headers: {
        'cf-ray': ray, 'cf-mitigated': 'challenge', 'set-cookie': 'private-cookie',
      } });
      expect(await probe('catalog', denied, log)).toBe('HTTP 403');
    }
    expect(log.mock.calls.flat().join(' ')).toContain('abcdef0123456789-SIN. Edge challenge.');
    expect(log.mock.calls.flat().join(' ')).not.toContain('private');
    let calls = 0;
    const check = name => name === 'ready' ? (calls++ ? 'HTTP 403' : 'HTTP 503') : 'ok';
    expect(await checkProduction({ check, wait: vi.fn(), log })).toEqual(['ready']);
    expect(calls).toBe(2);
  });
  it('retries only failed probes and reports persistent problems', async () => {
    const wait = vi.fn();
    let readyCount = 0;
    const check = vi.fn(async name => {
      if (name === 'ready' && readyCount++ === 0) return 'HTTP 503';
      return name === 'store2' ? 'Discord disconnected' : 'ok';
    });
    expect(await checkProduction({ check, wait, log: vi.fn() })).toEqual(['store2']);
    expect(check.mock.calls.flat()).toEqual([...Object.keys(endpoints), 'ready', 'store2', 'store2']);
    expect(wait.mock.calls.flat()).toEqual([20_000, 40_000]);
  });
  it('marks a partially blocked runner inconclusive unless corroborated for each path', async () => {
    const log = vi.fn();
    const check = vi.fn(async name => ['live', 'catalog'].includes(name) ? 'HTTP 403' : 'ok');
    expect(await checkProduction({ check, wait: vi.fn(), log })).toEqual(['live', 'catalog']);
    expect(check).toHaveBeenCalledTimes(5);
    expect(log.mock.calls.filter(([line]) => line.startsWith('::warning::'))).toHaveLength(2);
    const now = () => 3_000_000;
    const sample = { sampledAt: now() - 60_000, stale: false, results: { live: 'ok', catalog: 'denied' } };
    const run = () => checkProduction({ check, now, wait: vi.fn(), log, sample });
    expect(await run()).toEqual(['catalog']);
    sample.results.catalog = 'ok';
    expect(await run()).toEqual([]);
    sample.sampledAt = now() - 1_800_000;
    expect(await run()).toEqual(['live', 'catalog']);
    sample.sampledAt = now() + 1;
    expect(await run()).toEqual(['live', 'catalog']);
    expect(await monitorSample(async () => new Response('private', { status: 403 }))).toBeNull();
  });
  it('fails when all website evidence is denied or any actual outage remains', async () => {
    const run = check => checkProduction({ check, wait: vi.fn(), log: vi.fn() });
    expect(await run(name => name.startsWith('store') ? 'ok' : 'HTTP 403')).toEqual(['live', 'ready', 'catalog']);
    expect(await run(name => name === 'store2' ? 'HTTP 403' : 'ok')).toEqual(['store2']);
    let calls = 0;
    expect(await run(name => name === 'ready' ? (calls++ ? 'HTTP 403' : 'HTTP 503') : 'ok')).toEqual(['ready']);
    expect(await run(name => name === 'live' ? 'HTTP 403' : name === 'ready' ? 'HTTP 503' : 'ok')).toEqual(['ready', 'live']);
  });
});

describe('independent public observations', () => {
  it('recognizes missing GitHub intervals and rejects malformed or future evidence', () => {
    const end = Date.now();
    for (const age of [1_800_000, 3_600_000, -1]) {
      expect(hasScheduleGap(new Date(end - age).toISOString(), end)).toBe(true);
    }
    expect(hasScheduleGap('', end)).toBe(true);
    expect(hasScheduleGap(new Date(end - 900_000).toISOString(), end)).toBe(false);
  });
  it('samples independently for 24 simulated hours without repeating a blocked check', async () => {
    vi.useFakeTimers();
    const check = vi.fn(name => name === 'catalog' ? 'HTTP 403' : name === 'live' ? 'private' : 'ok');
    const log = vi.fn();
    const monitor = startPublicMonitor({ log, file: null, run: args => checkProduction({ ...args, check, wait: vi.fn() }) });
    try {
      expect(monitor.status().results).toBeNull();
      await vi.advanceTimersByTimeAsync(24 * 60 * 60_000);
      expect(monitor.status()).toMatchObject({ stale: false, samples24h: 96, gaps24h: 0,
        results: { live: 'failed', catalog: 'denied', ready: 'ok', store1: 'ok', store2: 'ok' } });
      expect(check.mock.calls.filter(([name]) => name === 'catalog')).toHaveLength(96);
      expect(JSON.stringify(log.mock.calls)).not.toContain('private');
    } finally { monitor.stop(); vi.useRealTimers(); }
  });
  it('covers delayed GitHub runs across consecutive probes and resets only on a real gap', async () => {
    vi.useFakeTimers();
    const start = Date.parse('2026-12-19T00:00:00Z');
    vi.setSystemTime(start);
    const period = 15 * 60_000;
    let skip = false;
    const monitor = startPublicMonitor({ file: null, log: vi.fn(), run: async ({ onResult }) => {
      if (!skip) for (const key of Object.keys(endpoints)) onResult(key, 'ok');
    } });
    try {
      await vi.advanceTimersByTimeAsync(75_000 + 24 * period);
      const last = new Date(start + period).toISOString();
      expect(monitor.status()).toMatchObject({ coverageStart: start + 75_000, samples24h: 25, gaps24h: 0 });
      expect(coveredScheduleGap(last, monitor.status())).toBe(true);
      skip = true;
      await vi.advanceTimersByTimeAsync(period);
      skip = false;
      await vi.advanceTimersByTimeAsync(period);
      const resumed = Date.now();
      await vi.advanceTimersByTimeAsync(2 * period);
      expect(monitor.status()).toMatchObject({ coverageStart: resumed, gaps24h: 1 });
      expect(coveredScheduleGap(last, monitor.status())).toBe(false);
      expect(coveredScheduleGap(new Date(resumed).toISOString(), monitor.status())).toBe(true);
    } finally { monitor.stop(); vi.useRealTimers(); }
  });
  it('counts faults that heal on the retry and slow answers, also across a release', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.parse('2026-12-26T00:00:00Z'));
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'cenar-probe-'));
    const file = path.join(folder, 'times.json');
    const period = 15 * 60_000;
    const log = vi.fn();
    let plan = {};
    const run = async ({ onResult }) => {
      for (const key of Object.keys(endpoints)) for (const [result, elapsed] of plan[key] ?? [['ok', 300]]) onResult(key, result, elapsed);
    };
    let monitor = startPublicMonitor({ file, log, run });
    try {
      await vi.advanceTimersByTimeAsync(75_000);
      expect(monitor.status().trouble24h).toEqual({ failed: 0, recovered: 0, slow: 0, lastAt: null });
      expect(fs.existsSync(path.join(folder, 'times-trouble.json'))).toBe(false);
      plan = { live: [['HTTP 522', 19600], ['ok', 200]], ready: [['ok', 6000]] };
      await vi.advanceTimersByTimeAsync(period);
      expect(monitor.status().results.live).toBe('ok');
      expect(log).toHaveBeenLastCalledWith('[PUBLIC-HEALTH] OK live=ok(retry) ready=ok(slow) catalog=ok store1=ok store2=ok');
      plan = { catalog: [['ok', 5000]] };
      await vi.advanceTimersByTimeAsync(period);
      plan = { store2: [['timeout', 12000], ['HTTP 403', 90]] };
      await vi.advanceTimersByTimeAsync(period);
      const lastAt = Date.now();
      expect(monitor.status().trouble24h).toEqual({ failed: 1, recovered: 1, slow: 1, lastAt });
      monitor.stop();
      plan = {};
      monitor = startPublicMonitor({ file, log, run });
      expect(monitor.status()).toMatchObject({ samples24h: 4, trouble24h: { failed: 1, recovered: 1, slow: 1, lastAt } });
      await vi.advanceTimersByTimeAsync(24 * 60 * 60_000);
      const status = monitor.status();
      expect(status.trouble24h).toEqual({ failed: 0, recovered: 0, slow: 0, lastAt: null });
      const summary = await readProbeSummary(async () => Response.json(status), {});
      expect(summary).toMatchObject({ failed: [], trouble: { failed: 0, recovered: 0, slow: 0, lastAt: null } });
    } finally { monitor.stop(); vi.useRealTimers(); fs.rmSync(folder, { recursive: true, force: true }); }
  });
  it('alerts once if two samples are missed, never overlaps, and stops on drain', async () => {
    vi.useFakeTimers();
    const log = vi.fn();
    const run = vi.fn(() => new Promise(() => {}));
    const monitor = startPublicMonitor({ log, file: null, run });
    try {
      await vi.advanceTimersByTimeAsync(31 * 60_000);
      expect(monitor.status().stale).toBe(true);
      expect(log).toHaveBeenCalledExactlyOnceWith('[PUBLIC-HEALTH] ALERT missing two consecutive samples');
      expect(run).toHaveBeenCalledOnce();
      monitor.stop();
      expect(vi.getTimerCount()).toBe(0);
    } finally { monitor.stop(); vi.useRealTimers(); }
  });
});
