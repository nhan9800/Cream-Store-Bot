const spotifyNote = term => `Nâng cấp ngay trên tài khoản Spotify của bạn, giữ nguyên playlist. Mỗi quốc gia có nhóm Family riêng. Nếu mất Premium trong ${term}, shop thêm lại, thường trong ngày.`;
export const SPOTIFY_NOTE = spotifyNote('thời hạn gói');
export const SPOTIFY_TICKET = 'Sau khi mua, bạn gửi email và quốc gia của tài khoản Spotify trong ticket riêng. Shop không cần mật khẩu.';
export const SPOTIFY_BACKUP = 'Shop có công cụ sao lưu playlist nếu bạn cần.';
export const SPOTIFY_NOTICE = 'Shop đã thử 50 tài khoản, 1–2 tài khoản bị mất Premium. Spotify yêu cầu thành viên Family sống cùng địa chỉ, nên vẫn có thể bị gỡ khỏi nhóm.';
export const SPOTIFY_SUPPORT = 'Đã mua Spotify trước đây? Đơn cũ vẫn được hỗ trợ. Gửi mã đơn trong ticket.';

// One pack sold in two lengths: only the price, the term and the featured slot differ.
// `spotify-premium-6-months` belongs to a retired pack whose row still holds its old
// partner price, so the 2026-12-31 pack has its own key.
const spotifyPlan = (product_key, months, price, featured) => ({
  product_key,
  name: `Spotify Premium ${months} Tháng (Family riêng theo quốc gia)`,
  description: spotifyNote(`${months} tháng`),
  price, ctv_price: null, duration_months: months, service_type: 'spotify',
  emoji: 'brand_spotify', activation_method: 'OWN_ACCOUNT', warranty_policy: `Full ${months} tháng`,
  original_price: 0, is_featured: featured, virtual_purchase_count: 0,
});

export const SPOTIFY_PRODUCTS = [
  spotifyPlan('spotify-premium-family-6-months', 6, 270_000, 0),
  spotifyPlan('spotify-premium-13-months', 13, 380_000, 1),
];
export const SPOTIFY_KEYS = SPOTIFY_PRODUCTS.map(plan => plan.product_key);

// Orders retain the name and duration at purchase, but not the catalog key.
export function isSpotifyFamilyPlan(order) {
  const name = String(order?.product_name ?? order?.productName ?? '').replace(/<a?:\w+:\d+>/g, '').trim();
  const months = Number(order?.duration_months ?? order?.durationMonths);
  return SPOTIFY_PRODUCTS.some(plan => months === plan.duration_months
    && (order?.product_key === plan.product_key || name === plan.name));
}

export function isSpotifyIndividual(name) {
  return /\bspotify\b.*\bindividual\b/i.test(String(name || '').replace(/<a?:\w+:\d+>/g, ''));
}
