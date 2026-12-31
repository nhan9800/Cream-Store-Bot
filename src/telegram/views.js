import { supplierPreparationText } from '../services/supplierAutobuyDeliveryGuide.js';
import { plainOrderName } from '../utils/formatters.js';

export const esc = value => String(value ?? '').replace(/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, ' ')
  .replace(/\s+/g, ' ').trim().replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
/** Only markup characters are encoded; the text itself stays byte for byte. */
export const raw = value => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
export const clip = (value, limit) => {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  return esc(text.length > limit ? `${text.slice(0, limit - 1).trimEnd()}…` : text);
};
const label = (value, limit) => {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  return text.length > limit ? `${text.slice(0, limit - 1).trimEnd()}…` : text;
};
export const money = value => `${new Intl.NumberFormat('vi-VN').format(value)}đ`;
export const when = value => {
  const part = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date(value)).map(({ type, value: text }) => [type, text]));
  return `${part.hour}:${part.minute} ngày ${part.day}/${part.month}`;
};
const go = data => ({ callback_data: data });
export const lines = (...rows) => rows.filter(row => row !== null && row !== undefined && row !== false).join('\n');
/** Details of one pack or order, set apart from the text around them. */
export const box = (...rows) => `<blockquote>${lines(...rows)}</blockquote>`;

// First match wins, so a mixed "Grok+Cursor" pack stays with Grok.
const GROUPS = [
  { id: 'gpt', icon: 'chatgpt', name: 'ChatGPT', test: offer => /gpt/i.test(offer.name) },
  { id: 'grok', icon: 'grok', name: 'Grok', test: offer => /grok/i.test(offer.name) },
  { id: 'cld', icon: 'claude', name: 'Claude', test: offer => /claude/i.test(offer.name) },
  { id: 'gem', icon: 'gemini', name: 'Gemini', test: offer => /gemini/i.test(offer.name) },
  { id: 'ppl', icon: 'perplexity', name: 'Perplexity', test: offer => /perplexity/i.test(offer.name) },
  { id: 'cap', icon: 'capcut', name: 'CapCut', test: offer => /cap\s*cut/i.test(offer.name) },
  { id: 'ado', icon: 'adobe', name: 'Adobe', test: offer => /adobe/i.test(offer.name) },
  { id: 'svc', icon: 'tools', name: 'Bot, website', test: offer => offer.category === 'Dịch vụ' },
  { id: 'dis', icon: 'discord', name: 'Discord', test: offer => /discord|nitro/i.test(offer.name) },
  { id: 'vpn', icon: 'vpn', name: 'VPN', test: offer => /vpn/i.test(`${offer.name} ${offer.category}`) },
  { id: 'wrk', icon: 'book', name: 'Học tập, làm việc', test: offer => /học tập|làm việc|office/i.test(`${offer.name} ${offer.category}`) },
  { id: 'art', icon: 'spark', name: 'Sáng tạo', test: offer => /sáng tạo|thiết kế/i.test(offer.category || '') },
  { id: 'fun', icon: 'star', name: 'Giải trí', test: offer => /giải trí|netflix|youtube|spotify|locket/i.test(`${offer.name} ${offer.category}`) },
  { id: 'gam', icon: 'rocket', name: 'Game', test: offer => /game|gearup|exitlag/i.test(`${offer.name} ${offer.category}`) },
  { id: 'etc', icon: 'brain', name: 'Gói khác', test: () => true },
];
export const groupOf = offer => GROUPS.find(group => group.test(offer));
export function groupOffers(offers) {
  return GROUPS.map(group => ({ ...group, offers: offers.filter(offer => groupOf(offer) === group)
    .sort((a, b) => a.unitPriceVnd - b.unitPriceVnd || a.name.localeCompare(b.name, 'vi')) })).filter(group => group.offers.length);
}

const groupButton = (ui, url) => (url ? [ui.button('party', 'Nhóm chat', { url })] : []);
const homeRow = ui => [ui.button('home', 'Trang chủ', go('home'))];
const guideRows = (ui, hasGuides) => hasGuides ? [[ui.button('book', 'Hướng dẫn', go('guides'))]] : [];
export const PAGE = 8;

// Only the owner sees these, on their own home screen.
const CHANNEL_NOTE = {
  NOT_SET: 'Chưa nối kênh thông báo, nên ai cũng xem được giá.',
  NOT_FOUND: 'Không tìm thấy kênh thông báo. Kiểm tra lại tên kênh trong VibeHost.',
  NOT_A_CHANNEL: 'Địa chỉ kênh thông báo đang là nhóm. Cần một kênh để chỉ quản trị viên được đăng.',
  NO_LINK: 'Kênh thông báo chưa có link mời. Đặt tên công khai cho kênh.',
  BOT_NOT_ADMIN: 'Bot chưa là quản trị viên có quyền đăng tin trong kênh, nên khách chưa xem được giá.',
};

