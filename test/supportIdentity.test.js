import { describe, expect, it } from 'vitest';
import {
  CUSTOMER_WEB_PREFIX,
  parseWebsiteRelay,
  presentArchivedSupportMessages,
  presentSupportMessage,
  SUPPORT_TEAM_NAME,
  SUPPORT_TEAM_PREFIX,
  websiteRelayPrefix,
} from '../src/services/supportIdentity.js';

describe('support public identity', () => {
  it('uses one team identity for staff relays and keeps customers identifiable', () => {
    expect(websiteRelayPrefix('admin')).toBe(SUPPORT_TEAM_PREFIX);
    expect(websiteRelayPrefix('staff')).toBe(SUPPORT_TEAM_PREFIX);
    expect(websiteRelayPrefix('member')).toBe(CUSTOMER_WEB_PREFIX);
  });

  it('parses current and legacy website relay messages', () => {
    expect(parseWebsiteRelay(`${SUPPORT_TEAM_PREFIX}: Xin chào`)).toEqual({
      authorType: 'staff',
      authorName: SUPPORT_TEAM_NAME,
      content: 'Xin chào',
    });
    expect(parseWebsiteRelay('**[Staff Admin A từ Web]**: Đang kiểm tra')).toMatchObject({
      authorType: 'staff',
      authorName: 'Admin A',
      content: 'Đang kiểm tra',
    });
  });

  it('removes staff identity for customers but preserves it for internal staff', () => {
    const message = { authorType: 'staff', authorName: 'Admin A', authorAvatar: 'private.png', content: 'OK' };
    expect(presentSupportMessage(message, 'member')).toEqual({
      ...message,
      authorName: SUPPORT_TEAM_NAME,
      authorAvatar: null,
    });
    expect(presentSupportMessage(message, 'admin')).toBe(message);
  });

  it('keeps archived cards, stickers and non-text events in admin chronology without raw metadata', () => {
    const author = { bot: true, id: 'bot' };
    const archive = [
      { id: '1', author, components: [{ type: 17, components: [
        { data: { type: 9, components: [{ type: 10, content: 'Mã đơn thử nghiệm' }] } },
        { type: 1, components: [{ type: 2, label: 'Hỗ trợ', custom_id: 'PRIVATE', url: 'PRIVATE' }] },
        { type: 3, content: 'PRIVATE', options: [{ value: 'PRIVATE' }] },
      ] }] },
      { id: '2', author, content: 'Cập nhật', embeds: [
        { title: 'Gói A', description: 'Đã giao', fields: [{ name: 'Thời hạn', value: '3 tháng' }] },
        { title: 'Xác nhận', url: 'PRIVATE', footer: { text: 'PRIVATE' } },
      ] },
      { id: '3', author: { id: 'buyer' }, stickers: [{ name: 'Xin chào' }] },
      { id: '4', author, createdAt: '2026-10-01T01:00:00Z', embeds: [{ image: { url: 'PRIVATE' } }] },
      { id: '5', author, attachments: [{ name: 'ảnh.png', url: 'PRIVATE' }] },
    ];
    const result = presentArchivedSupportMessages(archive, { customerId: 'buyer', audienceRole: 'admin' });
    expect(result.map(m => m.id)).toEqual(['1', '2', '3', '4', '5']);
    expect(result[0]).toMatchObject({ authorType: 'system', content: 'Mã đơn thử nghiệm\nHỗ trợ' });
    expect(result[1].content).toBe('Cập nhật\nGói A\nĐã giao\nThời hạn\n3 tháng\nXác nhận');
    expect(result[2]).toMatchObject({ authorType: 'customer', content: 'Nhãn dán: Xin chào' });
    expect(result[3]).toMatchObject({ timestamp: archive[3].createdAt, content: '[Tin Discord không có văn bản trong bản lưu]' });
    expect(result[4].content).toBe('Tệp đính kèm: ảnh.png');
    expect(JSON.stringify(result)).not.toContain('PRIVATE');
  });

  it.each(['member', 'staff', undefined])('preserves the existing %s transcript view', (audienceRole) => {
    const result = presentArchivedSupportMessages([
      { id: '1', components: [{ type: 10, content: 'internal text' }] },
      { id: '2', embeds: [{ description: 'Gói A', fields: [{ name: 'internal', value: 'value' }] }] },
      { id: '3', stickers: [{ name: 'internal' }] },
    ], { audienceRole });
    expect(result.map(m => m.content)).toEqual(['Gói A']);
  });

  it('bounds deeply nested and oversized cards, ignoring malformed archive entries', () => {
    const nested = { type: 17, components: [{ type: 10, content: 'A'.repeat(5000) }] };
    nested.components.push(nested);
    const result = presentArchivedSupportMessages([null, { id: '1', components: [null, nested] }], { audienceRole: 'admin' });
    expect(result).toHaveLength(1);
    expect(result[0].content).toHaveLength(10000);
  });

  it('replays archived website relays without exposing individual staff identity', () => {
    const messages = presentArchivedSupportMessages([
      {
        id: '1',
        createdAt: '2026-09-28T02:30:00.000Z',
        content: `${CUSTOMER_WEB_PREFIX}: Em cần kiểm tra đơn`,
        author: { id: 'bot', username: 'Cenar Store', bot: true },
        attachments: [],
        embeds: [],
      },
      {
        id: '2',
        createdAt: '2026-09-28T02:31:00.000Z',
        content: '**[Staff Nhân từ Web]**: Bên mình đang kiểm tra',
        author: { id: 'bot', username: 'Cenar Store', bot: true },
        attachments: [{ name: 'bien-nhan.png' }],
        embeds: [],
      },
    ], { customerId: 'customer', audienceRole: 'member' });

    expect(messages).toEqual([
      expect.objectContaining({ authorType: 'customer', authorName: 'Khách hàng', content: 'Em cần kiểm tra đơn' }),
      expect.objectContaining({
        authorType: 'staff',
        authorName: SUPPORT_TEAM_NAME,
        authorAvatar: null,
        content: 'Bên mình đang kiểm tra\nTệp đính kèm: bien-nhan.png',
      }),
    ]);
  });
});
