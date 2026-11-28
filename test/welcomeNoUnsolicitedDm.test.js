import { Collection, PermissionsBitField } from 'discord.js';
import { expect, it, vi } from 'vitest';
vi.mock('../src/services/inviteTrackerService.js', () => ({ handleMemberAdd: vi.fn() }));
vi.mock('../src/services/customerRoleSyncService.js', () => ({ queueCustomerRoleSync: vi.fn(), syncCustomerRolesNow: vi.fn() }));
vi.mock('../src/utils/emojiHelper.js', () => ({ createEmojiResolver: () => Object.assign(() => '', { component: () => null }) }));
import { execute } from '../src/events/guildMemberAdd.js';

it('welcomes a new member in one guild channel, with no advertising DM or chat cross-post', async () => {
  const welcome = { id: 'welcome', name: 'chào-mừng', type: 0, send: vi.fn() };
  const chat = { id: 'chat', name: 'thảo-luận', type: 0, send: vi.fn() };
  const guild = { id: '1282637033340403754', name: 'Cenar Store', memberCount: 200,
    channels: { cache: new Collection([[welcome.id, welcome], [chat.id, chat]]) },
    roles: { cache: new Collection() }, members: { me: { permissions: new PermissionsBitField(0n), roles: { highest: { position: 0 } } } } };
  const user = { id: '123456789012345678', username: 'fixture', createdTimestamp: Date.now() - 86400_000,
    bot: false, displayAvatarURL: () => 'https://cdn.discordapp.com/embed/avatars/0.png', send: vi.fn() };
  const member = { id: user.id, user, guild, roles: { cache: new Collection() } };
  await execute(member);
  expect(welcome.send).toHaveBeenCalledTimes(1);
  expect(welcome.send.mock.calls[0][0].allowedMentions).toEqual({ parse: [], users: [user.id] });
  expect(chat.send).not.toHaveBeenCalled();
  expect(user.send).not.toHaveBeenCalled();
});
