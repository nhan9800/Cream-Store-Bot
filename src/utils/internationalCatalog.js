import { config } from '../config.js';
import { GEMINI_PRO_CDK_DESCRIPTION, GEMINI_PRO_CDK_DESCRIPTION_EN, GEMINI_PRO_CDK_WARRANTY, GEMINI_PRO_CDK_WARRANTY_EN } from '../config/geminiProCdk202611.js';
import { translateGeminiAntigravityDescription } from '../config/geminiProAntigravity202611.js';
import { SPOTIFY_PRODUCTS } from '../config/spotifyIndividual.js';

const spotifyNoteEn = term => `Upgrade your own Spotify account and keep your playlists. Each country has its own Family group. If you lose Premium during ${term}, the shop will add you back, usually the same day.`;
export const SPOTIFY_EN = {
  note: spotifyNoteEn('your plan'),
  ticket: 'After purchase, send your Spotify account email and country in a private ticket. The shop does not need your password.',
  backup: 'The shop has a playlist backup tool if you need it.',
  notice: 'Of the 50 accounts the shop tested, 1–2 lost Premium. Spotify requires Family members to live at the same address, so you may still be removed from the group.',
  support: 'Bought Spotify before? We still support existing orders. Send your order number in a ticket.',
};

const GROUP_COPY = Object.freeze({
  nitro: ['Discord Nitro', 'Login packages for 1 and 2 months, and a single 12-month activation on your own account.'],
  server_boost: ['Discord Server Boost', 'Level 2–3 upgrades with the exact duration shown for each package.'],
  decor_nitro: ['Discord Profile Decor · Nitro Accounts', 'Profile decorations for accounts that already have Nitro.'],
  decor_no_nitro: ['Discord Profile Decor · Non-Nitro Accounts', 'Packages designed for accounts without an active Nitro subscription.'],
  decor_gift: ['Discord Profile Decor · Gift & Combo', 'Delivered as a gift or combo without requesting your password.'],
  chatgpt: ['ChatGPT Plus & Pro', 'Four one-month subscriptions on your own account. Check the warranty terms for each plan.'],
  gemini: ['Gemini & Google One', 'Both plans are activated directly on your own Google account. No Google Family group required.'],
  claude: ['Claude Pro', 'One month on your own account, with one month of subscription warranty. Locked accounts are excluded.'],
  adobe: ['Adobe Creative Cloud', 'All Apps, trial duration and device limits are shown per package.'],
  creative_tools: ['CapCut Pro & Microsoft 365', 'Video, productivity and cloud storage tools.'],
  spotify: ['Spotify Premium', SPOTIFY_EN.note],
  streaming: ['YouTube Premium & Entertainment', 'Renewal cycles and account requirements are shown for every plan.'],
  gearup: ['GearUP Booster', 'Connection optimization packages for 3–12 months.'],
  exitlag: ['ExitLag', 'Full warranty throughout the selected term.'],
  locket: ['Locket Gold', 'Long-term premium plans for Locket.'],
  services: ['Bots, Websites & Discord Setup', 'Custom projects are scoped before a final quotation is issued.'],
  other: ['Other Digital Services', 'Currently available products outside the main catalog groups.'],
});

export function translateCatalogGroup(group) {
  const copy = GROUP_COPY[group.key];
  return copy ? { ...group, title: copy[0], note: copy[1] } : group;
}