export function homeView(ui, { firstName, websiteUrl, groupUrl = null, waiting = null, claims = 0, channel = null, noelFrom = null, ctv = false, hasGuides = false } = {}) {
  return { media: 'home', caption: lines(
    ui.name(), '', `<b>Chào ${clip(firstName, 40) || 'bạn'}, mua hàng chỉ 3 bước</b>`,
    box(`${ui.e('cart')} Chọn gói bạn cần`,
      `${ui.e('qr')} Quét QR, tiền vào là máy tự xác nhận`,
      `${ui.e('gift')} Shop gửi hàng vào chat này`),
    `${ui.e('search')} Tìm nhanh: gõ tên gói, ví dụ <code>capcut 12 tháng</code>`,
    waiting !== null && CHANNEL_NOTE[channel] && `\n${ui.e('alert')} <i>${CHANNEL_NOTE[channel]}</i>`),
  keyboard: [
    ...(waiting === null ? [] : [[ui.button('gift', `Đơn chờ bạn giao · ${waiting}`, go('dlist'), 'primary')], ...(claims ? [[ui.button('shield', `Bảo hành · ${claims}`, go('wlist'), 'danger')]] : []), [ui.button('rocket', 'Đăng thông báo', go('news'))]]),
    [ui.button('cart', 'Mua hàng', go('shop'), 'success')],
    ...(noelFrom ? [[ui.button('gift', `Giá Noel · từ ${money(noelFrom)}`, go('noel'), 'danger')]] : []),
    [ui.button('receipt', 'Đơn của tôi', go('orders:0'), 'primary'), ui.button('search', 'Tìm gói', go('find'))],
    [ui.button('support', 'Hỗ trợ', go('help')), ...groupButton(ui, groupUrl)],
    ...guideRows(ui, hasGuides),
    [ui.button('price', ctv ? 'Hoa hồng CTV' : 'Làm CTV', go('ctv'))],
    ...(websiteUrl ? [[ui.button('globe', 'Website', { url: websiteUrl })]] : []),
  ] };
}

/** Prices and buying open once the buyer is in the channel. */
export const joinView = (ui, { url }) => ({ media: 'home', caption: lines(ui.name(), '', `${ui.e('vpn')} <b>Vào kênh Cenar để xem bảng giá</b>`,
  box(`${ui.e('rocket')} Bấm “Tham gia kênh”, rồi chọn Tham gia trong kênh`,
    `${ui.e('check')} Quay lại đây, bấm “Tôi đã tham gia”`),
  'Kênh chỉ có shop đăng tin: đơn mới và thông báo của shop.'),
keyboard: [[ui.button('rocket', 'Tham gia kênh', { url }, 'primary')], [ui.button('check', 'Tôi đã tham gia', go('joined'), 'success')],
  [ui.button('receipt', 'Đơn của tôi', go('orders:0')), ...homeRow(ui)]] });

const SOURCE = { web: ['globe', 'Mua trên website'], discord: ['discord', 'Mua trên Discord'], telegram: ['rocket', 'Mua trên Telegram'] };
// Staff type some product names by hand, so anything that may identify a buyer hides the whole name.
const PERSONAL = /@|https?:|www\.|\.(?:com|net|vn|gg)\b|\d(?:[\s.-]?\d){7,}|[:|]/i;
/** Under everything the bot posts in public. */
export const shopButtons = (ui, { shopUrl, websiteUrl }) => [[...(shopUrl ? [ui.button('cart', 'Mua trên Telegram', { url: shopUrl }, 'success')] : []), ...(websiteUrl ? [ui.button('globe', 'Website', { url: websiteUrl })] : [])]];
/** Public post: never the buyer, the order code or the amount. */
export function noticeView(ui, order, { shopUrl, websiteUrl }) {
  const [icon, source] = SOURCE[order.source], plain = plainOrderName(order.productName);
  const name = plain && (order.listed || !PERSONAL.test(plain)) ? plain : 'Dịch vụ tại Cenar Store';
  return { media: 'order', caption: lines(`${ui.e('cart')} <b>Shop vừa có đơn mới</b>`,
    box(`${ui.e('package')} <b>${clip(name, 110)}</b> × ${order.quantity}`, `${ui.e(icon)} ${source}`, `${ui.e('clock')} ${when(order.paidAt)}`)),
  keyboard: shopButtons(ui, { shopUrl, websiteUrl }) };
}

export function groupsView(ui, groups) {
  if (!groups.length) return { media: 'home', caption: lines(`${ui.e('loading')} <b>Kho đang cập nhật</b>`, '', 'Hiện chưa có gói sẵn hàng. Bạn thử lại sau ít phút nhé.'),
    keyboard: [[ui.button('refresh', 'Tải lại', go('shop'), 'primary')], homeRow(ui)] };
  const buttons = groups.map(group => ui.button(group.icon, `${group.name} · ${group.offers.length}`, go(`list:${group.id}:0`)));
  const keyboard = [];
  for (let i = 0; i < buttons.length; i += 2) keyboard.push(buttons.slice(i, i + 2));
  const total = groups.reduce((sum, group) => sum + group.offers.length, 0);
  return { media: 'home', caption: lines(`${ui.e('cart')} <b>Bạn muốn mua gì?</b>`, '',
    `${ui.e('package')} ${total} gói đang bán, cùng giá với website và Discord`,
    `${ui.e('search')} Gõ tên gói để tìm nhanh hơn`), keyboard: [...keyboard, homeRow(ui)] };
}

