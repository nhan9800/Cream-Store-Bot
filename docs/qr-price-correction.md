# Sửa số tiền và QR của đơn chưa thanh toán

Ví dụ đơn thường nhập nhầm99.000đ, giá cần thu70.000đ:

```
/qr ma_don:CN_123456 so_tien:70k
```

Hoặc `so_tien:70000` / `so_tien:70.000`. Trong ticket có thể bỏ mã đơn để lấy đơn gần nhất. Mặc định dùng PayOS; `provider:vietqr` tạo QR chuyển khoản và vẫn cần shop xác nhận tiền thực nhận.

**Không bật `xac_nhan_tay` khi chỉ sửa giá.** Tùy chọn đó ghi nhận shop đã thực nhận tiền; `so_tien` khi xác nhận tay là số tiền nhận, không phải sửa giá. Không gộp đổi giá/xác nhận tay với `dong_bo_payos`.

## Cơ chế

- Manager được kiểm tra quyền tại thời điểm chạy; đơn phải thuộc guild hiện tại, PENDING_PAYMENT/UNPAID, chưa có tiền/chứng từ/giao hàng. Đơn PAID, miễn phí, dừng xử lý, refund, AutoBuy và Booking không được đổi giá qua lệnh này.
- PayOS: GET kiểm tra đúng mã/link/số tiền cũ, zero tiền thực nhận và không có transaction; chỉ hủy PENDING. GET sau hủy phải xác nhận CANCELLED/EXPIRED và vẫn zero tiền. Không coi timeout, dữ liệu thiếu, lỗi API hoặc không tìm thấy hóa đơn là bằng chứng đã hủy. Nếu hóa đơn chưa được tạo và PayOS không tìm thấy, tạo/khôi phục QR theo giá đang lưu rồi chạy sửa giá; không tự đoán trạng thái từ lỗi.
- Sau xác minh: transaction SQLite kiểm tra lại snapshot và chứng từ, lưu giá mới + lịch sử manager/giá cũ–mới, cấp provider orderCode mới, xóa dữ liệu link/QR cũ. Mã CN_, sản phẩm, khách, ticket và thời hạn sử dụng giữ nguyên. Không đổi catalog hay giá các đơn khác. Thời hạn giữ ticket24h không đổi; hóa đơn PayOS mới theo TTL đang cấu hình.
- Giữ `payment_message_id`: trước tiên thay ảnh/nút cũ bằng thẻ “đã điều chỉnh số tiền”, sau đó thay ngay thẻ ấy bằng QR mới. Mất10008 mới tạo thẻ khác; lỗi chỉnh sửa mơ hồ không đăng trùng. Nếu không thể gỡ QR cũ thì chưa tạo bill mới.
- Các thao tác tạo/gửi/tạo lại QR và đổi giá dùng cùng hàng đợi theo mã đơn; snapshot trước khi gửi chặn kết quả cũ hoặc sửa giá trùng. Thanh toán/webhook vẫn được kiểm tra lại bằng transaction.
- Lặp cùng mức giá sẽ lấy lại hóa đơn hiện tại, không liên tục hủy/cấp mã khác. Khi giá đã lưu nhưng tạo/gửi QR mới lỗi, bot thông báo rõ và không tự chuyển nhà cung cấp. Chạy lại cùng mã/số tiền để tiếp tục.
- Discord hạn chế upload vẫn dùng fallback link checkout hiện có của cùng hóa đơn. Không đổi app/token/host để né giới hạn.

## Tiền về theo mã đã thay thế

`payment_amount_revisions` giữ provider identity cũ. Webhook đã kiểm tra chữ ký của QR cũ được lưu vào `retired_qr_receipts` trạng thái NEEDS_REVIEW cùng log `RETIRED_QR_PAYMENT_REVIEW`; không đưa vào `payment_events` chuẩn để tránh worker tự phục hồi nhầm theo giá mới. Đơn đã sửa giá cũng không được xác nhận chỉ nhờ mô tả CN_ nếu identity không khớp. Gửi lại cùng reference không nhân bản chứng từ/log.

Manager cần đối soát giao dịch thực tế rồi xử lý đơn/hoàn chênh lệch theo quy trình hiện có; bản sửa này không tự trả tiền hoặc tự đánh dấu nhận tiền từ chứng từ cũ. Hàng NEEDS_REVIEW chặn sửa giá tiếp; dữ liệu không bị xóa. Các log này là nội bộ, không DM/ping khách hàng loạt.

Tài liệu đối chiếu PayOS: https://payos.vn/docs/api/ — GET link, POST hủy link và POST tạo link. Không có API chỉnh số tiền một link trong contract đó.

## Kiểm tra

`test/paymentReprice.test.js` dùng SQLite riêng + PayOS/Discord giả lập, không khóa/thanh toán đơn khách thật. Bao phủ99k→70k, cùng giá, paid/partial/refund/supplier/Booking/cross-guild, timeout, nhận tiền trong khi hủy, snapshot trùng, thẻ gửi lỗi, VietQR, webhook QR cũ và mô tả CN_ không đúng identity. `test/qrUploadDeliveryGuard.test.js` bao phủ quyền, cách nhập số tiền, thứ tự gọi và không fallback khi đổi giá chưa rõ kết quả. Các payment/Booking/presentation regression vẫn chạy trong CI.
