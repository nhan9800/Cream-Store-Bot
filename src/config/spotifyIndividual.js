export const SPOTIFY_NOTE = 'Nâng cấp ngay trên tài khoản Spotify của bạn, giữ nguyên playlist. Mỗi quốc gia có nhóm Family riêng. Nếu mất Premium trong 13 tháng, shop thêm lại, thường trong ngày.';
export const SPOTIFY_TICKET = 'Sau khi mua, bạn gửi email và quốc gia của tài khoản Spotify trong ticket riêng. Shop không cần mật khẩu.';
export const SPOTIFY_BACKUP = 'Shop có công cụ sao lưu playlist nếu bạn cần.';
export const SPOTIFY_NOTICE = 'Shop đã thử 50 tài khoản, 1–2 tài khoản bị mất Premium. Spotify yêu cầu thành viên Family sống cùng địa chỉ, nên vẫn có thể bị gỡ khỏi nhóm.';
export const SPOTIFY_SUPPORT = 'Đã mua Spotify trước đây? Đơn cũ vẫn được hỗ trợ. Gửi mã đơn trong ticket.';

export const SPOTIFY_PRODUCTS = [{
  product_key: 'spotify-premium-13-months',
  name: 'Spotify Premium 13 Tháng (Family riêng theo quốc gia)',
  description: SPOTIFY_NOTE,
  price: 380_000, ctv_price: null, duration_months: 13, service_type: 'spotify',
  emoji: 'brand_spotify', activation_method: 'OWN_ACCOUNT', warranty_policy: 'Full 13 tháng',
  original_price: 0, is_featured: 1, virtual_purchase_count: 0,
}];

// Orders retain the name and duration at purchase, but not the catalog key.
export function isSpotifyFamily13Months(order) {
  const [plan] = SPOTIFY_PRODUCTS;
  const name = String(order?.product_name ?? order?.productName ?? '').replace(/<a?:\w+:\d+>/g, '').trim();
  return Number(order?.duration_months ?? order?.durationMonths) === plan.duration_months
    && (order?.product_key === plan.product_key || name === plan.name);
}

export function isSpotifyIndividual(name) {
  return /\bspotify\b.*\bindividual\b/i.test(String(name || '').replace(/<a?:\w+:\d+>/g, ''));
}
