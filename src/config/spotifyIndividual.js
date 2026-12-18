// Reuse catalog keys for existing menus. Orders retain the product name recorded at purchase.
export const SPOTIFY_NOTE = 'Nâng cấp trực tiếp trên tài khoản chính chủ. Bạn giữ nguyên playlist, không cần sao lưu hay đổi nhóm. Shop gia hạn định kỳ trong thời gian đã mua.';
export const SPOTIFY_PRODUCTS = [
  [6, 350_000, 300_000],
  [12, 500_000, 450_000],
].map(([months, price, ctv_price]) => ({
  product_key: 'spotify-premium-' + months + '-months',
  name: 'Spotify Premium Individual ' + months + ' Tháng',
  aliases: ['Spotify Premium ' + months + ' Tháng'],
  description: SPOTIFY_NOTE + ' Gói cá nhân không phụ thuộc nhóm Family nên hạn chế gián đoạn do thay đổi thành viên.',
  price, ctv_price, duration_months: months, service_type: 'spotify',
  emoji: 'brand_spotify', activation_method: 'OWN_ACCOUNT',
  original_price: 0, is_featured: 1, virtual_purchase_count: 0,
}));

export function isSpotifyIndividual(name) {
  return /\bspotify\b.*\bindividual\b/i.test(String(name || '').replace(/<a?:\w+:\d+>/g, ''));
}
