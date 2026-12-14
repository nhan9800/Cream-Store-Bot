import { afterEach, describe, expect, it, vi } from 'vitest';
import { STORE_SERVICE_FORUM as forum } from '../src/config/storeServiceForum202611.js';
import { autoUpdateDiscountBoard } from '../src/services/cardSwapService.js';

const rows = vi.hoisted(() => []);
vi.mock('../src/database/db.js', () => ({
  db: { prepare: () => ({ all: () => rows, get: () => ({ cardswap_partner_id: 'fixture' }) }) },
  nowIso: () => '2026-12-15',
}));
vi.mock('../src/services/roleService.js', () => ({ applyCustomerRoles: vi.fn() }));
vi.mock('../src/services/walletService.js', () => ({ addWalletBalance: vi.fn() }));
vi.mock('../src/services/automationLogService.js', () => ({ emitAutomationLog: vi.fn(), maskSerial: vi.fn() }));
vi.mock('../src/utils/crypto.js', () => ({ decrypt: vi.fn(), encrypt: vi.fn() }));
vi.mock('../src/utils/emojiHelper.js', () => ({ createEmojiResolver: () => Object.assign(() => '', { component: () => null }) }));

afterEach(() => {
  rows.length = 0;
  vi.unstubAllGlobals();
});

describe('scheduled card discount panel', () => {
  it.each(['archived', 'active', 'locked', 'wrong-author', 'wrong-parent', 'wrong-post', 'wrong-message', 'no-fees'])(
    'only edits the verified board and preserves other posts (%s)', async scenario => {
      const id = scenario === 'wrong-post' ? 'another' : forum.posts.cards;
      const message = {
        id: scenario === 'wrong-message' ? 'another' : forum.messageTargets['1530830079788060763'],
        author: { id: scenario === 'wrong-author' ? 'someone' : 'bot' }, edit: vi.fn(),
      };
      const post = {
        id, guildId: forum.guildId, parentId: scenario === 'wrong-parent' ? 'other' : forum.forumId,
        locked: scenario === 'locked', archived: scenario !== 'active', setArchived: vi.fn(),
        messages: { fetch: vi.fn().mockResolvedValue(message) }, send: vi.fn(),
      };
      rows.push({ guild_id: forum.guildId, discount_board_channel_id: id, discount_board_message_id: message.id });
      vi.stubGlobal('fetch', vi.fn(async () => ({
        ok: true, json: async () => scenario === 'no-fees' ? [] : [{ telco: 'VIETTEL', value: 50000, fees: 15 }],
      })));
      await autoUpdateDiscountBoard({ user: { id: 'bot' }, channels: { fetch: vi.fn().mockResolvedValue(post) } });
      expect(post.setArchived).toHaveBeenCalledTimes(Number(scenario === 'archived'));
      expect(message.edit).toHaveBeenCalledTimes(Number(['active', 'archived'].includes(scenario)));
      if (scenario === 'archived') {
        expect(post.setArchived).toHaveBeenCalledWith(false, expect.any(String));
        expect(post.setArchived.mock.invocationCallOrder[0]).toBeLessThan(message.edit.mock.invocationCallOrder[0]);
        expect(message.edit).toHaveBeenCalledWith(expect.objectContaining({ allowedMentions: { parse: [] } }));
      }
      expect(post.send).not.toHaveBeenCalled();
    });
});
