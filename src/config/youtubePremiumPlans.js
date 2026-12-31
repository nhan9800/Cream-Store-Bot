// Keep plan identity independent of duration. Legacy continuous SKUs belong to past orders.
export const YOUTUBE_TIERS = [
  {
    key: 'standard', label: 'Loại 1 · Tiết kiệm', en: 'Type 1 · Standard',
    note: 'Chỉ dành cho tài khoản chưa từng xử lý lỗi giới hạn đổi nhóm Family 12 tháng.',
    noteEn: 'Only for accounts that have never received help with the 12-month family group switch restriction.',
    support: 'Chưa từng xử lý lỗi đổi nhóm 12 tháng',
    warranty: 'Hỗ trợ theo điều khoản YouTube Family',
    prices: { 3: 100_000, 6: 200_000, 12: 390_000 },
  },
  {
    key: 'priority', label: 'Loại 2 · Ưu tiên', en: 'Type 2 · Priority',
    note: 'Muốn đỡ mất thời gian khi gặp sự cố? Shop hỗ trợ xử lý lỗi đổi nhóm 12 tháng. Nếu bạn bị mất quyền Family, shop tiếp nhận ngay và hỗ trợ thêm lại trong ngày.',
    noteEn: 'Includes help with the 12-month switch restriction. If you lose Family access, we respond promptly and help you rejoin the same day.',
    support: 'Hỗ trợ lỗi 12 tháng và thêm lại trong ngày',
    warranty: 'Hỗ trợ thêm lại trong ngày nếu bị mất quyền Family',
    prices: { 3: 190_000, 6: 350_000, 12: 740_000 },
  },
  {
    // Owner prices and rules of 2026-12-28. The Family stays the same; the retired line changed it every month.
    key: 'renewal', label: 'Loại 3 · Family gia hạn', en: 'Type 3 · Family renewal',
    note: 'Chỉ cần gửi Gmail sau khi mua. Shop thêm vào Family trong 24 giờ, nhanh nhất vài tiếng. Gmail phải chưa từng vào nhóm gia đình nào, trừ nhóm của shop.',
    noteEn: 'Just send your Gmail after paying. We add it to the family within 24 hours. The Gmail must never have joined a family group other than ours.',
    monthly: 'Gói 1 tháng: khi hết hạn, bạn gia hạn trong vòng 3 ngày. Shop gia hạn ngay trên Family cũ, không cần rời nhóm rồi vào lại. Quá 3 ngày chưa gia hạn, shop sẽ xóa Gmail khỏi nhóm.',
    monthlyEn: '1-month plan: renew within 3 days after it ends and you stay in the same family. After 3 days without renewal, we remove the Gmail from the group.',
    support: 'Gmail chưa từng vào nhóm gia đình khác',
    warranty: 'Hỗ trợ fix Family đầy đủ trong thời hạn gói',
    prices: { 1: 35_000, 3: 130_000, 6: 250_000, 12: 390_000 },
  },
];

export const YOUTUBE_FAMILY_NOTE = 'Google yêu cầu các thành viên sống cùng địa chỉ với người quản lý và giới hạn việc đổi nhóm trong 12 tháng. Nếu chưa rõ tài khoản có đủ điều kiện, hãy hỏi shop trước khi mua.';

export const YOUTUBE_PRODUCTS = YOUTUBE_TIERS.flatMap(tier => Object.entries(tier.prices).map(([term, price]) => {
  const months = Number(term);
  return {
    product_key: `youtube-premium-${tier.key}-${months}-month${months > 1 ? 's' : ''}`,
    name: `YouTube Premium ${months} Tháng (${tier.label})`,
    description: [tier.note, months === 1 && tier.monthly, YOUTUBE_FAMILY_NOTE].filter(Boolean).join(' '),
    warranty_policy: tier.warranty,
    price,
    ctv_price: price,
    original_price: 0,
    duration_months: months,
    service_type: 'STREAMING',
    emoji: 'brand_youtube',
  };
}));

export const YOUTUBE_KEYS = YOUTUBE_PRODUCTS.map(product => product.product_key);
export function youtubeTier(key) {
  return YOUTUBE_KEYS.includes(key)
    ? YOUTUBE_TIERS.find(tier => key.startsWith(`youtube-premium-${tier.key}-`))
    : undefined;
}
