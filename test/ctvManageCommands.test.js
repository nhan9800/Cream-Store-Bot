import fs from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => Object.assign(process.env, { ENV_FILE: '.env.ctv-manage-absent', DATABASE_PATH: `./data/test-ctv-manage-${process.pid}-${Date.now()}.sqlite`, GUILD_ID: '1282637033340403754' }));

import express from 'express';
import { db, initDatabase } from '../src/database/db.js';
import * as manage from '../src/commands/ctv-manage.js';
import * as recruit from '../src/commands/ctv-recruit.js';
import { registerCtvAdminRoutes } from '../src/services/ctvRoutes.js';
import { getCtvRecruitmentSnapshot, isCustomerCtv, listCtvIds, setCtvRecruitmentFullNotice, setCustomerCtvStatus, startCtvRecruitmentCampaign, upsertCtvSettings } from '../src/services/ctvService.js';

const GUILD = process.env.GUILD_ID, ROLE = '1400000000000000001', CHANNEL = '1400000000000000002', OTHER = '1400000000000000003';
const member = (id, ...roles) => {
  const cache = new Map(roles.map(role => [role, {}]));
  return { id, roles: { cache, remove: vi.fn(async role => { cache.delete(role); }) } };
};
function call(command, { options = {}, members = [], channel = null } = {}) {
  const reply = vi.fn().mockResolvedValue(null), fetch = vi.fn(async id => (id ? members.find(one => one.id === id) : new Map(members.map(one => [one.id, one]))));
  const interaction = { guildId: GUILD, user: { id: '1' }, deferReply: vi.fn(), reply, editReply: reply,
    guild: { id: GUILD, members: { fetch }, channels: { fetch: async () => channel } },
    options: { getString: name => options[name] ?? null, getInteger: name => options[name] ?? null, getUser: name => options[name] ?? null } };
  return { interaction, fetch, run: async () => { await command.execute(interaction); return String(reply.mock.calls.at(-1)[0].content); } };
}

beforeAll(() => initDatabase());
beforeEach(() => {
  db.exec('DELETE FROM customer_profiles; DELETE FROM ctv_settings; DELETE FROM ctv_commission_settings; DELETE FROM staff_logs;');
  upsertCtvSettings({ guild_id: GUILD, ctv_role_id: ROLE, recruit_channel_id: CHANNEL });
});
afterAll(() => { db.close(); for (const suffix of ['', '-wal', '-shm']) fs.rmSync(`${process.env.DATABASE_PATH}${suffix}`, { force: true }); });

describe('/ctv-manage for everyone at once', () => {
  it('takes the role from every holder and clears people the bot remembers, and nobody else', async () => {
    const both = member('11', ROLE, OTHER), roleOnly = member('12', ROLE), customer = member('13', OTHER);
    setCustomerCtvStatus(GUILD, '11', true); setCustomerCtvStatus(GUILD, '14', true); setCustomerCtvStatus('another-guild', '15', true);
    const said = await call(manage, { options: { action: 'revoke_all' }, members: [both, roleOnly, customer] }).run();
    expect(said).toContain('**3 người**'); expect(said).toContain('2 người đang mang role');
    expect([...both.roles.cache.keys()]).toEqual([OTHER]); expect(customer.roles.remove).not.toHaveBeenCalled();
    expect(listCtvIds(GUILD)).toEqual([]); expect(listCtvIds('another-guild')).toEqual(['15']);
    for (const one of [both, roleOnly]) expect(isCustomerCtv(GUILD, one.id, one)).toBe(false);
    const log = db.prepare("SELECT detail FROM staff_logs WHERE action='CTV_REVOKE_ALL'").get();
    expect(JSON.parse(log.detail)).toEqual({ removed: ['11', '14', '12'], failed: [] });
  });

  it('names people whose role could not be taken and keeps them on record', async () => {
    const stuck = member('11', ROLE);
    stuck.roles.remove.mockRejectedValue(new Error('Missing Permissions'));
    setCustomerCtvStatus(GUILD, '11', true); setCustomerCtvStatus(GUILD, '14', true);
    const said = await call(manage, { options: { action: 'revoke_all' }, members: [stuck] }).run();
    expect(said).toContain('**1 người**'); expect(said).toContain('gỡ bằng tay: <@11>');
    expect(listCtvIds(GUILD)).toEqual(['11']);
  });

  it('changes nothing when Discord does not return the member list', async () => {
    setCustomerCtvStatus(GUILD, '11', true);
    const attempt = call(manage, { options: { action: 'revoke_all' } });
    attempt.fetch.mockRejectedValue(new Error('timeout'));
    expect(await attempt.run()).toContain('chưa gỡ ai');
    expect(listCtvIds(GUILD)).toEqual(['11']);
  });

  it('stays within one Discord message for a long list, and asks for a customer on single actions', async () => {
    for (let i = 0; i < 200; i += 1) setCustomerCtvStatus(GUILD, String(1500000000000000000n + BigInt(i)), true);
    const said = await call(manage, { options: { action: 'revoke_all' } }).run();
    expect(said).toContain('**200 người**'); expect(said).toContain('170 người nữa'); expect(said.length).toBeLessThan(2000);
    expect(await call(manage, { options: { action: 'revoke' } }).run()).toContain('Hãy chọn khách');
  });
});

