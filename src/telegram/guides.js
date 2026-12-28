import { guideAlertView, guideDeskView, guideErrorView, guidesView, guideView } from './views.js';

const GUIDES = [
  { slug: 'nitro', title: 'Mua Discord Nitro từ A đến Z', description: 'Xem cách chọn gói Nitro và kiểm tra quyền lợi trên tài khoản Discord.' },
  { slug: 'ma-du-phong', title: 'Bật và lấy mã dự phòng Discord', description: 'Vào phần bảo mật của Discord để bật xác thực hai lớp và tìm mã dự phòng.' },
  { slug: 'youtube', title: 'YouTube Premium từ A đến Z', description: 'Xem cách chọn đúng tài khoản Google và kiểm tra trạng thái YouTube Premium.' },
  { slug: 'spotify', title: 'Spotify Premium từ A đến Z', description: 'Tìm thông tin tài khoản Spotify và kiểm tra gói Premium đang dùng.' },
  { slug: 'netflix', title: 'Netflix Premium từ A đến Z', description: 'Xem cách đăng nhập Netflix và chọn đúng hồ sơ khi xem phim.' },
  { slug: 'boost', title: 'Boost Server từ A đến Z', description: 'Tạo link mời vào server Discord và kiểm tra số lượt Boost của server.' },
];
const bySlug = slug => GUIDES.find(guide => guide.slug === slug);

export function createGuides({ store, ownerId, call, present, screen, log }) {
  const visible = () => {
    const saved = store.guideSlugs();
    return GUIDES.filter(guide => saved.has(guide.slug));
  };
  function list(ctx) {
    const guides = visible();
    return screen(ctx, ui => guidesView(ui, guides));
  }
  const say = (chatId, build) => present(build, view => call('sendMessage', { chat_id: chatId, text: view.text, parse_mode: 'HTML' }));

  function manage(message) {
    const [, ...args] = message.text.trim().toLowerCase().split(/\s+/);
    const remove = args[0] === 'xoa';
    const guide = bySlug(args[remove ? 1 : 0]);
    const status = note => {
      const saved = store.guideSlugs();
      return say(ownerId, ui => guideDeskView(ui, GUIDES, saved, note));
    };
    if (!args.length) return status();
    if (!guide || args.length !== (remove ? 2 : 1)) return status('Mã bài hoặc cú pháp chưa đúng. Bạn chọn một mã bên dưới nhé.');
    if (remove) {
      const removed = store.removeGuide(guide.slug);
      return status(removed ? `Đã gỡ bài “${guide.title}”.` : 'Bài này chưa có video.');
    }
    const file = message.video ?? (/^video\//i.test(message.document?.mime_type) ? message.document : null);
    if (!file?.file_id || !file.file_unique_id) return status('Bạn gửi video kèm mã bài trong chú thích nhé.');
    store.saveGuide(guide.slug, file, !message.video);
    return status(`Đã lưu video. Khách đã thấy bài “${guide.title}”.`);
  }

  async function play(ctx, slug) {
    const guide = bySlug(slug), file = guide && store.guide(slug);
    if (!file) return list(ctx);
    try {
      await present(ui => guideView(ui, guide), async view => {
        const params = { chat_id: ctx.chatId, caption: view.caption, parse_mode: 'HTML', reply_markup: { inline_keyboard: view.keyboard } };
        try { return await call('sendVideo', { ...params, video: file.fileId, supports_streaming: true }); }
        catch (error) {
          // Telegram may only accept a document's file_id with its original media type.
          if (!file.asDocument || error.code !== 400) throw error;
          return call('sendDocument', { ...params, document: file.fileId });
        }
      });
    } catch (error) {
      if (error.code !== 400) throw error;
      const alert = ownerId && store.markGuideWarned(slug, file.fileId)
        ? say(ownerId, ui => guideAlertView(ui, guide)).catch(err => log.warn('[TELEGRAM-SHOP] GUIDE_ALERT_FAILED', err.code || err.name))
        : null;
      await Promise.all([say(ctx.chatId, guideErrorView), alert]);
    }
  }
  return { list, play, manage, hasGuides: () => visible().length > 0, valid: slug => Boolean(bySlug(slug)) };
}
