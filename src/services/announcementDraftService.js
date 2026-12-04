import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, MessageFlags,
  ModalBuilder, PermissionFlagsBits, RoleSelectMenuBuilder, TextInputBuilder, TextInputStyle,
} from 'discord.js';
import { db } from '../database/db.js';
import { normalizeAnnouncementImage, publishAnnouncement } from './announcementService.js';
import { withManualAnnouncementWrite } from '../utils/manualAnnouncementWrite.js';
import { createEmojiResolver, withButtonEmoji } from '../utils/emojiHelper.js';

const drafts = new Map();
const TTL = 15 * 60_000;
const ROLE_PING_COOLDOWN = 24 * 60 * 60_000;
const NO_MENTIONS = { parse: [], users: [], roles: [], repliedUser: false };

function pruneDrafts() {
  for (const [id, draft] of drafts) {
    if (!draft.publishing && !draft.updating && draft.expiresAt <= Date.now()) drafts.delete(id);
  }
}

function permitted(interaction) {
  return Boolean(interaction.guildId && interaction.memberPermissions?.has(PermissionFlagsBits.ManageMessages));
}

function claimRolePing(draft, now) {
  if (draft.uncertainAt) return; // Only the existing short same-nonce retry reaches here.
  const claim = db.prepare(`INSERT INTO announcement_role_cooldowns (guild_id, draft_id, attempted_at)
    VALUES (?, ?, ?) ON CONFLICT(guild_id) DO UPDATE SET draft_id=excluded.draft_id, attempted_at=excluded.attempted_at
    WHERE announcement_role_cooldowns.attempted_at <= ?`)
    .run(draft.guildId, draft.id, now, now - ROLE_PING_COOLDOWN);
  if (claim.changes === 1) return;
  const row = db.prepare('SELECT attempted_at FROM announcement_role_cooldowns WHERE guild_id=?').get(draft.guildId);
  throw Object.assign(new Error('Role ping cooldown'), {
    code: 'ANNOUNCEMENT_ROLE_COOLDOWN', retryAt: (row?.attempted_at ?? now) + ROLE_PING_COOLDOWN,
  });
}

export function createAnnouncementDraft(interaction, image = null) {
  if (!permitted(interaction)) throw new Error('Bạn cần quyền Quản Lý Tin Nhắn để dùng /thongbao trong máy chủ.');
  pruneDrafts();
  if (drafts.size >= 200) throw new Error('Đang có nhiều bản nháp. Vui lòng thử lại sau.');
  const draft = {
    id: interaction.id, guildId: interaction.guildId, channelId: interaction.channelId,
    ownerId: interaction.user.id, image: normalizeAnnouncementImage(image),
    content: '', roles: [], revision: 0,
    expiresAt: Date.now() + TTL, publishing: false, updating: false, result: null, cancelled: false,
  };
  drafts.set(draft.id, draft);
  return draft;
}

export function buildAnnouncementModal(draft) {
  const input = new TextInputBuilder().setCustomId('announcement_content')
    .setLabel('Nội dung bạn muốn thông báo').setStyle(TextInputStyle.Paragraph)
    .setRequired(true).setMaxLength(3000);
  if (draft.content) input.setValue(draft.content);
  return new ModalBuilder().setCustomId(`announcement:modal:${draft.id}:${draft.revision}`)
    .setTitle(draft.content ? 'Sửa nội dung thông báo' : 'Nội dung thông báo')
    .addComponents(new ActionRowBuilder().addComponents(input));
}

export function buildAnnouncementPreview(draft, notice = '') {
  const E = createEmojiResolver(draft.guildId);
  const disabled = draft.publishing || draft.cancelled || Boolean(draft.result);
  const tags = draft.roles.map(id => `<@&${id}>`);
  const embed = new EmbedBuilder().setTitle('Xác nhận thông báo').setColor(0x3498db)
    .setDescription(draft.content || 'Chưa có nội dung. Bấm Sửa nội dung trước khi đăng.')
    .addFields({ name: 'Các role sẽ tag', value: tags.join(', ') || 'Không có' })
    .setFooter({ text: 'Tối đa 1 role mỗi bài và 1 lượt tag mỗi máy chủ trong 24 giờ. Bản nháp hết hạn sau 15 phút.' });
  if (draft.image) embed.setImage(draft.image.url).addFields({ name: 'Ảnh đính kèm', value: draft.image.name });
  const select = new RoleSelectMenuBuilder().setCustomId(`announcement:roleselect:${draft.id}:${draft.revision}`)
    .setPlaceholder('Chọn 1 role hoặc để trống').setMinValues(0).setMaxValues(1).setDisabled(disabled);
  if (draft.roles.length) select.setDefaultRoles(...draft.roles);
  const buttonSlots = { confirm: 'icon_announce', edit: 'icon_edit', cancel: 'status_cross' };
  const button = (action, label, style) => withButtonEmoji(
    new ButtonBuilder().setCustomId(`announcement:${action}:${draft.id}:${draft.revision}`)
      .setLabel(label).setStyle(style).setDisabled(disabled), E.component(buttonSlots[action]));
  return {
    content: notice, embeds: [embed], allowedMentions: NO_MENTIONS,
    components: [
      new ActionRowBuilder().addComponents(select),
      new ActionRowBuilder().addComponents(
        button('confirm', draft.publishing ? 'Đang đăng…' : 'Đăng thông báo', ButtonStyle.Success),
        button('edit', 'Sửa nội dung', ButtonStyle.Primary), button('cancel', 'Hủy', ButtonStyle.Danger)),
    ],
  };
}