function offerRows(ui, offers, page, callback) {
  const rows = offers.slice(page * PAGE, (page + 1) * PAGE)
    .map(offer => [ui.button(groupOf(offer).icon, `${label(offer.name, 38)} · ${money(offer.unitPriceVnd)}`, go(`item:${offer.ref}:1`))]);
  const last = Math.ceil(offers.length / PAGE) - 1;
  if (last > 0) rows.push([...(page > 0 ? [ui.button('back', 'Trước', go(callback(page - 1)))] : []),
    ...(page < last ? [ui.button('next', 'Sau', go(callback(page + 1)))] : [])]);
  return rows;
}
const pageOf = (offers, page) => Math.min(Math.max(0, page), Math.max(0, Math.ceil(offers.length / PAGE) - 1));

export function listView(ui, group, page = 0) {
  page = pageOf(group.offers, page);
  return { media: 'home', caption: lines(`${ui.e(group.icon)} <b>${esc(group.name)}</b>`, '',
    `${ui.e('price')} Giá từ <b>${money(group.offers[0].unitPriceVnd)}</b>`,
    `${ui.e('info')} BHF là bảo hành đủ thời hạn, KBH là không bảo hành. Bấm vào gói để xem kỹ.`),
  keyboard: [...offerRows(ui, group.offers, page, p => `list:${group.id}:${p}`),
    [ui.button('back', 'Nhóm khác', go('shop')), ...homeRow(ui)]] };
}

export function searchView(ui, term, offers, page = 0) {
  page = pageOf(offers, page);
  if (!offers.length) return { media: 'home', caption: lines(`${ui.e('search')} <b>Chưa thấy “${clip(term, 48)}”</b>`, '',
    'Bạn thử tên ngắn hơn, như <code>gpt</code>, <code>vpn</code> hoặc <code>adobe</code>.'),
  keyboard: [[ui.button('cart', 'Xem tất cả gói', go('shop'), 'success')], [ui.button('support', 'Hỏi shop', go('help')), ...homeRow(ui)]] };
  return { media: 'home', caption: lines(`${ui.e('search')} <b>${offers.length} gói khớp “${clip(term, 48)}”</b>`, '', 'Giá thấp xếp trước. Bấm vào gói để xem kỹ.'),
    keyboard: [...offerRows(ui, offers, page, p => `found:${p}`), [ui.button('cart', 'Tất cả gói', go('shop')), ...homeRow(ui)]] };
}

export const findView = ui => ({ media: 'home', caption: lines(`${ui.e('search')} <b>Bạn cần gói nào?</b>`, '',
  'Gõ tên rồi gửi vào đây. Ví dụ:', '<code>chatgpt 1 tháng</code>', '<code>capcut 12 tháng</code>', '<code>youtube</code>'),
keyboard: [[ui.button('cart', 'Xem tất cả gói', go('shop'), 'success')], homeRow(ui)] });

const maxQuantity = offer => (offer.unlimited || offer.onWebsite ? 10 : Math.max(1, Math.min(10, offer.stock)));
export const clampQuantity = (offer, quantity) => Math.min(Math.max(1, quantity || 1), maxQuantity(offer));

const quantityRow = (ui, offer, quantity) => (maxQuantity(offer) > 1 ? [[...(quantity > 1 ? [ui.button('minus', 'Bớt', go(`item:${offer.ref}:${quantity - 1}`))] : []),
  ui.button(null, `Số lượng: ${quantity}`, go('noop')),
  ...(quantity < maxQuantity(offer) ? [ui.button('plus', 'Thêm', go(`item:${offer.ref}:${quantity + 1}`))] : [])]] : []);
const buyRow = (ui, offer, quantity) => [ui.button('cart', `Mua ngay · ${money(offer.unitPriceVnd * quantity)}`, go(`buy:${offer.ref}:${quantity}`), 'success')];

/** A pack from the website and Discord price list. The few that need the website's own checks are bought there. */
const catalogueItemView = (ui, offer, group, quantity) => ({ media: 'home', caption: lines(`${ui.e(group.icon)} <b>${clip(offer.name, 110)}</b>`,
  box(`${ui.e('price')} ${offer.originalPriceVnd ? `<s>${money(offer.originalPriceVnd)}</s> ` : ''}<b>${money(offer.unitPriceVnd)}</b>`,
    offer.termLabel && `${ui.e('clock')} Thời hạn: ${clip(offer.termLabel, 80)}`,
    offer.warrantyLabel && `${ui.e('shield')} ${clip(offer.warrantyLabel, 170)}`),
  offer.description && clip(offer.description, 380), '',
  `${ui.e('info')} <i>${offer.buyInChat ? 'Cần email, link hay thông tin khác thì shop hỏi bạn ngay trong chat này sau khi thanh toán.' : offer.url ? 'Gói này cần xác nhận điều kiện nên đặt trên website, cùng giá.' : 'Bấm Hỏi shop để đặt gói này.'}</i>`),
keyboard: [...(offer.buyInChat ? [...quantityRow(ui, offer, quantity), buyRow(ui, offer, quantity)] : []),
  ...(offer.url && !offer.buyInChat ? [[ui.button('cart', `Mua trên website · ${money(offer.unitPriceVnd)}`, { url: offer.url }, 'success')]] : []),
  [...(offer.url && offer.buyInChat ? [ui.button('globe', 'Xem trên website', { url: offer.url })] : []), ui.button('support', 'Hỏi shop', go('help'))], [ui.button('back', group.name, go(`list:${group.id}:0`)), ...homeRow(ui)]] });