describe('/ctv-recruit', () => {
  const panel = () => {
    const remove = vi.fn().mockResolvedValue(null), send = vi.fn(async () => ({ id: 'panel', url: 'https://discord.com/panel' }));
    return { isTextBased: () => true, client: { user: { id: '1' } }, send, messages: { fetch: async () => new Map(), delete: remove } };
  };
  it('opens with no limit when no number is given, and removes the old "full" notice', async () => {
    startCtvRecruitmentCampaign(GUILD, 3); setCtvRecruitmentFullNotice(GUILD, 'notice');
    const channel = panel();
    expect(await call(recruit, { channel }).run()).toContain('không giới hạn số lượng');
    expect(getCtvRecruitmentSnapshot(GUILD)).toMatchObject({ active: false, isFull: false });
    expect(channel.messages.delete.mock.calls).toEqual([['notice']]);
    expect(JSON.stringify(channel.send.mock.calls[0][0].components.map(part => part.toJSON()))).toContain('KHÔNG GIỚI HẠN');
  });
  it('still opens a limited round when a number is given', async () => {
    const channel = panel();
    expect(await call(recruit, { options: { so_luong: 5 }, channel }).run()).toContain('**5 slot**');
    expect(getCtvRecruitmentSnapshot(GUILD)).toMatchObject({ active: true, remaining: 5 });
    expect(channel.messages.delete).not.toHaveBeenCalled();
  });

  it('the post follows the commission terms the admin saves', async () => {
    const channel = panel(), app = express(); app.use(express.json());
    app.locals.discordClient = { guilds: { cache: new Map([[GUILD, { id: GUILD, channels: { fetch: async () => channel } }]]) } };
    registerCtvAdminRoutes(app, (_req, _res, next) => next());
    const server = await new Promise(resolve => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
    const save = body => fetch(`http://127.0.0.1:${server.address().port}/api/bot/admin/ctv/settings`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    try {
      expect((await save({ percent: 8, holdDays: 7, linkDays: 30, minPayout: 100_000 })).status).toBe(200);
      await vi.waitFor(() => expect(channel.send).toHaveBeenCalledTimes(1));
      expect(JSON.stringify(channel.send.mock.calls[0][0].components.map(part => part.toJSON()))).toContain('8% số tiền khách trả');
      expect((await save({ percent: 8, holdDays: -1, linkDays: 30, minPayout: 100_000 })).status).toBe(409);
      expect(channel.send).toHaveBeenCalledTimes(1);
    } finally { await new Promise(resolve => server.close(resolve)); }
  });
});
