import { inspect } from 'node:util';
import { DiscordAPIError, HTTPError } from 'discord.js';

// discord.js gắn nguyên yêu cầu vào lỗi, nên console.error(error) in ra cả nội dung tin nhắn không
// gửi được: tài khoản và mật khẩu giao cho khách, mã OTP, cùng mã truy cập webhook hoặc thao tác
// trong đường dẫn. Lỗi vẫn giữ đủ dữ liệu cho mã nguồn dùng; chỉ phần in ra nhật ký được lược bớt.
const HIDDEN = '[ẩn]';
const withoutToken = (url) => String(url ?? '').replace(/\/(webhooks|interactions)\/(\d+)\/[^/?#]+/g, `/$1/$2/${HIDDEN}`);

function printPrivately(depth, options) {
  const summary = { ...this, url: withoutToken(this.url) };
  if (this.requestBody?.json !== undefined || this.requestBody?.files !== undefined) summary.requestBody = HIDDEN;
  else delete summary.requestBody;
  return `${withoutToken(this.stack)} ${inspect(summary, options)}`;
}

for (const type of [DiscordAPIError, HTTPError]) {
  Object.defineProperty(type.prototype, inspect.custom, { value: printPrivately, configurable: true, writable: true });
}