export function itemView(ui, offer, quantity = 1) {
  const group = groupOf(offer);
  quantity = clampQuantity(offer, quantity);
  if (offer.onWebsite) return catalogueItemView(ui, offer, group, quantity);
  return { media: 'home', caption: lines(`${ui.e(group.icon)} <b>${clip(offer.name, 110)}</b>`,
    box(`${ui.e('price')} <b>${money(offer.unitPriceVnd)}</b> mỗi gói`,
      offer.termLabel && `${ui.e('clock')} Thời hạn: ${clip(offer.termLabel, 80)}`,
      offer.warrantyLabel && `${ui.e('shield')} ${clip(offer.warrantyLabel, 170)}`,
      offer.accountForm && `${ui.e('key')} ${clip(offer.accountForm, 190)}`,
      `${ui.e('package')} ${offer.unlimited ? 'Luôn sẵn hàng' : `Còn ${offer.stock} gói`}`),
    offer.comparisonDisclosure && `${ui.e('info')} <i>${clip(offer.comparisonDisclosure, 260)}</i>`),
  keyboard: [
    ...quantityRow(ui, offer, quantity), buyRow(ui, offer, quantity),
    [ui.button('back', group.name, go(`list:${group.id}:0`)), ...homeRow(ui)],
  ] };
}

export function quoteView(ui, quote, offer) {
  return { media: 'home', caption: lines(`${ui.e('receipt')} <b>Kiểm tra lại đơn nhé</b>`,
    box(`${ui.e('package')} <b>${clip(quote.productName, 110)}</b> × ${quote.quantity}`,
      `${ui.e('price')} Tổng tiền: <b>${money(quote.totalPriceVnd)}</b>`,
      quote.termLabel && `${ui.e('clock')} ${clip(quote.termLabel, 80)}`,
      quote.warrantyLabel && `${ui.e('shield')} ${clip(quote.warrantyLabel, 150)}`,
      quote.accountForm && `${ui.e('key')} ${clip(quote.accountForm, 150)}`),
    `${ui.e('alert')} <b>Thanh toán trước:</b> Shop chuẩn bị và gửi hàng sau khi nhận tiền, nên có thể cần chờ thêm. Chỉ tiếp tục nếu bạn đồng ý chờ.`, '',
    '<i>Giá được kiểm tra lại trước khi tạo đơn.</i>'),
  keyboard: [[ui.button('check', 'Đồng ý, lấy mã QR', go(`ok:${quote.quoteId}`), 'success')],
    [ui.button('back', 'Xem lại gói', go(offer ? `item:${offer.ref}:${quote.quantity}` : 'shop')), ...homeRow(ui)]] };
}

export function orderState(order) {
  // Old Discord orders say PENDING. The website shows both the same way.
  if (['PENDING_PAYMENT', 'PENDING'].includes(order.status)) return 'unpaid';
  if (['CANCELLED', 'REFUNDED'].includes(order.status)) return 'closed';
  // Both happen to delivered orders, so they are read before the delivery.
  if (order.status === 'REFUND_PENDING') return 'review';
  if (['WARRANTY_OPEN', 'WARRANTY'].includes(order.status)) return 'warranty';
  if (order.status === 'COMPLETED' || order.deliveryStatus === 'DELIVERED') return 'done';
  if (['REVIEW', 'BLOCKED'].includes(order.deliveryStatus) || order.status === 'FAILED') return 'review';
  return order.hasGoods ? 'ready' : 'working';
}
export const STATE_MEDIA = Object.freeze({ unpaid: 'qr', working: 'work', ready: 'work', review: 'work', warranty: 'work', done: 'done', closed: 'home' });
const STATE_TEXT = {
  unpaid: ['clock', 'Chờ thanh toán'], working: ['loading', 'Đang chuẩn bị hàng'],
  ready: ['rocket', 'Đang giao'], review: ['tools', 'Shop đang kiểm tra'], warranty: ['shield', 'Đang bảo hành'], done: ['check', 'Đã giao'], closed: ['cross', 'Đã đóng'],
};
const stateText = order => (order.status === 'REFUND_PENDING' ? ['price', 'Đang hoàn tiền'] : STATE_TEXT[orderState(order)]);

