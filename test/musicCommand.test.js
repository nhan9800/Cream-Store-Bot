import { beforeEach, describe, expect, it, vi } from 'vitest';

const track = { title: 'Bản thu thử', artist: 'Nghệ sĩ', url: 'https://commons.example.invalid/a.ogg', durationSeconds: 60 };
vi.mock('../src/services/musicCommonsCatalog.js', () => ({ isMusicCommonsLink: () => false, resolveMusicCommons: vi.fn(), searchMusicCommons: vi.fn(async () => [track]) }));
vi.mock('../src/services/musicPlayerService.js', () => ({ buildMusicPanelPayload: () => ({ content: 'panel' }), buildMusicAddedMessage: () => 'Đã thêm Bản thu thử.',
  playMusicCommons: vi.fn(async () => ({ track })), playYoutube: vi.fn(), registerMusicPanelMessage: vi.fn() }));

import { execute } from '../src/commands/music.js';
import { playMusicCommons } from '../src/services/musicPlayerService.js';

describe('/music by name', () => {
  beforeEach(() => vi.clearAllMocks());

  it('still confirms the queued track when the public panel cannot be posted', async () => {
    const voice = { id: 'v1' }, member = { voice: { channel: voice } }, user = { id: '1' };
    const selection = { user, member, values: ['0'], update: vi.fn() };
    const interaction = { id: 'i1', guildId: 'g1', guild: { id: 'g1' }, channelId: 'c1', user, member,
      options: { getString: name => (name === 'ten' ? 'bản thu' : null) }, deferReply: vi.fn(),
      editReply: vi.fn(async () => ({ awaitMessageComponent: async () => selection })), followUp: vi.fn(async () => { throw new Error('Missing Access'); }) };
    await execute(interaction);
    expect(playMusicCommons).toHaveBeenCalledTimes(1);
    expect(interaction.editReply.mock.lastCall[0]).toMatchObject({ content: 'Đã thêm Bản thu thử.\nDùng `/music` để mở bảng điều khiển.', components: [], allowedMentions: { parse: [] } });
  });
});