export function translateProductName(value) {
  return String(value || '')
    .replace(/Family riêng theo quốc gia/gi, 'Separate Family group for each country')
    .replace(/BH Kích Hoạt/gi, 'Activation Warranty')
    .replace(/<a?:[A-Za-z0-9_]+:\d+>/g, '')
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '')
    .replace(/Gia\s*Hạn\s*Đều/gi, 'Continuous Renewal')
    .replace(/Gia\s*Hạn\s*1\s*Tháng\s*\/\s*Lần/gi, 'Monthly Renewal')
    .replace(/Gia\s*hạn/gi, 'Renewal')
    .replace(/Tài\s*khoản\s*có\s*Nitro/gi, 'Account with Nitro')
    .replace(/Tài\s*khoản\s*chưa\s*có\s*Nitro/gi, 'Account without Nitro')
    .replace(/Acc\s*có\s*Nitro/gi, 'Account with Nitro')
    .replace(/Acc\s*không\s*Nitro/gi, 'Account without Nitro')
    .replace(/Chính\s*chủ/gi, 'Personal Account')
    .replace(/Cấp\s*Tài\s*Khoản/gi, 'Account Included')
    .replace(/Cấp\s*Acc/gi, 'Account Included')
    .replace(/Không\s*BH\s*Acc/gi, 'No Account Warranty')
    .replace(/BH\s*Gói/gi, 'Subscription Warranty')
    .replace(/BH\s*(\d+)\s*Ngày/gi, (_, count) => `${count} Days of Warranty`)
    .replace(/BH\s*(\d+)\s*Giờ/gi, (_, count) => `${count} Hours of Warranty`)
    .replace(/Trừ Khóa Acc/gi, 'Locked Accounts Excluded')
    .replace(/Full\s*BH/gi, 'Full Warranty')
    .replace(/Không\s*BH/gi, 'No Warranty')
    .replace(/bảo\s*hành/gi, 'Warranty')
    .replace(/Thiết\s*Bị/gi, 'Devices')
    .replace(/Dạng\s*Gift/gi, 'Gift')
    .replace(/Gói\s*(\d+)k/gi, (_, amount) => `$${(Number(amount) * 1000 / Math.max(1, config.storeVndPerUsd)).toFixed(2)} Tier`)
    .replace(/Gói/gi, 'Package')
    .replace(/Tuỳ\s*Chỉnh\s*Tính\s*Năng/gi, 'Custom Features')
    .replace(/Mọi\s*Giao\s*Diện/gi, 'Any Design')
    .replace(/Phí\s*Duy\s*Trì\s*Bot/gi, 'Bot Maintenance')
    .replace(/Dùng\s*chung/gi, 'Shared')
    .replace(/Trọn\s*gói/gi, 'Full Package')
    .replace(/(\d+)\s*tháng/gi, (_, count) => `${count} Month${count === '1' ? '' : 's'}`)
    .replace(/(\d+)\s*năm/gi, (_, count) => `${count} Year${count === '1' ? '' : 's'}`)
    .replace(/(\d+)\s*ngày/gi, (_, count) => `${count} Day${count === '1' ? '' : 's'}`)
    .replace(/\s+/g, ' ')
    .trim();
}

export function translateProductWarranty(value) {
  if (value === GEMINI_PRO_CDK_WARRANTY) return GEMINI_PRO_CDK_WARRANTY_EN;
  return String(value || '')
    .replace(/Full (\d+) tháng · không bảo hành nếu tài khoản bị khóa/gi, 'Full $1-month subscription warranty; locked accounts are excluded')
    .replace(/Bảo hành theo điều khoản CDK iOS · không bảo đảm kích hoạt 100%/gi, 'Coverage follows the iOS CDK terms; activation is not guaranteed 100%')
    .replace(/^Full (\d+) tháng$/gi, 'Full $1-month coverage')
    .replace(/^Full (\d+) ngày$/gi, 'Full $1-day coverage')
    .replace(/^Bảo hành (\d+) giờ$/gi, '$1 hours of warranty')
    .replace(/^Bảo hành (\d+) ngày$/gi, '$1 days of warranty')
    .replace(/Bảo hành gói 1 tháng · không bảo hành tài khoản/gi, 'Subscription coverage for 1 month; the account is excluded')
    .replace(/Không bảo hành \(KBH\) · không cam kết tài khoản duy trì đủ tháng/gi, 'No warranty; a full month of account access is not guaranteed')
    .replace(/Bảo hành 2 ngày · thời hạn gói danh nghĩa 1 tháng, không cam kết tài khoản duy trì đủ tháng/gi, '2 days of warranty; nominal subscription period is 1 month, with no guarantee of a full month of account access')
    .replace(/Xác nhận phạm vi bảo hành với shop trước khi mua/gi, 'Confirm warranty coverage with the shop before buying');
}