/** The buyer never sees supplier names, balances or internal error codes. */
export function orderView(ui, order, state = orderState(order)) {
  const refunding = order.status === 'REFUND_PENDING';
  const head = {
    unpaid: `${ui.e('clock')} <b>Đơn đang chờ thanh toán</b>`,
    working: `${ui.e('check')} <b>Shop đã nhận tiền, đang chuẩn bị hàng</b>`,
    ready: `${ui.e('rocket')} <b>Hàng đã sẵn sàng, đang gửi cho bạn</b>`,
    review: refunding ? `${ui.e('price')} <b>Đơn đang được hoàn tiền</b>` : `${ui.e('tools')} <b>Shop đang kiểm tra đơn của bạn</b>`,
    warranty: `${ui.e('shield')} <b>Shop đang xử lý bảo hành</b>`,
    done: `${ui.e('party')} <b>Đơn đã giao xong</b>`,
    closed: `${ui.e('cross')} <b>${order.status === 'REFUNDED' ? 'Đơn đã hoàn tiền' : 'Đơn đã hủy'}</b>`,
  }[state];
  const note = {
    working: 'Shop sẽ gửi hàng vào chat này, cần thêm thông tin thì shop hỏi bạn tại đây. Bạn không cần chuyển thêm hay đặt lại.', ready: 'Hàng đang được gửi vào chat này.',
    review: !refunding ? 'Tiền và đơn của bạn đã được ghi nhận. Cần gấp thì bấm Hỗ trợ và gửi mã đơn.'
      : order.refundCaseId ? 'Shop đã gửi bảng tính vào chat này. Chưa thấy thì bấm Xem bảng tính.' : 'Shop sẽ gửi bảng tính vào chat này để bạn xem trước.',
    warranty: 'Shop đã nhận báo lỗi và sẽ trả lời ngay trong chat này. Cần nói thêm thì bấm Hỗ trợ.',
    done: order.renewed ? 'Đơn đã được bảo hành. Nếu shop đã gửi tài khoản mới thì dùng tin mới nhất trong chat, không dùng file cũ.'
      : order.hasDelivery ? 'File hàng nằm ngay trong chat. Bạn có thể lấy lại bất cứ lúc nào.' : 'Shop đã giao hàng cho bạn. Chưa thấy hàng thì bấm Hỗ trợ và gửi mã đơn.',
    closed: order.paymentStatus === 'UNPAID' || order.paymentStatus === 'CANCELLED' ? 'Mã QR cũ không còn dùng được. Vui lòng không chuyển tiền vào mã đó.' : 'Cần đối chiếu thì bấm Hỗ trợ và gửi mã đơn.',
  }[state];
  const code = order.orderCode;
  const actions = {
    unpaid: [[ui.button('qr', 'Lấy mã QR', go(`pay:${code}`), 'success')], [ui.button('cross', 'Hủy đơn', go(`stop:${code}`), 'danger')]],
    done: [...(order.hasDelivery ? [[ui.button('gift', 'Nhận lại file', go(`file:${code}`), 'success'), ui.button('key', 'Hiện mã', go(`show:${code}`))]] : []),
      ...(order.canClaim ? [[ui.button('shield', 'Báo lỗi, bảo hành', go(`wask:${code}`))]] : [])],
    closed: [[ui.button('cart', 'Mua gói khác', go('shop'), 'success')]],
    ...(order.refundCaseId ? { review: [[ui.button('receipt', 'Xem bảng tính', go(`rview:${order.refundCaseId}`), 'success')]] } : {}),
  }[state] ?? [[ui.button('refresh', 'Cập nhật', go(`view:${code}`), 'primary')]];
  return { media: refunding || STATE_MEDIA[state] === 'qr' ? 'home' : STATE_MEDIA[state], caption: lines(head,
    box(`${ui.e('receipt')} Mã đơn: <code>${esc(code)}</code>`,
      `${ui.e('package')} ${clip(order.productName, 110)} × ${order.quantity}`,
      `${ui.e('price')} <b>${money(order.totalAmount)}</b>`,
      order.termLabel && `${ui.e('clock')} ${clip(order.termLabel, 80)}`,
      order.warrantyLabel && `${ui.e('shield')} ${clip(order.warrantyLabel, 170)}`,
      state === 'working' && order.dueAt && `${ui.e('rocket')} Hẹn giao: <b>trước ${when(order.dueAt)}</b>`),
    note),
  keyboard: [...actions, [ui.button('support', 'Hỗ trợ', go('help')), ...homeRow(ui)]] };
}

export function paymentView(ui, order, payment) {
  const code = payment.orderCode;
  return { media: 'qr', caption: lines(`${ui.e('qr')} <b>Quét mã để thanh toán</b>`,
    box(`${ui.e('package')} ${clip(order.productName, 110)} × ${order.quantity}`,
      `${ui.e('price')} Số tiền: <b>${money(payment.totalAmount)}</b>`,
      `${ui.e('receipt')} Mã đơn: <code>${esc(code)}</code>`,
      payment.expiresAt && `${ui.e('clock')} Hạn quét: ${when(payment.expiresAt)}`),
    `${ui.e('loading')} Tiền vào là bot tự xác nhận, sau đó shop gửi hàng tại đây.`),
  keyboard: [
    ...(payment.checkoutUrl ? [[ui.button('card', 'Mở trang thanh toán', { url: payment.checkoutUrl }, 'primary')]] : []),
    [ui.button('check', 'Tôi đã chuyển', go(`paid:${code}`), 'success'), ui.button('cross', 'Hủy đơn', go(`stop:${code}`), 'danger')],
    homeRow(ui),
  ] };
}