async function privateNotice(interaction, content) {
  const payload = { content, flags: MessageFlags.Ephemeral, allowedMentions: NO_MENTIONS };
  return interaction.deferred || interaction.replied ? interaction.followUp(payload) : interaction.reply(payload);
}

async function updateDraftPreview(interaction, draft, changes = null, notice = '') {
  // Commit the wording and mentions only once Discord accepts the preview.
  // Revisioned controls also prevent an ambiguous response from publishing a
  // different version than the one shown in the client.
  const next = changes ? { ...draft, ...changes, revision: draft.revision + 1 } : draft;
  draft.updating = true;
  try {
    const preview = next.cancelled
      ? { content: 'Đã hủy đăng thông báo.', embeds: [], components: [], allowedMentions: NO_MENTIONS }
      : buildAnnouncementPreview(next, notice);
    if (interaction.isModalSubmit() && !interaction.isFromMessage()) {
      await interaction.reply({ ...preview, flags: MessageFlags.Ephemeral });
    } else {
      await interaction.update(preview);
    }
    if (changes) Object.assign(draft, changes, { revision: next.revision });
  } catch (error) {
    console.error('[ANNOUNCEMENT_DRAFT]', { phase: 'preview', code: error?.code || error?.status || 'REQUEST_FAILED' });
    await privateNotice(interaction, 'Chưa cập nhật được bản xem trước. Vui lòng thử lại.').catch(() => null);
  } finally {
    draft.updating = false;
  }
}

function successPayload(draft) {
  return { content: `Đã đăng thông báo: ${draft.result.message.url || `https://discord.com/channels/${draft.guildId}/${draft.channelId}/${draft.result.message.id}`}`,
    embeds: [], components: [], allowedMentions: NO_MENTIONS };
}

function publicationError(error) {
  if (error?.code === 'ANNOUNCEMENT_ROLE_COOLDOWN') {
    return `Máy chủ có thể tag lại <t:${Math.ceil(error.retryAt / 1000)}:R>. Bỏ role khỏi bản nháp để đăng ngay.`;
  }
  if (error?.code === 'ANNOUNCEMENT_EMOJI_NOT_READY') return 'Bộ emoji thông báo đang đồng bộ. Thông báo chưa được gửi; vui lòng thử lại sau ít phút.';
  if (error?.code === 'MARKETING_PAUSED') return 'Kênh đang tạm dừng marketing tự động. Thông báo chưa được gửi; bạn có thể sửa bản nháp hoặc thử đăng lại.';
  if (error?.code === 50013 || error?.code === 50001) return 'Bot thiếu quyền truy cập hoặc gửi tin nhắn tại kênh này.';
  if (error?.code === 10003) return 'Kênh đăng thông báo không còn tồn tại.';
  return 'Không thể gửi thông báo. Kiểm tra quyền của bot, ảnh đính kèm và kết nối Discord rồi thử lại.';
}

