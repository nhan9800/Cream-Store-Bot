import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ButtonStyle, Collection, MessageFlags } from 'discord.js';
import { CORE_UI_EMOJI_ASSETS } from '../src/config/coreEmojiPack2026.js';
import { db, initDatabase } from '../src/database/db.js';
import {
  addCtvApplication,
  approveCtvApplication,
  getCtvRecruitmentSnapshot,
  openCtvRecruitment,
  rejectCtvApplication,
  startCtvRecruitmentCampaign,
} from '../src/services/ctvService.js';
import {
  buildCtvRecruitmentPayload,
  STORE_ONE_MEMBER_ROLE_ID,
} from '../src/services/ctvRecruitmentPanelService.js';

const GUILD_ID = `test_ctv_campaign_${Date.now()}`;
const DEFAULT_EMOJI = /[\u{1F000}-\u{1FAFF}\u2600-\u27BF]/u;
const previousDiscordClient = global.discordClient;

function allDisplayText(payload) {
  return payload.components
    .flatMap((component) => component.toJSON().components || [])
    .filter((component) => component.type === 10)
    .map((component) => component.content)
    .join('\n');
}

describe('CTV recruitment slots', () => {
  beforeAll(() => {
    initDatabase();
    const applicationEmojis = new Collection(CORE_UI_EMOJI_ASSETS.map((asset, index) => {
      const id = String(1558100000000000000n + BigInt(index));
      return [id, { id, name: asset.name, animated: false, available: true }];
    }));
    global.discordClient = {
      guilds: { cache: new Collection([GUILD_ID, '1282637033340403754'].map((id) => [
        id, { id, emojis: { cache: new Collection() } },
      ])) },
      application: { emojis: { cache: applicationEmojis } },
    };
    startCtvRecruitmentCampaign(GUILD_ID, 3);
  });

  afterAll(() => {
    global.discordClient = previousDiscordClient;
    db.prepare('DELETE FROM ctv_applications WHERE guild_id = ?').run(GUILD_ID);
    db.prepare('DELETE FROM customer_profiles WHERE guild_id = ?').run(GUILD_ID);
    db.prepare('DELETE FROM ctv_settings WHERE guild_id = ?').run(GUILD_ID);
  });

  it('starts with three openings and does not reserve a slot on submission', () => {
    const application = addCtvApplication(GUILD_ID, 'candidate_1', 'Discord community', 'Sell carefully and support customers.');
    expect(application.created).toBe(true);
    expect(application.snapshot.remaining).toBe(3);
    expect(getCtvRecruitmentSnapshot(GUILD_ID).remaining).toBe(3);
  });

  it('consumes exactly one slot per approval and ignores a repeated approval', () => {
    const application = db.prepare(`
      SELECT * FROM ctv_applications WHERE guild_id = ? AND applicant_id = ?
    `).get(GUILD_ID, 'candidate_1');
    const approved = approveCtvApplication(GUILD_ID, application.id, 'admin_1');
    expect(approved.approved).toBe(true);
    expect(approved.snapshot.remaining).toBe(2);

    const repeated = approveCtvApplication(GUILD_ID, application.id, 'admin_1');
    expect(repeated.approved).toBe(false);
    expect(repeated.reason).toBe('PROCESSED');
    expect(repeated.snapshot.remaining).toBe(2);
  });

  it('does not consume a slot when an application is rejected', () => {
    const submission = addCtvApplication(GUILD_ID, 'candidate_2', 'TikTok', 'Create product content and take care of buyers.');
    const rejected = rejectCtvApplication(GUILD_ID, submission.application.id, 'admin_1');
    expect(rejected.rejected).toBe(true);
    expect(getCtvRecruitmentSnapshot(GUILD_ID).remaining).toBe(2);
  });

  it('locks at zero slots and refuses later submissions', () => {
    for (const userId of ['candidate_3', 'candidate_4']) {
      const submission = addCtvApplication(GUILD_ID, userId, 'Facebook', 'Build a customer page and provide after-sales support.');
      const approved = approveCtvApplication(GUILD_ID, submission.application.id, 'admin_1');
      expect(approved.approved).toBe(true);
    }
    const snapshot = getCtvRecruitmentSnapshot(GUILD_ID);
    expect(snapshot.remaining).toBe(0);
    expect(snapshot.isFull).toBe(true);
    expect(addCtvApplication(GUILD_ID, 'candidate_5', 'Discord', 'A complete and serious sales plan.').reason).toBe('FULL');
  });

  it('renders both available and full Components V2 states with custom emojis', () => {
    const openPayload = buildCtvRecruitmentPayload(GUILD_ID, {}, {
      active: true,
      capacity: 3,
      filled: 1,
      remaining: 2,
      isFull: false,
    });
    const fullPayload = buildCtvRecruitmentPayload(GUILD_ID, {}, {
      active: true,
      capacity: 3,
      filled: 3,
      remaining: 0,
      isFull: true,
    });
    const openText = allDisplayText(openPayload);
    const fullText = allDisplayText(fullPayload);
    const fullButton = fullPayload.components[2].toJSON().components[0];

    expect(openPayload.flags & MessageFlags.IsComponentsV2).toBeTruthy();
    expect(openPayload.components).toHaveLength(3);
    expect(openText).toContain('CÒN 02/03 VỊ TRÍ');
    expect(openText).toContain('QUYỀN LỢI CTV');
    expect(openText).toContain('mở nhiều ticket');
    expect(openText).toContain('5% số tiền khách trả');
    expect(openPayload.components[2].toJSON().components[1]).toMatchObject({ style: ButtonStyle.Link, url: 'https://cenarstore.xyz/ctv' });
    expect(fullPayload.components[2].toJSON().components).toHaveLength(1);
    expect(fullText).toContain('ĐÃ TUYỂN ĐỦ');
    expect(fullButton.disabled).toBe(true);
    expect(fullButton.style).toBe(ButtonStyle.Secondary);
    expect(openText).not.toMatch(DEFAULT_EMOJI);
    expect(openText).toMatch(/<a?:cenar_[a-zA-Z0-9_]+:\d+>/);
  });

  it('opens without a limit after a full round, and approvals never lock the form', () => {
    expect(getCtvRecruitmentSnapshot(GUILD_ID).isFull).toBe(true);
    expect(openCtvRecruitment(GUILD_ID)).toMatchObject({ active: false, isFull: false, remaining: null });
    for (let i = 0; i < 60; i += 1) {
      const submission = addCtvApplication(GUILD_ID, `open_${i}`, 'Discord', 'A complete and serious sales plan.');
      expect(approveCtvApplication(GUILD_ID, submission.application.id, 'admin_1')).toMatchObject({ approved: true, becameFull: false });
    }
    expect(getCtvRecruitmentSnapshot(GUILD_ID).isFull).toBe(false);

    const payload = buildCtvRecruitmentPayload(GUILD_ID), text = allDisplayText(payload);
    const button = payload.components[2].toJSON().components[0];
    expect(text).toContain('KHÔNG GIỚI HẠN SỐ LƯỢNG');
    expect(text).not.toMatch(/00\/00|slot|trừ|TUYỂN THÊM/);
    expect(button).toMatchObject({ label: 'Ứng tuyển CTV', style: ButtonStyle.Success, disabled: false });
    expect(text.length).toBeLessThan(4000);
  });

  it('shows the commission terms the shop has set', () => {
    db.prepare('INSERT OR REPLACE INTO ctv_commission_settings(guild_id,rate_bp,hold_days,link_days,min_payout,updated_at) VALUES(?,750,3,45,50000,?)').run(GUILD_ID, new Date().toISOString());
    const text = allDisplayText(buildCtvRecruitmentPayload(GUILD_ID));
    db.prepare('DELETE FROM ctv_commission_settings WHERE guild_id=?').run(GUILD_ID);
    for (const term of ['7,5%', '45 ngày', 'hoàn thành 3 ngày', '50.000đ']) expect(text).toContain(term);
  });

  it('mentions only the large Store 1 community role', () => {
    const payload = buildCtvRecruitmentPayload('1282637033340403754', {}, {
      active: true,
      capacity: 3,
      filled: 0,
      remaining: 3,
      isFull: false,
    });
    const text = allDisplayText(payload);
    expect(payload.allowedMentions).toEqual({ parse: [], roles: [STORE_ONE_MEMBER_ROLE_ID] });
    expect(text).toContain(`<@&${STORE_ONE_MEMBER_ROLE_ID}>`);
    expect(text.match(/<@&\d+>/g)).toHaveLength(1);
    expect(text).not.toContain('@everyone');
  });
});
