# Sổ hoàn tiền (refund ledger) — 2026-11-28

Mỗi lần shop đã chuyển khoản hoàn tiền cho khách sẽ có đúng một dòng trong bảng `order_refunds`. Bảng này là nguồn số liệu duy nhất khi tính doanh thu sau hoàn tiền.

## Quy trình cho quản lý

1. `/quanly-don ma_don:… hanh_dong:Ghi nhận yêu cầu hoàn tiền`: đơn chuyển sang `REFUND_PENDING`, giao hàng và hoàn thành tạm dừng.
2. `/hoantien tinh ma_don:… ly_do:… [phi_phan_tram] [khau_tru_khac]`: ra bảng tính và đoạn giải thích để gửi khách. Bước này chưa ghi nhận gì.
3. Chuyển khoản cho khách ở ngoài bot.
4. `/hoantien ghi-nhan ma_don:… so_tien_hoan:… [ly_do] [phi_phan_tram] [ma_giao_dich] [ghi_chu]`: đơn chuyển sang `REFUNDED` và một dòng được ghi vào sổ. Hai việc này chạy trong cùng một transaction.
5. `/hoantien tra-cuu ma_don:…` để xem lại; `/hoantien thong-ke thoi_gian:…` để xem tổng hợp.

Lựa chọn `Xác nhận đã hoàn tiền bên ngoài bot` trong `/quanly-don` vẫn dùng được. Khi đó sổ ghi lý do `OTHER`, không tính phí, và toàn bộ phần chênh nằm ở mục khấu trừ khác. Hồ sơ hoàn tiền Gemini (`order_refund_cases`) dùng bảng tính khách đã đồng ý, với source `GEMINI_CASE`.

## Công thức

Số hoàn = Số đã trả − Tiền thời gian đã dùng − Phí % − Khấu trừ khác.

- **Tiền thời gian đã dùng** = số đã trả × (thời gian từ lúc giao đến lúc khách yêu cầu hoàn) / (tổng thời hạn gói).
  - Đơn chưa giao: không trừ khoản này.
  - Đơn không có `expiry_at`: lấy số ngày của gói, hoặc số tháng × 30 ngày.
- **Phí %**: quản lý tự chỉnh trong khoảng 0–50%. Nếu bỏ trống thì dùng mức mặc định theo lý do.
- Mọi khoản trừ đều làm tròn xuống đến đồng. Tổng các khoản trừ không bao giờ vượt quá số đã trả.
- Trong sổ, `other_deduction` là phần chênh giữa công thức và số thực chuyển. Số âm nghĩa là shop hỗ trợ thêm cho khách.

| Mã | Lý do | Phí mặc định |
|---|---|---|
| `CHANGE_OF_MIND` | Khách đổi ý, đơn chưa giao hoặc đã giao | 50% |
| `SOURCE_COST_SPENT` | Shop đã mua nguồn, nhà cung cấp không hoàn | 40% |
| `PROVIDER_CHANGE` | Nhà cung cấp đổi chính sách hoặc ngừng dịch vụ | 30% |
| `SHOP_FAULT` | Lỗi từ shop | 0% |
| `OTHER` | Lý do khác (bắt buộc có ghi chú) | 40% |

Mỗi lý do kèm một đoạn giải thích cho khách (`REFUND_REASONS[*].explanation` trong `src/services/refundLedgerService.js`). Trần 50% khớp với chính sách hủy đơn ngày 22/11 (đơn mới hoặc đang xử lý được hoàn tối đa 50%).

## Doanh thu

- **Doanh thu gộp**: tổng `amount_paid` của các đơn `PAID` chưa bị hủy, tính theo ngày tạo đơn.
- **Đã hoàn**: tổng `refund_amount` của các dòng sổ còn hiệu lực, tính theo **ngày hoàn tiền**. Nhờ vậy số liệu của tháng đã chốt không bị thay đổi.
- **Doanh thu thực nhận** = gộp − đã hoàn. Phần shop giữ lại từ các đơn hoàn vẫn được tính vào doanh thu.
- Các chỗ dùng chung công thức này: `/thongke`, `/hoantien thong-ke`, `GET /api/bot/admin/stats` (`revenue` là số thực nhận; thêm `grossRevenue`, `refundedTotal`, `refundCount`, `retainedFromRefunds`), `GET /api/bot/admin/revenue-chart` (theo ngày gồm `gross`, `refunded`, `total`), `GET /api/bot/stats` và bảng điều khiển của guild.

## Tra cứu và đối soát

- `GET /api/bot/admin/refunds?from&to&q&reason&needsReview=1&includeVoided=1&limit&offset`: trả về danh sách, tổng hợp, doanh thu và danh mục lý do.
- `GET /api/bot/admin/refunds/:code`: thông tin đơn, dòng sổ còn hiệu lực, các dòng đã hủy và toàn bộ lịch sử trạng thái.
- `PUT /api/bot/admin/orders/:code/status` với `REFUNDED` bị từ chối (409). Ghi nhận hoàn tiền phải qua `/hoantien ghi-nhan` để luôn có số tiền và lý do.
- Mở lại một đơn đã hoàn qua `/quanly-don` sẽ đánh dấu dòng sổ là đã hủy (`voided_at`). Dòng sổ không bao giờ bị xóa.
- Khi khởi động, bot tự bổ sung các đơn `REFUNDED` cũ chưa có trong sổ:
  - Số tiền lấy từ lịch sử trạng thái của đơn.
  - Nếu lịch sử không ghi số tiền: tạm tính là hoàn toàn bộ, đặt `needs_review=1` và chờ đối soát.