export function translateProductDescription(value) {
  const spotify = SPOTIFY_PRODUCTS.find(plan => plan.description === value);
  if (spotify) return spotifyNoteEn(`the ${spotify.duration_months} months`);
  if (value === GEMINI_PRO_CDK_DESCRIPTION) return GEMINI_PRO_CDK_DESCRIPTION_EN;
  const geminiAntigravityEn = translateGeminiAntigravityDescription(value);
  if (geminiAntigravityEn) return geminiAntigravityEn;
  return String(value || '')
    .replace(/Claude Pro x5 trên tài khoản chính chủ của khách trong 1 tháng, bảo hành 7 ngày\./g, 'Claude Pro x5 on your own account for 1 month, with 7 days of warranty.')
    .replace(/Thanh toán ban đầu ([\d.]+)đ; shop giữ lại phần API (\d+) USD và hoàn lại cho khách ([\d.]+)đ, chi phí sau hoàn là ([\d.]+)đ\./g,
      'Initial payment: $1 VND; the shop retains the $2 USD API allocation and refunds $3 VND to the customer. Net cost after refund: $4 VND.')
    .replace(/Phần API (\d+) USD thuộc shop, không nằm trong quyền lợi khách nhận\./g, 'The $1 USD API allocation belongs to the shop and is excluded from customer benefits.')
    .replace(/Cenar cấp tài khoản ChatGPT Plus UPI Pay với thời hạn gói danh nghĩa 1 tháng, bảo hành 12 giờ\./g, 'Cenar supplies a ChatGPT Plus UPI Pay account with a nominal 1-month subscription and 12 hours of warranty.')
    .replace(/Theo ghi nhận của shop, đa số tài khoản dùng được từ 2 tuần trở lên; đây là ghi nhận thực tế, phạm vi bảo hành vẫn là 12 giờ\./g, 'The shop reports that most accounts last 2 weeks or longer; this is shop-reported experience, and warranty coverage remains 12 hours.')
    .replace(/<a?:[A-Za-z0-9_]+:\d+>/g, '')
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '')
    .replace(/Gửi liên kết vật phẩm để shop đối chiếu giá/gi, 'Send the item link so the shop can confirm the price')
    .replace(/Đơn cần mã dự phòng Discord: chỉ gửi trong ticket riêng của đơn, xong đơn thì tạo bộ mã mới/gi, 'This order needs Discord backup codes: send them only in the private ticket of your order, then create new codes once it is done')
    .replace(/Vui lòng gửi tài khoản, mật khẩu và 4-5 mã dự phòng khi mua/gi, 'Please provide the account credentials and 4–5 backup codes after ordering')
    .replace(/Vui lòng gửi tài khoản, mật khẩu và 4-5 mã dự phòng/gi, 'Please provide the account credentials and 4–5 backup codes')
    .replace(/Đăng nhập gia hạn/gi, 'Login-based renewal')
    .replace(/Gia hạn 2 tháng 1 lần/gi, 'Renewed once every 2 months')
    .replace(/Dành cho khách hàng cũ đã từng mua/gi, 'Available to returning customers who previously purchased')
    .replace(/Dành cho tài khoản chưa từng sử dụng Nitro và đã tạo trên 1 tháng/gi, 'For accounts older than 1 month that have never used Nitro')
    .replace(/Nâng cấp/gi, 'Upgrade')
    .replace(/Giao hàng nhanh chóng/gi, 'Fast delivery')
    .replace(/Trang trí hồ sơ/gi, 'Profile decoration')
    .replace(/tài khoản ĐÃ CÓ Nitro/gi, 'an account with active Nitro')
    .replace(/tài khoản CHƯA CÓ Nitro/gi, 'an account without active Nitro')
    .replace(/bấm nhận ngay/gi, 'instant claim')
    .replace(/Tiết kiệm tối đa/gi, 'Best-value option')
    .replace(/bảo hành trọn gói/gi, 'full warranty coverage')
    .replace(/bảo hành toàn diện/gi, 'full warranty coverage')
    .replace(/không đi kèm chính sách bảo hành/gi, 'without warranty coverage')
    .replace(/trong (\d+) tháng/gi, (_, count) => `for ${count} month${count === '1' ? '' : 's'}`)
    .replace(/trong (\d+) ngày/gi, (_, count) => `for ${count} day${count === '1' ? '' : 's'}`)
    .replace(/(\d+) thiết bị/gi, (_, count) => `${count} device${count === '1' ? '' : 's'}`)
    .replace(/đăng ký sử dụng/gi, 'subscription')
    .replace(/hỗ trợ/gi, 'support')
    .replace(/sử dụng/gi, 'usage')
    .replace(/đầy đủ/gi, 'complete')
    .replace(/đã kích hoạt sẵn/gi, 'pre-activated')
    .replace(/được cấp sẵn/gi, 'provided ready to use')
    .replace(/\s+/g, ' ')
    .trim();
}

export function formatInternationalPrice(value, { includeSource = false } = {}) {
  const amount = Number(value || 0);
  if (!Number.isFinite(amount) || amount <= 0) return 'Contact for quote';
  if (config.storePriceSourceCurrency === 'VND') {
    const usd = amount / Math.max(1, Number(config.storeVndPerUsd) || 1);
    const display = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2 }).format(usd);
    return includeSource ? `${display} · ${new Intl.NumberFormat('vi-VN').format(amount)} VND` : display;
  }
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: config.storeCurrency || 'USD' }).format(amount);
}

export function internationalizeProduct(product) {
  if (!product) return product;
  return {
    ...product,
    display_name: translateProductName(product.name),
    display_description: translateProductDescription(product.description),
    display_price: formatInternationalPrice(product.price),
    display_currency: config.storeCurrency || 'USD',
    source_price: Number(product.price || 0),
    source_currency: config.storePriceSourceCurrency,
  };
}