/** Routed before shared button cooldown. Each draft owns its publication lock. */
export async function handleAnnouncementDraftInteraction(interaction) {
  if (!interaction.customId?.startsWith('announcement:')) return false;
  const [, action, id, revision] = interaction.customId.split(':');
  pruneDrafts();
  const draft = drafts.get(id);
  if (!permitted(interaction)) {
    await privateNotice(interaction, 'Bạn cần quyền Quản Lý Tin Nhắn để thao tác thông báo.');
    return true;
  }
  if (!draft || draft.guildId !== interaction.guildId || draft.channelId !== interaction.channelId
    || draft.ownerId !== interaction.user.id) {
    await privateNotice(interaction, 'Bản nháp đã hết hạn hoặc không thuộc bạn. Vui lòng mở lại /thongbao.');
    return true;
  }
  if (draft.cancelled) { await privateNotice(interaction, 'Bản nháp này đã hủy.'); return true; }
  if (draft.result) {
    await interaction.deferUpdate();
    await interaction.editReply(successPayload(draft));
    return true;
  }
  if (draft.publishing) {
    await privateNotice(interaction, 'Thông báo đang được đăng. Vui lòng chờ kết quả tại bản nháp.');
    return true;
  }
  if (draft.updating) {
    await privateNotice(interaction, 'Bản xem trước đang cập nhật. Vui lòng thử lại sau giây lát.');
    return true;
  }
  if (draft.uncertainAt && action !== 'confirm') {
    await privateNotice(interaction, 'Kết quả gửi đang chờ xác minh. Kiểm tra kênh trước khi sửa hoặc tạo thông báo khác.');
    return true;
  }
  if (String(draft.revision) !== revision) {
    if (interaction.isModalSubmit()) {
      await privateNotice(interaction, 'Nội dung đã được sửa ở cửa sổ khác. Hãy mở Sửa nội dung từ bản nháp mới nhất.');
    } else {
      await updateDraftPreview(interaction, draft, null,
        'Đã làm mới bản xem trước. Vui lòng kiểm tra nội dung và các role trước khi thao tác lại.');
    }
    return true;
  }
  if (action === 'edit' && interaction.isButton()) {
    await interaction.showModal(buildAnnouncementModal(draft));
    return true;
  }
  if (action === 'modal' && interaction.isModalSubmit()) {
    const content = interaction.fields.getTextInputValue('announcement_content').trim();
    if (!content || content.length > 3000) {
      await privateNotice(interaction, 'Nội dung cần có từ 1 đến 3.000 ký tự.');
      return true;
    }
    await updateDraftPreview(interaction, draft, { content });
    return true;
  }
  if (action === 'confirm' && interaction.isButton()) {
    const [roleId] = draft.roles;
    if (roleId) {
      const role = interaction.guild?.roles?.cache?.get(roleId);
      const canMention = role?.mentionable || (interaction.memberPermissions.has(PermissionFlagsBits.MentionEveryone)
        && interaction.appPermissions?.has(PermissionFlagsBits.MentionEveryone));
      if (!role || roleId === draft.guildId || draft.roles.length !== 1 || !canMention) {
        await privateNotice(interaction, 'Không thể tag vai trò này trong kênh hiện tại. Hãy chọn vai trò khác hoặc bỏ tag.');
        return true;
      }
    }
    // Reserve synchronously, but release even when the initial ACK fails.
    draft.publishing = true;
    let phase = 'ack';
    try {
      await interaction.deferUpdate();
      phase = 'publish';
      if (draft.uncertainAt && Date.now() - draft.uncertainAt >= 90_000) {
        await interaction.editReply(buildAnnouncementPreview(draft,
          'Discord chưa xác nhận lần gửi trước. Kiểm tra kênh trước khi tạo thông báo mới để tránh đăng trùng.'));
        return true;
      }
      if (!draft.content) throw new Error('EMPTY_DRAFT');
      // Publication cannot depend on a second webhook request succeeding.
      const attemptAt = Date.now();
      if (roleId) claimRolePing(draft, attemptAt);
      try {
        draft.result = await withManualAnnouncementWrite({ rest: interaction.guild?.client?.rest,
          channelId: draft.channelId, nonce: draft.id, guildId: draft.guildId, roleId },
        () => publishAnnouncement({ guild: interaction.guild, channelId: draft.channelId,
          content: draft.content, roleIds: draft.roles, image: draft.image, nonce: draft.id,
          onSend: () => { draft.sendStarted = true; } }));
      } catch (error) {
        // A transport/server failure can hide an accepted message. Reuse this
        // nonce only inside Discord's short dedup window, never blindly later.
        const status = Number(error?.status);
        if (draft.sendStarted && error?.requestNotSent !== true && error?.code !== 'MARKETING_PAUSED'
          && !(status >= 400 && status < 500 && status !== 408)) {
          draft.uncertainAt ||= attemptAt;
        }
        if (roleId && !draft.uncertainAt) {
          db.prepare('DELETE FROM announcement_role_cooldowns WHERE guild_id=? AND draft_id=?')
            .run(draft.guildId, draft.id);
        }
        throw error;
      }
      phase = 'receipt';
      await interaction.editReply(successPayload(draft));
    } catch (error) {
      console.error('[ANNOUNCEMENT_DRAFT]', { phase,
        code: error?.code || error?.status || 'REQUEST_FAILED' });
      if (interaction.deferred || interaction.replied) {
        const payload = draft.result ? successPayload(draft) : buildAnnouncementPreview({ ...draft, publishing: false },
          draft.uncertainAt ? 'Discord chưa xác nhận kết quả. Kiểm tra kênh hoặc thử lại ngay; bot giữ cùng mã gửi để tránh trùng.' : publicationError(error));
        await interaction.editReply(payload).catch(() => null);
      }
    } finally { draft.publishing = false; draft.sendStarted = false; }
    return true;
  }
  if (action === 'cancel' && interaction.isButton()) {
    await updateDraftPreview(interaction, draft, { cancelled: true });
    return true;
  }
  if (action === 'roleselect' && interaction.isRoleSelectMenu()) {
    const roles = interaction.values;
    if (roles.length > 1 || roles.some(id => id === draft.guildId || !/^\d{17,20}$/.test(id))) {
      await privateNotice(interaction, 'Chỉ được chọn một vai trò của máy chủ. @everyone và @here đã tắt.');
      return true;
    }
    await updateDraftPreview(interaction, draft, { roles });
  } else if (['toggle_everyone', 'toggle_here'].includes(action) && interaction.isButton()) {
    await privateNotice(interaction, 'Lệnh /thongbao đã tắt tag @everyone và @here.');
  } else { await privateNotice(interaction, 'Thao tác thông báo không hợp lệ.'); return true; }
  return true;
}