export const cancelView = (ui, order) => ({ media: 'home', caption: lines(`${ui.e('alert')} <b>Hủy đơn này?</b>`,
  box(`${ui.e('receipt')} <code>${esc(order.orderCode)}</code>`, `${ui.e('package')} ${clip(order.productName, 110)} × ${order.quantity}`),
  'Nếu bạn vừa chuyển tiền, đừng hủy. Bấm “Giữ đơn” rồi chờ bot xác nhận.'),
keyboard: [[ui.button('cross', 'Hủy đơn', go(`stopok:${order.orderCode}`), 'danger'), ui.button('check', 'Giữ đơn', go(`pay:${order.orderCode}`), 'success')]] });

const linkedRow = ui => [ui.button('globe', 'Đơn Discord, website', go('web:0'), 'primary')];
export function ordersView(ui, orders, page, hasMore) {
  if (!orders.length) return { media: 'home', caption: lines(`${ui.e('receipt')} <b>Bạn chưa có đơn nào${page ? ' ở trang này' : ''}</b>`, '', 'Đơn mua trong chat này sẽ hiện ở đây.'),
    keyboard: [[ui.button('cart', 'Mua hàng', go('shop'), 'success')], linkedRow(ui), homeRow(ui)] };
  return { media: 'home', caption: lines(`${ui.e('receipt')} <b>Đơn của bạn</b>`, '',
    ...orders.map(order => {
      const [icon, text] = stateText({ ...order, hasGoods: order.hasDelivery });
      return `${ui.e(icon)} <code>${esc(order.orderCode)}</code> · ${text}\n${clip(order.productName, 60)} · ${money(order.totalAmount)}`;
    })),
  keyboard: [...orders.map(order => [ui.button(stateText({ ...order, hasGoods: order.hasDelivery })[0], `${order.orderCode} · ${label(order.productName, 26)}`, go(`view:${order.orderCode}`))]),
    ...(page || hasMore ? [[...(page ? [ui.button('back', 'Mới hơn', go(`orders:${page - 1}`))] : []), ...(hasMore ? [ui.button('next', 'Cũ hơn', go(`orders:${page + 1}`))] : [])]] : []),
    linkedRow(ui), homeRow(ui)] };
}

/** Orders of the linked Discord account. Read-only: goods and payment stay where the order was made. */
export function linkedOrdersView(ui, link, orders, page, hasMore, { websiteUrl } = {}) {
  if (!link) return { media: 'home', caption: lines(`${ui.e('globe')} <b>Xem đơn Discord và website tại đây</b>`,
    box(`${ui.e('discord')} Vào server Discord của shop, gõ lệnh <code>/telegram</code>`, `${ui.e('next')} Bấm nút bot gửi riêng cho bạn, rồi chọn Bắt đầu`),
    'Bạn chỉ cần làm một lần. Bot hiện mã đơn, tên gói, số tiền và trạng thái, không hiện tài khoản hay mật khẩu.'),
  keyboard: [...(websiteUrl ? [[ui.button('globe', 'Mở website', { url: websiteUrl })]] : []), [ui.button('back', 'Đơn của tôi', go('orders:0')), ...homeRow(ui)]] };
  return { media: 'home', caption: lines(`${ui.e('globe')} <b>Đơn Discord, website</b>${link.discordName ? ` · <code>${esc(link.discordName)}</code>` : ''}`, '',
    ...(orders.length ? orders.map(order => {
      const [icon, text] = stateText(order);
      return `${ui.e(icon)} <code>${esc(order.orderCode)}</code> · ${text}\n${clip(order.productName, 60)} · ${money(order.totalAmount)} · ${when(order.createdAt)}\n`;
    }) : [`Chưa có đơn nào${page ? ' ở trang này' : ''}.`])),
  keyboard: [...(page || hasMore ? [[...(page ? [ui.button('back', 'Mới hơn', go(`web:${page - 1}`))] : []), ...(hasMore ? [ui.button('next', 'Cũ hơn', go(`web:${page + 1}`))] : [])]] : []),
    ...(websiteUrl ? [[ui.button('globe', 'Mở đơn trên website', { url: new URL('/orders', websiteUrl).href }, 'primary')]] : []),
    [ui.button('cross', 'Ngắt nối', go('unweb')), ui.button('back', 'Đơn của tôi', go('orders:0'))], homeRow(ui)] };
}

