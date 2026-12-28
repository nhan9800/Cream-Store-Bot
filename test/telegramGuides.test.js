import Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TelegramError } from '../src/telegram/api.js';
import { createTelegramShop } from '../src/telegram/shop.js';

vi.hoisted(() => { process.env.ENV_FILE = '.env.telegram-guides-absent'; });
vi.mock('../src/database/db.js', () => ({ db: new Database(':memory:') }));

const OWNER = 777, BUYER = 5001;
const video = id => ({ file_id: id, file_unique_id: `unique-${id}`, duration: 73 });
const upload = (slug, id) => ({ caption: `/huongdan ${slug}`, video: video(id) });
let db;
afterEach(() => db.close());

function fixture() {
  db = new Database(':memory:');
  const calls = [];
  let next = 100;
  const call = async (method, params = {}, options) => {
    const message_id = ++next;
    calls.push({ method, params, options, message_id });
    if (method === 'getMe') return { id: 9001, username: 'test_bot' };
    if (method === 'getChat') return { type: 'channel', id: -100123456, username: 'test_channel' };
    if (method === 'getChatMember') return params.user_id === 9001 ? { status: 'administrator', can_post_messages: true } : { status: 'left' };
    if (method === 'sendVideo' && ['broken', 'document'].includes(params.video)) throw new TelegramError(400, { description: 'Wrong file identifier' });
    return { message_id };
  };
  const start = () => createTelegramShop({ db, call, services: {}, ownerId: OWNER, channelId: '@test_channel', log: { log: vi.fn(), warn: vi.fn() } });
  let shop = start();
  const message = (id, data) => shop.handleUpdate({ message: { from: { id }, chat: { id, type: 'private' }, message_id: ++next,
    ...(typeof data === 'string' ? { text: data } : data) } });
  const press = (data, id = BUYER) => shop.handleUpdate({ callback_query: { id: String(++next), from: { id }, data,
    message: { message_id: next, chat: { id, type: 'private' } } } });
  const sent = (method, id = BUYER) => calls.filter(c => c.method === method && c.params.chat_id === id);
  const buttons = () => sent('sendAnimation').at(-1).params.reply_markup.inline_keyboard.flat();
  return { calls, sent, press, buttons, restart: () => { shop = start(); },
    owner: data => message(OWNER, data), buyer: data => message(BUYER, data),
    ownerText: () => sent('sendMessage', OWNER).at(-1).params.text,
    rows: () => db.prepare('SELECT * FROM telegram_shop_guides').all() };
}

