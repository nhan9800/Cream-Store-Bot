import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MessageFlags, PermissionFlagsBits, PermissionsBitField } from 'discord.js';

vi.mock('../src/services/customerService.js', () => ({
  syncCustomerStats: vi.fn(),
  getCustomerRecentOrders: vi.fn(),
}));
vi.mock('../src/services/loyaltyService.js', () => ({ getPoints: vi.fn() }));
vi.mock('../src/services/guildConfigService.js', () => ({ getGuildConfig: vi.fn() }));
vi.mock('../src/utils/embeds.js', () => ({
  buildCustomerProfileV2: vi.fn(() => ({ container: { type: 17 }, flags: MessageFlags.IsComponentsV2 })),
}));
import { execute } from '../src/commands/khachhang.js';
import { getCustomerRecentOrders, syncCustomerStats } from '../src/services/customerService.js';
import { getPoints } from '../src/services/loyaltyService.js';
import { getGuildConfig } from '../src/services/guildConfigService.js';

let i;
beforeEach(() => {
  vi.clearAllMocks();
  i = {
    createdTimestamp: Date.now(), guildId: 'store', user: { id: 'self' },
    member: { permissions: new PermissionsBitField(), roles: { cache: new Map() } },
    options: { getUser: vi.fn() },
    deferReply: vi.fn(async () => {}), editReply: vi.fn(async () => {}),
    reply: vi.fn(), followUp: vi.fn(),
  };
});
afterEach(() => {
  vi.restoreAllMocks();
  expect(i.reply).not.toHaveBeenCalled();
  expect(i.followUp).not.toHaveBeenCalled();
});

it('waits for a private acknowledgement before doing any customer work', async () => {
  let release;
  i.deferReply.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
  const pending = execute(i);
  expect(i.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
  for (const fn of [i.options.getUser, syncCustomerStats, getCustomerRecentOrders, getPoints, i.editReply]) {
    expect(fn).not.toHaveBeenCalled();
  }
  release();
  await pending;
  expect(syncCustomerStats).toHaveBeenCalledWith('store', 'self');
  expect(getCustomerRecentOrders).toHaveBeenCalledWith('store', 'self', 5);
  expect(getPoints).toHaveBeenCalledWith('store', 'self');
  expect(i.editReply).toHaveBeenCalledExactlyOnceWith({
    flags: MessageFlags.IsComponentsV2, components: [{ type: 17 }], allowedMentions: { parse: [] },
  });
});

it.each(['manager','support'])('allows the %s to look up the selected customer', async role => {
  i.options.getUser.mockReturnValue({ id: 'other' });
  if (role === 'manager') i.member.permissions.add(PermissionFlagsBits.ManageGuild);
  else {
    getGuildConfig.mockReturnValueOnce({ support_role_id: 'support' });
    i.member.roles.cache.set('support', {});
  }
  await execute(i);
  expect(getCustomerRecentOrders).toHaveBeenCalledWith('store', 'other', 5);
  expect(i.editReply).toHaveBeenCalledTimes(1);
});

it.each(['dm','other'])('rejects %s without loading customer data', async kind => {
  if (kind === 'dm') i.guildId = null;
  else i.options.getUser.mockReturnValue({ id: 'other' });
  await execute(i);
  for (const fn of [syncCustomerStats, getCustomerRecentOrders, getPoints]) expect(fn).not.toHaveBeenCalled();
  expect(i.editReply).toHaveBeenCalledWith({ content: expect.any(String) });
});

it('does not retry an expired callback or log the URL', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  i.deferReply.mockRejectedValueOnce({ code: 10062, url: 'private-token' });
  await execute(i);
  expect(i.deferReply).toHaveBeenCalledTimes(1);
  expect(syncCustomerStats).not.toHaveBeenCalled();
  expect(i.editReply).not.toHaveBeenCalled();
  expect(log).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ stage: 'defer', code: 10062 }));
  expect(JSON.stringify(log.mock.calls)).not.toContain('private-token');
});

it('closes the pending private response with a safe message on lookup failure', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  syncCustomerStats.mockImplementationOnce(() => { throw new Error('private-data'); });
  await execute(i);
  expect(i.editReply).toHaveBeenCalledExactlyOnceWith({
    content: expect.stringContaining('/khachhang'), allowedMentions: { parse: [] },
  });
  expect(JSON.stringify(i.editReply.mock.calls)).not.toContain('private-data');
});