const CTV_STATE = { LOST: () => 'đã hủy hoặc hoàn tiền', WAITING: row => `${money(row.amount)}, chờ hoàn thành`, HOLDING: row => `${money(row.amount)}, rút được từ ${when(row.readyAt)}`, READY: row => `${money(row.amount)}, đã được tính` };
const CTV_PAGE = 5, PAYOUT_STATE = { PENDING: 'chờ shop duyệt', PAID: 'đã chuyển', REJECTED: 'bị từ chối' };
/** A collaborator's own numbers. Withdrawing needs a bank account, which is only ever typed on the website. */
export function ctvView(ui, page, { index = 0, websiteUrl, shopUrl }) {
  const site = path => (websiteUrl ? new URL(path, websiteUrl).href : null);
  const last = Math.max(0, Math.ceil(page.orders.length / CTV_PAGE) - 1), at = Math.min(index, last), payout = page.payouts[0];
  return { media: 'home', caption: lines(`${ui.e('price')} <b>Hoa hồng CTV</b>`,
    box(`Rút được: <b>${money(Math.max(0, page.available))}</b>`, `Đang chờ: ${money(page.waiting)}`, `Đã nhận: ${money(page.paid)}`,
      page.requested > 0 && `Chờ shop duyệt: ${money(page.requested)}`, page.available < 0 && `Trừ vào kỳ sau: ${money(-page.available)}`),
    at === 0 && lines('Link của bạn, bấm để chép:', shopUrl && `<code>${esc(shopUrl)}</code>`, site('/') && `<code>${esc(site(`/products?ctv=${page.code}`))}</code>`, ''),
    ...(page.orders.length ? page.orders.slice(at * CTV_PAGE, (at + 1) * CTV_PAGE).map(row => `<code>${esc(row.orderCode)}</code> ${clip(row.productName, 40)}\n${CTV_STATE[row.state](row)}`)
      : ['Chưa có đơn nào từ link của bạn.']),
    at === 0 && payout && `\nLần rút gần nhất: ${money(payout.amount)}, ${PAYOUT_STATE[payout.status]}${payout.reason ? ` (${clip(payout.reason, 80)})` : ''}`),
  keyboard: [...(last ? [[...(at > 0 ? [ui.button('back', 'Mới hơn', go(`ctv:${at - 1}`))] : []), ...(at < last ? [ui.button('next', 'Cũ hơn', go(`ctv:${at + 1}`))] : [])]] : []),
    ...(site('/') ? [[ui.button('globe', 'Rút tiền trên website', { url: site('/account/ctv') }, 'primary')]] : []), homeRow(ui)] };
}
/** For everyone without the CTV role: how to get in. */
export const ctvJoinView = (ui, { linked, websiteUrl }) => ({ media: 'home', caption: lines(`${ui.e('price')} <b>Trang này dành cho CTV của shop</b>`,
  box(`${ui.e('receipt')} Chưa là CTV: điền form đăng ký trên website, cần họ tên, số điện thoại và Zalo`,
    linked ? `${ui.e('clock')} Đã gửi form: shop duyệt xong, trang hoa hồng sẽ mở tại đây`
      : `${ui.e('discord')} Đã là CTV: vào server Discord của shop, gõ <code>/telegram</code> để nối tài khoản`)),
keyboard: [...(websiteUrl ? [[ui.button('globe', 'Đăng ký làm CTV', { url: new URL('/ctv', websiteUrl).href }, 'success')]] : []), homeRow(ui)] });

/** Support is a chat with the bot in between: whatever the buyer writes after opening this goes to the shop. */
export const helpView = (ui, { canTalk, websiteUrl, groupUrl = null, hasGuides = false }) => ({ media: 'home', caption: lines(`${ui.e('support')} <b>${canTalk ? 'Shop nghe đây, bạn nhắn ngay tại chat này' : 'Cần shop giúp?'}</b>`,
  box(canTalk && `${ui.e('next')} Gõ câu hỏi, gửi ảnh hoặc file như chat bình thường`,
    `${ui.e('receipt')} Hỏi về đơn thì kèm mã <code>CN_…</code>`,
    `${ui.e('shield')} Gói bị lỗi: mở Đơn của tôi, chọn đơn, bấm “Báo lỗi, bảo hành”`,
    `${ui.e('price')} Đổi ý khi chưa giao: hoàn 50% hoặc đổi sang gói khác`,
    `${ui.e('alert')} Che mã và mật khẩu trước khi gửi ảnh`),
  canTalk ? `Bot thả ${ui.e('like')} là shop đã nhận tin. Shop trả lời ngay trong chat này.` : 'Mở website để liên hệ shop.'),
keyboard: [
  [ui.button('receipt', 'Đơn của tôi', go('orders:0'), 'primary'), ...(websiteUrl ? [ui.button('globe', 'Website', { url: websiteUrl })] : [])],
  ...guideRows(ui, hasGuides),
  [...(websiteUrl ? [ui.button('shield', 'Điều khoản', { url: new URL('/terms', websiteUrl).href })] : []), ...groupButton(ui, groupUrl)], homeRow(ui)].filter(row => row.length) });

