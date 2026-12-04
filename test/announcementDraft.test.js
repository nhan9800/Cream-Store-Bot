import fs from 'node:fs';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PermissionFlagsBits } from 'discord.js';

const publish = vi.hoisted(() => vi.fn());
vi.hoisted(() => Object.assign(process.env, { ENV_FILE: '.env.announcement-test-not-present',
  DATABASE_PATH: `./data/test-announcement-draft-${process.pid}.sqlite`, ENCRYPTION_KEY: 'announcement-test-only' }));
vi.mock('../src/services/announcementService.js', async original => ({
  ...await original(), publishAnnouncement: publish,
}));
import { buildAnnouncementModal, createAnnouncementDraft, handleAnnouncementDraftInteraction } from '../src/services/announcementDraftService.js';
import { registerInteractionHandler } from '../src/events/interactionCreate.js';
import { db, initDatabase } from '../src/database/db.js';

let sequence = 100;
const guildId = '1282637033340403754';
const roleId = '1282638730812854345';
const image = { id: '123456789012345680', name: 'sale.png', contentType: 'image/png',
  url: 'https://cdn.discordapp.com/attachments/1/2/sale.png' };
function interaction(customId, overrides = {}) {
  const value = {
    id: String(123456789012345000n + BigInt(sequence++)), guildId,
    channelId: '1514598369597587546', guild: { id: guildId, roles: { cache: new Map([[roleId, { mentionable: true }]]) } },
    user: { id: 'owner', tag: 'owner' }, memberPermissions: { has: () => true }, customId,
    values: [], message: { id: 'preview', components: [] },
    isButton: () => true, isModalSubmit: () => false, isRoleSelectMenu: () => false,
    isFromMessage: () => true,
    fields: { getTextInputValue: () => 'Lịch hỗ trợ cuối tuần' },
    reply: vi.fn(async () => {}), followUp: vi.fn(async () => {}),
    editReply: vi.fn(async () => {}), update: vi.fn(async () => {}), showModal: vi.fn(async () => {}),
    deferUpdate: vi.fn(async () => { value.deferred = true; }),
    deferReply: vi.fn(async () => { value.deferred = true; }),
    ...overrides,
  };
  return value;
}
async function draftWithContent(attachment = null) {
  const draft = createAnnouncementDraft(interaction(), attachment);
  await handleAnnouncementDraftInteraction(interaction(buildAnnouncementModal(draft).data.custom_id,
    { isButton: () => false, isModalSubmit: () => true, isFromMessage: () => false }));
  return draft;
}
function control(draft, action, overrides) {
  return interaction(`announcement:${action}:${draft.id}:${draft.revision}`, overrides);
}
function confirm(draft, overrides) { return control(draft, 'confirm', overrides); }
function chooseRole(draft, values = [roleId]) {
  return handleAnnouncementDraftInteraction(control(draft, 'roleselect', {
    isRoleSelectMenu: () => true, isButton: () => false, values,
  }));
}
const published = () => ({ channel: { id: '1514598369597587546' }, message: { id: '123456789012345681' } });
beforeAll(() => initDatabase());
beforeEach(() => db.exec('DELETE FROM announcement_role_cooldowns'));
afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); publish.mockReset(); });
afterAll(() => {
  db.close();
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(process.env.DATABASE_PATH + suffix, { force: true });
});