- Sổ không lưu thông tin ngân hàng của khách. Thông tin này chỉ nằm trong hồ sơ Gemini đã được mã hóa.

## Hồ sơ hoàn tiền và QR chuyển khoản (mọi sản phẩm)

1. **Mở hồ sơ.** Quản lý chạy `/hoantien mo-ho-so ma_don ly_do [phi_phan_tram] [khau_tru_khac]`. Lệnh này:
   - chuyển đơn sang `REFUND_PENDING`;
   - tạo `order_refund_cases` với `kind='STANDARD'`;
   - gửi thẻ hồ sơ vào ticket riêng của khách. Nếu tính lại trước khi khách xác nhận, bot sửa đúng thẻ đó và không tag lại khách.
   - Đơn mua trên Telegram: bảng tính vào thẳng chat của khách với bot, bước 2 và 3 cũng làm trong chat đó. Xem [Refunds](telegram-shop.md#refunds).
2. **Khách nhập tài khoản.** Khách bấm **Xác nhận & nhập tài khoản** và điền ngân hàng, STK và tên chủ tài khoản.
   - Bot từ chối: ngân hàng không nhận ra hoặc mơ hồ, dãy số giống số thẻ, và tên có ký tự không phải chữ.
   - Dữ liệu khách nhập được lưu dạng nháp mã hóa (`draft_bank_encrypted`), hết hạn sau 30 phút.
3. **Khách xem trước.** Panel riêng tư hiển thị tên ngân hàng đầy đủ, STK chia nhóm 4 số, tên đã chuẩn hóa không dấu, số tiền, và đúng mã QR mà shop sẽ quét. Khách bấm **Đúng thông tin** thì mới chấp nhận bảng tính và lưu `bank_encrypted` (`READY_TO_PAY`). Bấm **Sửa lại** sẽ mở lại form.
4. **Shop chuyển tiền.** Lấy QR bằng `/hoantien qr ma_don` (chỉ bạn thấy) hoặc ở website admin → Hoàn tiền → **Mở QR chuyển** (chỉ admin). Chuyển xong, chạy `/hoantien ghi-nhan` với đúng số tiền của bảng tính khách đã chấp nhận.

Mọi QR đều tạo bằng `buildVerifiedRefundVietQR`:
- Payload theo chuẩn NAPAS VietQR (dynamic QR, GUID `A000000727`, dịch vụ `QRIBFTTA`, tiền tệ 704, nội dung `HOAN CNxxxxxx`).
- Payload được đọc ngược lại để kiểm tra CRC-16/CCITT, BIN, STK và số tiền trước khi render.
- Ảnh QR được render cục bộ bằng `qrcode`; không gửi thông tin ngân hàng ra dịch vụ ngoài.

## Chào lại mức hoàn và chi phí khác có tên (2026-11-28)

- **Chi phí khác có tên.** Các lệnh `tinh`, `mo-ho-so` và `chao-lai` nhận tối đa 3 khoản `chi_phi_N_ten` + `chi_phi_N_tien`, ví dụ "Phí chuyển khoản liên ngân hàng" 5.000đ.
  - Khách thấy dòng **Chi phí khác** kèm từng khoản bên dưới.
  - Nếu dùng thêm `khau_tru_khac` không có tên, số này được liệt kê thành dòng "Khấu trừ khác".
  - Tổng các khoản trừ vẫn không vượt quá số đã trả. Danh sách khoản lưu trong `quote_json.otherItems` và trong bảng tính của dòng sổ.
- **Chào lại sau khi khách đã nhập STK:** `/hoantien chao-lai ma_don ly_do_dieu_chinh xac_nhan:"shop CHƯA chuyển tiền" [ly_do] [phi_phan_tram] [khau_tru_khac] [chi_phi_N_*]`.
  - Chỉ dùng khi shop **chưa chuyển tiền** theo mức cũ. Nếu đã chuyển, ghi nhận bằng `ghi-nhan`.
  - Lý do điều chỉnh (5–300 ký tự) hiển thị cho khách.
  - Bỏ trống lý do/phí thì giữ như bảng trước.
  - Bảng tính đã chấp nhận chuyển sang `WITHDRAWN` trong `order_refund_quote_history`. STK đã lưu bị xóa, hồ sơ quay về `AWAITING_DETAILS` với revision mới, kèm `quote.reoffer` (mức cũ, revision cũ, lý do, người chào lại).
  - Ticket: bot gửi thẻ mới và tag khách. Thẻ cũ bị tắt nút và đổi thành "đã được thay thế". Khách xem trước và xác nhận lại từ đầu; nút của bảng cũ bị từ chối vì sai revision.
  - Staff log: `ORDER_REFUND_REOFFERED` (mức cũ → mức mới, lý do).
