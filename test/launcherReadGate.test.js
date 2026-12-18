import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startupReadGate } from '../src/utils/launcherResponse.js';

const products = '/api/bot/products';
const self = '/api/bot/auth/user/42';
const read = { method: 'GET', headers: { 'x-bot-api-key': 'fixture', 'x-user-id': '42' } };
function store() {
  const child = new EventEmitter();
  const gate = startupReadGate(child, key => key === 'fixture');
  return { child, ...gate };
}
describe('one-shot launcher startup read gate', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });
  it('forwards only to the selected store after its own signal', async () => {
    const one = store(), two = store();
    const done = vi.fn();
    const first = one.wait(read, new EventEmitter(), products + '?page=1').then(done);
    const second = two.wait(read, new EventEmitter(), self);
    two.child.emit('message', 'storefront-listening');
    one.child.emit('message', 'other');
    expect(await second).toBe(true);
    expect(done).not.toHaveBeenCalled();
    one.child.emit('message', 'storefront-listening');
    await first;
    expect(done).toHaveBeenCalledExactlyOnceWith(true);
    expect(one.wait(read, new EventEmitter(), self)).toBeUndefined();
    expect(one.child.listenerCount('message')).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('does not queue writes, health, callbacks, untrusted or cross-account reads', () => {
    const gate = store();
    for (const path of ['/api/health', '/api/bot/auth/user/99', '/webhooks/payos', '/api/bot/products/admin']) {
      expect(gate.wait(read, new EventEmitter(), path)).toBeUndefined();
    }
    for (const method of ['POST', 'PATCH', 'DELETE']) {
      expect(gate.wait({ ...read, method }, new EventEmitter(), products)).toBeUndefined();
    }
    for (const headers of [{}, { ...read.headers, 'content-length': '1' }, { ...read.headers, 'transfer-encoding': 'chunked' }]) {
      expect(gate.wait({ ...read, headers }, new EventEmitter(), products)).toBeUndefined();
    }
    gate.close();
    expect(vi.getTimerCount()).toBe(0);
  });
  it('bounds the wait, releases disconnected readers and cancels every pending read on drain', async () => {
    const gate = store();
    const timed = gate.wait(read, new EventEmitter(), products);
    vi.advanceTimersByTime(1250);
    expect(await timed).toBe(false);
    const res = new EventEmitter();
    const closed = gate.wait(read, res, self);
    res.emit('close');
    expect(await closed).toBe(false);
    const held = Array.from({ length: 32 }, () => gate.wait(read, new EventEmitter(), self));
    expect(await gate.wait(read, new EventEmitter(), products)).toBe(false);
    gate.close();
    gate.child.emit('message', 'storefront-listening');
    expect(await Promise.all(held)).toEqual(Array(32).fill(false));
    expect(vi.getTimerCount()).toBe(0);
  });
  it('resumes normal routing if the ready signal was lost', () => {
    const gate = store();
    vi.advanceTimersByTime(20_000);
    expect(gate.wait(read, new EventEmitter(), products)).toBeUndefined();
    expect(gate.child.listenerCount('message')).toBe(0);
  });
});