describe('/thongbao interaction lifecycle', () => {
  it('routes confirm before the general button cooldown and acknowledges before publication', async () => {
    const draft = await draftWithContent();
    const press = confirm(draft);
    publish.mockImplementation(async () => { expect(press.deferred).toBe(true); return published(); });
    const listeners = new Map();
    registerInteractionHandler({ on: (name, fn) => listeners.set(name, fn) }, new Map());
    await listeners.get('interactionCreate')(press);
    expect(publish).toHaveBeenCalledTimes(1);
    expect(publish.mock.calls[0][0].nonce).toBe(draft.id);
  });

  it('does not send if acknowledgment fails and releases the lock for the next click', async () => {
    const draft = await draftWithContent();
    publish.mockResolvedValue(published());
    const press = confirm(draft, { deferUpdate: vi.fn(async () => { throw Object.assign(new Error('expired'), { code: 10062 }); }) });
    await handleAnnouncementDraftInteraction(press);
    expect(publish).not.toHaveBeenCalled();
    expect(draft.publishing).toBe(false);
    await handleAnnouncementDraftInteraction(confirm(draft));
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it('keeps one send while double clicking and after a failed success receipt', async () => {
    const draft = await draftWithContent();
    let complete;
    publish.mockImplementation(() => new Promise(resolve => { complete = resolve; }));
    const first = confirm(draft, { editReply: vi.fn(async () => { throw new Error('webhook timeout'); }) });
    const running = handleAnnouncementDraftInteraction(first);
    await vi.waitFor(() => expect(complete).toBeTypeOf('function'));
    const second = confirm(draft);
    await handleAnnouncementDraftInteraction(second);
    expect(second.reply).toHaveBeenCalled();
    complete(published());
    await running;
    await handleAnnouncementDraftInteraction(confirm(draft));
    expect(publish).toHaveBeenCalledTimes(1);
    expect(draft.result.message.id).toBe('123456789012345681');
  });

  it('publishes immediately after acknowledgment even when the preview webhook is stalled', async () => {
    const draft = await draftWithContent();
    let finishReceipt;
    const receipt = new Promise(resolve => { finishReceipt = resolve; });
    const press = confirm(draft, { editReply: vi.fn(() => receipt) });
    publish.mockResolvedValue(published());
    const running = handleAnnouncementDraftInteraction(press);
    try {
      await vi.waitFor(() => expect(press.editReply).toHaveBeenCalledOnce());
      expect(publish).toHaveBeenCalledOnce();
      expect(press.editReply.mock.calls[0][0].content).toContain('Đã đăng thông báo');
    } finally {
      finishReceipt();
      await running;
    }
  });

  it('preserves image and role choices through edits, using the same preview and draft', async () => {
    const draft = await draftWithContent(image);
    const role = '1282638730812854345';
    await handleAnnouncementDraftInteraction(control(draft, 'roleselect', {
      isRoleSelectMenu: () => true, isButton: () => false, values: [role],
    }));
    const edit = control(draft, 'edit');
    await handleAnnouncementDraftInteraction(edit);
    const modalId = edit.showModal.mock.calls[0][0].data.custom_id;
    const submit = interaction(modalId, { isModalSubmit: () => true, isButton: () => false,
      fields: { getTextInputValue: () => 'Nội dung đã sửa' } });
    await handleAnnouncementDraftInteraction(submit);
    expect(submit.update).toHaveBeenCalled();
    expect(submit.deferReply).not.toHaveBeenCalled();
    expect(draft.roles).toEqual([role]);
    expect(draft.image.url).toBe(image.url);
    expect(draft.content).toBe('Nội dung đã sửa');
    const stale = interaction(modalId, { isModalSubmit: () => true, isButton: () => false });
    await handleAnnouncementDraftInteraction(stale);
    expect(stale.reply.mock.calls[0][0].content).toContain('cửa sổ khác');
  });

  it('rebuilds a usable preview after a known rejection; selection no longer needs old embeds', async () => {
    const draft = await draftWithContent(image);
    publish.mockRejectedValueOnce(Object.assign(new Error('forbidden'), { status: 403, code: 50013 }));
    const failed = confirm(draft);
    await handleAnnouncementDraftInteraction(failed);
    expect(failed.editReply.mock.calls.at(-1)[0].embeds).toHaveLength(1);
    const select = control(draft, 'roleselect', {
      message: { embeds: [], components: [] }, isRoleSelectMenu: () => true,
      values: ['1282638730812854345'],
    });
    await handleAnnouncementDraftInteraction(select);
    expect(select.update.mock.calls[0][0].embeds[0].data.image.url).toBe(image.url);
    publish.mockResolvedValueOnce(published());
    await handleAnnouncementDraftInteraction(confirm(draft));
    expect(publish).toHaveBeenCalledTimes(2);
  });

  it('keeps a draft editable and retryable after the local marketing guard rejects before dispatch', async () => {
    vi.useFakeTimers();
    const draft = await draftWithContent(image);
    publish.mockImplementationOnce(async options => {
      options.onSend();
      throw Object.assign(new Error('Automatic marketing is paused by the owner.'), { code: 'MARKETING_PAUSED' });
    });
    const failed = confirm(draft);
    await handleAnnouncementDraftInteraction(failed);
    expect(draft.uncertainAt).toBeUndefined();
    expect(draft.publishing).toBe(false);
    expect(failed.editReply.mock.calls.at(-1)[0].content).not.toContain('chưa xác nhận');

    const edit = control(draft, 'edit');
    await handleAnnouncementDraftInteraction(edit);
    expect(edit.showModal).toHaveBeenCalledTimes(1);

    const role = '1282638730812854345';
    await handleAnnouncementDraftInteraction(control(draft, 'roleselect', {
      isRoleSelectMenu: () => true, isButton: () => false, values: [role],
    }));
    expect(draft.roles).toEqual([role]);

    vi.advanceTimersByTime(91_000);
    publish.mockResolvedValueOnce(published());
    await handleAnnouncementDraftInteraction(confirm(draft));
    expect(publish).toHaveBeenCalledTimes(2);
    expect(draft.result.message.id).toBe('123456789012345681');
  });

  it('reuses the nonce for immediate uncertain retries and refuses a late blind resend', async () => {
    vi.useFakeTimers();
    const draft = await draftWithContent();
    publish.mockImplementation(async options => { options.onSend(); throw new Error('socket closed'); });
    await handleAnnouncementDraftInteraction(confirm(draft));
    const edit = control(draft, 'edit');
    await handleAnnouncementDraftInteraction(edit);
    expect(edit.showModal).not.toHaveBeenCalled();
    await handleAnnouncementDraftInteraction(confirm(draft));
    expect(publish.mock.calls.map(([options]) => options.nonce)).toEqual([draft.id, draft.id]);
    vi.advanceTimersByTime(91_000);
    await handleAnnouncementDraftInteraction(confirm(draft));
    expect(publish).toHaveBeenCalledTimes(2);
  });

  it('isolates simultaneous drafts and rejects wrong users, lost permissions and expired controls', async () => {
    const first = await draftWithContent(image);
    const second = await draftWithContent();
    expect(second.image).toBeNull();
    const foreign = confirm(first, { user: { id: 'other' } });
    await handleAnnouncementDraftInteraction(foreign);
    const unprivileged = confirm(first, { memberPermissions: { has: () => false } });
    await handleAnnouncementDraftInteraction(unprivileged);
    expect(publish).not.toHaveBeenCalled();
    vi.useFakeTimers();
    vi.advanceTimersByTime(16 * 60_000);
    const expired = confirm(first);
    await handleAnnouncementDraftInteraction(expired);
    expect(expired.reply.mock.calls[0][0].content).toContain('hết hạn');
    expect(() => createAnnouncementDraft(interaction(undefined, { memberPermissions: { has: () => false } })))
      .toThrow('Quản Lý Tin Nhắn');
  });

  it('blocks stale everyone/here controls and rejects guild-wide or multiple role IDs', async () => {
    const draft = await draftWithContent();
    for (const action of ['toggle_everyone', 'toggle_here']) {
      const press = control(draft, action);
      await handleAnnouncementDraftInteraction(press);
      expect(press.reply.mock.calls[0][0]).toMatchObject({ content: expect.stringContaining('đã tắt'), allowedMentions: { parse: [] } });
    }
    await chooseRole(draft, [guildId]);
    await chooseRole(draft, [roleId, '1282637103045279820']);
    expect(draft.roles).toEqual([]);
  });

  it('keeps old recipients after a confirmed rejected Discord update and refreshes ambiguous controls', async () => {
    const draft = await draftWithContent();
    const press = control(draft, 'roleselect', {
      isRoleSelectMenu: () => true, isButton: () => false, values: [roleId],
      update: vi.fn(async () => { throw new Error('preview response lost'); }),
    });
    await handleAnnouncementDraftInteraction(press);
    expect(draft.roles).toEqual([]);
    expect(draft.updating).toBe(false);
    const uncommitted = press.update.mock.calls[0][0].components.flatMap(row => row.toJSON().components)
      .find(component => component.custom_id.includes(':confirm:'));
    const stale = interaction(uncommitted.custom_id);
    await handleAnnouncementDraftInteraction(stale);
    expect(stale.update.mock.calls[0][0].content).toContain('Đã làm mới');
    expect(publish).not.toHaveBeenCalled();
  });

  it('blocks confirm while a selection is pending, then requires the preview with the committed recipients', async () => {
    const draft = await draftWithContent();
    const role = '1282638730812854345';
    let acceptUpdate;
    const updateResponse = new Promise(resolve => { acceptUpdate = resolve; });
    const select = control(draft, 'roleselect', {
      isRoleSelectMenu: () => true, isButton: () => false, values: [role],
      update: vi.fn(() => updateResponse),
    });
    const stale = confirm(draft);
    const busy = confirm(draft);
    const running = handleAnnouncementDraftInteraction(select);
    try {
      await handleAnnouncementDraftInteraction(busy);
      expect(busy.reply.mock.calls[0][0].content).toContain('đang cập nhật');
      expect(publish).not.toHaveBeenCalled();
    } finally {
      acceptUpdate();
      await running;
    }
    await handleAnnouncementDraftInteraction(stale);
    expect(stale.update).toHaveBeenCalledOnce();
    expect(publish).not.toHaveBeenCalled();
    publish.mockResolvedValue(published());
    await handleAnnouncementDraftInteraction(confirm(draft));
    expect(publish).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ roleIds: [role] }));
  });

  it('shares one role ping per guild across parallel drafts and permits silent posts during the cooldown', async () => {
    vi.useFakeTimers();
    const first = await draftWithContent();
    const second = await draftWithContent();
    await chooseRole(first);
    await chooseRole(second);
    publish.mockResolvedValue(published());
    const presses = [confirm(first), confirm(second)];
    await Promise.all(presses.map(handleAnnouncementDraftInteraction));
    expect(publish).toHaveBeenCalledTimes(1);
    const blocked = presses.find(press => press.editReply.mock.calls[0][0].content.includes('có thể tag lại'));
    expect(blocked).toBeDefined();
    const retry = first.result ? second : first;
    await chooseRole(retry, []);
    await handleAnnouncementDraftInteraction(confirm(retry));
    expect(publish).toHaveBeenLastCalledWith(expect.objectContaining({ roleIds: [] }));
    vi.advanceTimersByTime(86_400_000);
    const later = await draftWithContent();
    await chooseRole(later);
    await handleAnnouncementDraftInteraction(confirm(later));
    expect(publish).toHaveBeenCalledTimes(3);
  });

  it('shares the quota on uncertain sends, retries only the same nonce and releases a definitive failure', async () => {
    const first = await draftWithContent();
    const second = await draftWithContent();
    await chooseRole(first);
    await chooseRole(second);
    publish.mockRejectedValueOnce(Object.assign(new Error('not sent'), { requestNotSent: true }));
    await handleAnnouncementDraftInteraction(confirm(first));
    publish.mockImplementationOnce(async options => { options.onSend(); throw new Error('connection lost'); });
    await handleAnnouncementDraftInteraction(confirm(second));
    await handleAnnouncementDraftInteraction(confirm(first));
    expect(publish).toHaveBeenCalledTimes(2);
    publish.mockResolvedValueOnce(published());
    await handleAnnouncementDraftInteraction(confirm(second));
    expect(publish.mock.calls.map(([options]) => options.nonce)).toEqual([first.id, second.id, second.id]);
  });

  it('rechecks permissions before sending a non-mentionable role', async () => {
    const draft = await draftWithContent();
    await chooseRole(draft);
    const guild = { id: guildId, roles: { cache: new Map([[roleId, { mentionable: false }]]) } };
    const press = confirm(draft, { guild, appPermissions: { has: () => false } });
    await handleAnnouncementDraftInteraction(press);
    expect(press.reply.mock.calls[0][0].content).toContain('Không thể tag');
    expect(publish).not.toHaveBeenCalled();
    publish.mockResolvedValueOnce(published());
    await handleAnnouncementDraftInteraction(confirm(draft, { guild,
      appPermissions: { has: permission => permission === PermissionFlagsBits.MentionEveryone } }));
    expect(publish).toHaveBeenCalledOnce();
  });
});
