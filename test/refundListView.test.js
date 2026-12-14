import { describe, expect, it, vi } from 'vitest';
import { refundPages, showRefundList } from '../src/services/refundListView.js';

describe('private refund list', () => {
  it('keeps every row when 25 or more cases exceed one Discord message', () => {
    const lines = Array.from({ length: 55 }, (_, i) => 'CN_' + i + ' · ' + 'X'.repeat(100));
    const pages = refundPages(lines);
    expect(pages.length).toBeGreaterThan(2);
    expect(pages.every(page => page.length <= 1800)).toBe(true);
    expect(pages.join('\n')).toBe(lines.join('\n'));
    expect(refundPages(['x'.repeat(4100)]).join('')).toHaveLength(4100);
  });

  it('checks operator identity and current permissions on navigation', async () => {
    const hooks = {};
    const collector = { on: (event, handler) => { hooks[event] = handler; }, stop: vi.fn() };
    const interaction = { id: 'test', user: { id: 'manager' }, editReply: vi.fn(async () => ({
      createMessageComponentCollector: ({ filter }) => { hooks.filter = filter; return collector; },
    })) };
    const authorized = vi.fn().mockResolvedValueOnce(true).mockResolvedValue(false);
    await showRefundList(interaction, ['a'.repeat(1700), 'b'.repeat(120)], '', authorized);
    const click = { user: interaction.user, customId: 'refund-page-test-next', deferUpdate: vi.fn(async () => {}) };
    expect(hooks.filter(click)).toBe(true);
    expect(hooks.filter({ ...click, user: { id: 'other' } })).toBe(false);
    await hooks.collect(click);
    expect(interaction.editReply.mock.lastCall[0].content).toContain('Trang 2/2');
    await hooks.collect(click);
    expect(collector.stop).toHaveBeenCalledOnce();
  });
});
