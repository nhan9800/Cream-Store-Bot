// VND retail schedule shared by the catalog, legacy menus and Studio checkout.
// Only full Nitro qualifies. Ordinary accounts and Gift products are separate.
export const NITRO_DECOR_TIERS = [
  [66_000, 25_000],
  [79_000, 35_000],
  [92_000, 50_000],
  [105_000, 60_000],
  [111_000, 65_000],
  [118_000, 73_000],
  [131_000, 85_000],
  [136_000, 89_000],
  [141_000, 92_000],
  [146_000, 100_000],
  [189_000, 130_000],
];

const legacyPackages = new Map([
  [66_000, 25], [79_000, 35], [92_000, 50], [105_000, 60],
  [111_000, 70], [131_000, 79], [141_000, 88],
]);
const packageName = amount => 'Decor Discord (Acc Có Nitro) - Gói ' + amount + 'k';

export const NITRO_DECOR_PRODUCTS = NITRO_DECOR_TIERS.map(([original_price, price]) => {
  const legacy = legacyPackages.get(original_price);
  return {
    product_key: 'decor-nitro-' + original_price,
    name: packageName(price / 1000),
    // Match old rows by their previous name, preserving order links and catalog IDs.
    aliases: legacy ? [packageName(legacy)] : [],
    description: 'Decor và Nameplate cho tài khoản đã có Nitro. Gửi liên kết vật phẩm để shop đối chiếu giá. Đơn cần mã dự phòng Discord: chỉ gửi trong ticket riêng của đơn, xong đơn thì tạo bộ mã mới.',
    price, original_price, duration_months: 1, service_type: 'decor', emoji: 'icon_sparkle',
  };
});