export const guidesView = (ui, guides) => ({ media: 'home', caption: lines(`${ui.e('book')} <b>Hướng dẫn</b>`, '',
  guides.length ? 'Chọn bài bạn muốn xem nhé.' : 'Shop chưa có video hướng dẫn. Bạn cần giúp gì thì bấm Hỏi shop nhé.'),
keyboard: [...guides.map(guide => [ui.button('book', guide.title, go(`guide:${guide.slug}`))]),
  [ui.button('support', 'Hỏi shop', go('help')), ...homeRow(ui)]] });

export const guideView = (ui, guide) => ({ caption: lines(`${ui.e('book')} <b>${esc(guide.title)}</b>`, '', esc(guide.description),
  guide.slug === 'ma-du-phong' && `${ui.e('shield')} Mã chỉ gửi trong cuộc trò chuyện của đơn hàng, xong đơn thì tạo bộ mã mới.`),
keyboard: [[ui.button('cart', 'Xem gói đang bán', go('shop'), 'success')], [ui.button('support', 'Hỏi shop', go('help'))]] });

export const guideErrorView = ui => ({ text: `${ui.e('info')} Video này đang gặp lỗi. Bạn gõ /hotro để shop hướng dẫn trực tiếp nhé.` });
export const guideAlertView = (ui, guide) => ({ text: `${ui.e('alert')} Telegram không gửi được bài “${esc(guide.title)}”. Bạn gửi lại video kèm chú thích <code>/huongdan ${guide.slug}</code> nhé.` });

export const guideDeskView = (ui, guides, saved, note) => ({ text: lines(note && esc(note), `${ui.e('book')} <b>Hướng dẫn</b>`, '',
  ...guides.map(({ slug, title }) => `<code>${slug}</code> · ${esc(title)} · ${saved.has(slug) ? 'Đã có video' : 'Chưa có video'}`), '',
  'Gửi video kèm chú thích <code>/huongdan nitro</code> để thêm hoặc thay video.',
  'Gõ <code>/huongdan xoa nitro</code> để gỡ bài. Thay nitro bằng mã bài bạn chọn.') });

export const messageView = (ui, icon, title, text, action) => ({ media: 'home', caption: lines(`${ui.e(icon)} <b>${esc(title)}</b>`, '', esc(text)),
  keyboard: [...(action ? [[ui.button(action.icon, action.text, go(action.data), 'success')]] : []), [ui.button('support', 'Hỗ trợ', go('help')), ...homeRow(ui)]] });

export function goodsView(ui, delivery) {
  return { caption: lines(`${ui.e('party')} <b>Hàng của bạn đây!</b>`,
    box(`${ui.e('receipt')} <code>${esc(delivery.orderCode)}</code>`,
      `${ui.e('package')} <b>${clip(delivery.productName, 110)}</b>`,
      delivery.termLabel && `${ui.e('clock')} ${clip(delivery.termLabel, 80)}`,
      delivery.warrantyLabel && `${ui.e('shield')} ${clip(delivery.warrantyLabel, 150)}`),
    '<b>Bắt đầu sử dụng</b>', '1. Lưu file lại, đừng gửi cho người khác.', `2. ${clip(supplierPreparationText(delivery), 260)}`,
    '3. Kiểm tra gói và thời hạn trong ứng dụng ngay sau khi nhận.'),
  keyboard: [[ui.button('key', 'Hiện mã trong chat', go(`show:${delivery.orderCode}`), 'success')], [ui.button('support', 'Cần hỗ trợ', go('help'))]] };
}

export const goodsFile = delivery => Buffer.from(`\uFEFF${[
  'CENAR STORE', `Mã đơn: ${delivery.orderCode}`, `Sản phẩm: ${delivery.productName}`, ...(delivery.termLabel ? [`Thời hạn: ${delivery.termLabel}`] : []), ...(delivery.warrantyLabel ? [`Bảo hành: ${delivery.warrantyLabel}`] : []), '',
  ...delivery.items.flatMap((item, i) => [delivery.items.length > 1 ? `----- Gói ${i + 1}/${delivery.items.length} -----` : '----- Thông tin nhận hàng -----', item, '']),
].join('\r\n')}`, 'utf8');

export function codesView(ui, delivery) {
  const visible = delivery.items.join('').length;
  if (visible > 3000) return { text: `${ui.e('info')} Nội dung khá dài nên shop gửi trong file để không bị cắt. Bạn mở file đã nhận nhé.`,
    keyboard: [[ui.button('gift', 'Nhận lại file', go(`file:${delivery.orderCode}`), 'success')]] };
  // Telegram does not allow <code> inside a spoiler, so copying has its own buttons.
  const copy = delivery.items.map((item, i) => (item.length <= 256
    ? [ui.button('key', delivery.items.length > 1 ? `Sao chép gói ${i + 1}` : 'Sao chép', { copy_text: { text: item } }, 'primary')] : null)).filter(Boolean);
  return { text: lines(`${ui.e('key')} <b>${esc(delivery.orderCode)}</b>`, 'Chạm vào phần che để xem.', '',
    ...delivery.items.map(item => `<tg-spoiler>${raw(item)}</tg-spoiler>`)), keyboard: copy };
}
