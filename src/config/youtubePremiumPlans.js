// Keep plan identity independent of duration. Legacy continuous SKUs belong to past orders.
export const YOUTUBE_TIERS = [
  {
    key: 'standard', label: 'Loại 1 · Tiết kiệm', en: 'Type 1 · Standard',
    note: 'Chỉ dành cho tài khoản chưa từng xử lý lỗi giới hạn đổi nhóm Family 12 tháng.',
    noteEn: 'Only for accounts that have never received help with the 12-month family group switch restriction.',
    support: 'Chưa từng xử lý lỗi đổi nhóm 12 tháng',
    prices: [100_000, 200_000, 390_000],
  },
  {
    key: 'priority', label: 'Loại 2 · Ưu tiên', en: 'Type 2 · Priority',
    note: 'Muốn đỡ mất thời gian khi gặp sự cố? Shop hỗ trợ xử lý lỗi đổi nhóm 12 tháng. Nếu bạn bị mất quyền Family, shop tiếp nhận ngay và hỗ trợ thêm lại trong ngày.',
    noteEn: 'Includes help with the 12-month switch restriction. If you lose Family access, we respond promptly and help you rejoin the same day.',
    support: 'Hỗ trợ lỗi 12 tháng và thêm lại trong ngày',
    prices: [190_000, 380_000, 600_000],
  },
];

export const YOUTUBE_FAMILY_NOTE = 'Google yêu cầu các thành viên sống cùng địa chỉ với người quản lý và giới hạn việc đổi nhóm trong 12 tháng. Nếu chưa rõ tài khoản có đủ điều kiện, hãy hỏi shop trước khi mua.';

export const YOUTUBE_PRODUCTS = YOUTUBE_TIERS.flatMap(tier => [3, 6, 12].map((months, index) => ({
  product_key: `youtube-premium-${tier.key}-${months}-months`,
  name: `YouTube Premium ${months} Tháng (${tier.label})`,
  description: tier.note + ' ' + YOUTUBE_FAMILY_NOTE,
  warranty_policy: tier.key === 'priority' ? 'Hỗ trợ thêm lại trong ngày nếu bị mất quyền Family' : 'Hỗ trợ theo điều khoản YouTube Family',
  price: tier.prices[index],
  ctv_price: tier.prices[index],
  original_price: 0,
  duration_months: months,
  service_type: 'STREAMING',
  emoji: 'brand_youtube',
})));

export const YOUTUBE_KEYS = YOUTUBE_PRODUCTS.map(product => product.product_key);
export function youtubeTier(key) {
  return YOUTUBE_KEYS.includes(key)
    ? YOUTUBE_TIERS.find(tier => key.startsWith(`youtube-premium-${tier.key}-`))
    : undefined;
}