describe('Telegram video guides', () => {
  it('lists the six slugs in order, rejects bad input, replaces a video and removes it', async () => {
    const t = fixture();
    await t.owner('/huongdan');
    expect(t.ownerText().match(/Chưa có video/g)).toHaveLength(6);
    expect(t.ownerText()).toContain('/huongdan xoa nitro');
    await t.owner(upload('unknown', 'bad'));
    expect(t.ownerText()).toMatch(/nitro.*ma-du-phong.*youtube.*spotify.*netflix.*boost/s);
    await t.owner({ caption: '/huongdan nitro', document: { ...video('bad'), mime_type: 'text/plain' } });
    expect(t.rows()).toEqual([]);
    await t.owner(upload('nitro', 'first'));
    expect(t.ownerText()).toContain('Khách đã thấy bài “Mua Discord Nitro từ A đến Z”');
    expect(t.rows()).toMatchObject([{ slug: 'nitro', ...video('first') }]);
    await t.owner(upload('nitro', 'second'));
    expect(t.rows()).toMatchObject([{ slug: 'nitro', ...video('second') }]);
    await t.owner('/huongdan');
    expect(t.ownerText()).toMatch(/nitro.*Đã có video/);
    expect(t.ownerText().match(/Chưa có video/g)).toHaveLength(5);
    await t.buyer('/huongdan xoa nitro');
    await t.press('guide:nitro');
    expect(t.sent('sendVideo').at(-1).params.video).toBe('second');
    await t.owner('/huongdan xoa nitro');
    expect(t.rows()).toEqual([]);
    await t.press('guide:nitro');
    expect(t.sent('sendVideo')).toHaveLength(1);
    expect(t.buttons().some(b => b.callback_data === 'guide:nitro')).toBe(false);
  });

  it('shows the entry on home and support only while videos are available', async () => {
    const t = fixture();
    const check = async visible => {
      for (const action of ['home', 'help']) {
        await t.press(action);
        expect(t.buttons().some(b => b.text.includes('Hướng dẫn') && b.callback_data === 'guides')).toBe(visible);
      }
    };
    await check(false);
    await t.owner(upload('boost', 'server'));
    await check(true);
    await t.press('guides');
    expect(t.buttons().filter(b => b.callback_data.startsWith('guide:')).map(b => b.callback_data)).toEqual(['guide:boost']);
    await t.owner('/huongdan xoa boost');
    await check(false);
  });

  it('plays a fresh video without a channel check, then gates the shop as usual', async () => {
    const t = fixture();
    await t.owner(upload('netflix', 'film'));
    await t.owner(upload('ma-du-phong', 'codes'));
    await t.owner(upload('nitro', 'discord'));
    t.restart();
    await t.buyer('/huongdan');
    const guides = t.buttons().filter(b => b.callback_data.startsWith('guide:'));
    expect(guides.map(b => b.callback_data)).toEqual(['guide:nitro', 'guide:ma-du-phong', 'guide:netflix']);
    await t.press(guides[1].callback_data);
    const sent = t.sent('sendVideo').at(-1);
    expect(sent.options?.files).toBeUndefined();
    expect(sent.params).toMatchObject({ video: 'codes', supports_streaming: true });
    expect(sent.params.caption).toContain('Bật và lấy mã dự phòng Discord');
    expect(sent.params.caption).toContain('Mã chỉ gửi trong cuộc trò chuyện của đơn hàng, xong đơn thì tạo bộ mã mới.');
    const buttons = sent.params.reply_markup.inline_keyboard.flat();
    expect(buttons).toMatchObject([{ text: expect.stringContaining('Xem gói đang bán'), callback_data: 'shop' },
      { text: expect.stringContaining('Hỏi shop'), callback_data: 'help' }]);
    expect(t.calls.some(c => c.method === 'getChatMember')).toBe(false);
    await t.press(buttons[0].callback_data);
    expect(t.calls.some(c => c.method === 'getChatMember' && c.params.user_id === BUYER)).toBe(true);
  });

  it('keeps video documents usable when Telegram requires the original type', async () => {
    const t = fixture();
    await t.owner({ caption: '/huongdan spotify', document: { file_id: 'document', file_unique_id: 'doc', mime_type: 'video/mp4' } });
    expect(t.rows()).toMatchObject([{ slug: 'spotify', file_unique_id: 'doc', duration: null }]);
    await t.press('guide:spotify');
    expect(t.sent('sendDocument').at(-1).params).toMatchObject({ document: 'document', caption: expect.stringContaining('Spotify Premium từ A đến Z') });
    expect(t.sent('sendMessage', OWNER)).toHaveLength(1);
  });

  it('relays buyer videos with or without a command caption and ordinary owner video replies', async () => {
    const t = fixture();
    await t.buyer({ video: video('question'), message_id: 31 });
    await t.buyer({ ...upload('nitro', 'attempt'), message_id: 32 });
    expect(t.sent('copyMessage', OWNER).map(c => c.params.message_id)).toEqual([31, 32]);
    const card = t.sent('sendMessage', OWNER)[0];
    await t.owner({ video: video('answer'), caption: 'Cách làm đây', message_id: 33, reply_to_message: { message_id: card.message_id } });
    expect(t.sent('copyMessage')[0].params).toMatchObject({ message_id: 33, from_chat_id: OWNER });
    expect(t.rows()).toEqual([]);
  });

  it('warns the owner once across restarts, tells every viewer and recovers after replacement', async () => {
    const t = fixture();
    await t.owner(upload('youtube', 'broken'));
    await t.press('guide:youtube');
    t.restart();
    await t.press('guide:youtube', BUYER + 1);
    for (const id of [BUYER, BUYER + 1]) expect(t.sent('sendMessage', id).at(-1).params.text).toContain('/hotro');
    expect(t.sent('sendMessage', OWNER).filter(c => c.params.text.includes('Telegram không gửi được'))).toHaveLength(1);
    expect(t.ownerText()).toContain('/huongdan youtube');
    await t.owner(upload('youtube', 'fixed'));
    await t.press('guide:youtube');
    expect(t.sent('sendVideo').at(-1).params.video).toBe('fixed');
    expect(t.rows()[0].warned).toBe(0);
  });
});
