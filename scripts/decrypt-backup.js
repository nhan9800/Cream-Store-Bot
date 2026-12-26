#!/usr/bin/env node
// Giải mã bản sao lưu *.sqlite.gz.cenc tải về từ Telegram/Google Drive.
// Cách dùng (khóa lấy từ biến môi trường, không truyền qua tham số dòng lệnh):
//   BACKUP_ENCRYPTION_KEY=... ENCRYPTION_KEY=... node scripts/decrypt-backup.js <file.cenc> <output.sqlite>
// Sau khi giải mã, script kiểm tra bản sao và cho biết đó là dữ liệu của cửa hàng nào, mới tới
// lúc nào, và ENCRYPTION_KEY có mở được thông tin tài khoản đã mã hóa bên trong hay không.
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { decryptBackupBuffer, getBackupEncryptionKey } from '../src/services/backupEncryption.js';
import { decrypt, isEncrypted } from '../src/utils/crypto.js';

function stop(message, code = 2) {
  console.error(message);
  process.exit(code);
}

// Mỗi cột có dữ liệu mã hóa được thử với một giá trị; không in giá trị nào ra màn hình.
function countReadableColumns(database) {
  const quote = (name) => `"${name.replaceAll('"', '""')}"`;
  const result = { encrypted: 0, readable: 0 };
  const tables = database.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").pluck().all();
  for (const table of tables) {
    for (const { name } of database.pragma(`table_info(${quote(table)})`)) {
      const value = database.prepare(`SELECT ${quote(name)} FROM ${quote(table)} WHERE ${quote(name)} LIKE 'enc:v1:%' LIMIT 1`)
        .pluck().get();
      if (!isEncrypted(value)) continue;
      result.encrypted += 1;
      if (decrypt(value) !== value) result.readable += 1;
    }
  }
  return result;
}

function describe(database) {
  const orders = database.prepare('SELECT COUNT(*) AS total, MAX(created_at) AS latest FROM orders').get();
  const guild = database.prepare('SELECT guild_id FROM orders GROUP BY guild_id ORDER BY COUNT(*) DESC LIMIT 1').pluck().get();
  console.log(`Máy chủ Discord: ${guild ?? 'chưa có đơn'} · ${orders.total} đơn · đơn mới nhất ${orders.latest ?? 'không có'} (giờ UTC)`);
  if (!String(process.env.ENCRYPTION_KEY ?? '').trim()) {
    console.log('Chưa đặt ENCRYPTION_KEY nên chưa thử mở thông tin tài khoản đã mã hóa bên trong.');
    return true;
  }
  const logError = console.error;
  console.error = () => {}; // decrypt() báo lỗi cho từng giá trị; ở đây chỉ cần kết quả chung.
  const { encrypted, readable } = countReadableColumns(database);
  console.error = logError;
  if (readable === encrypted) {
    console.log(`ENCRYPTION_KEY đúng: mở được ${readable}/${encrypted} loại thông tin đã mã hóa.`);
    return true;
  }
  console.error(`ENCRYPTION_KEY không khớp: chỉ mở được ${readable}/${encrypted} loại thông tin đã mã hóa. Tệp vẫn dùng được, nhưng cần đúng khóa cũ.`);
  return false;
}

const [input, output] = process.argv.slice(2);
if (!input || !output) {
  stop('Usage: BACKUP_ENCRYPTION_KEY=... node scripts/decrypt-backup.js <file.cenc> <output.sqlite>');
}
const key = getBackupEncryptionKey();
if (key.status !== 'ok') stop('BACKUP_ENCRYPTION_KEY is missing or shorter than 32 characters.');
if (!fs.existsSync(input)) stop(`Không tìm thấy tệp: ${input}`);
if (fs.existsSync(output)) stop(`Refusing to overwrite existing file: ${output}`);

let plain;
try {
  plain = decryptBackupBuffer(fs.readFileSync(input), key.value);
} catch (error) {
  stop(/Not a Cenar|truncated/.test(error.message)
    ? 'Đây không phải tệp sao lưu .cenc đầy đủ của Cenar Store. Hãy tải lại tệp.'
    : 'Không mở được tệp: BACKUP_ENCRYPTION_KEY không đúng, hoặc tệp đã bị thay đổi.', 1);
}

fs.mkdirSync(path.dirname(path.resolve(output)), { recursive: true });
fs.writeFileSync(output, plain, { mode: 0o600, flag: 'wx' });
let database;
let ready = false;
try {
  database = new Database(output, { readonly: true, fileMustExist: true });
  const integrity = database.pragma('integrity_check', { simple: true });
  if (integrity !== 'ok') throw new Error(`integrity_check=${integrity}`);
  console.log(`Decrypted ${input} -> ${output} (${plain.length} bytes), integrity=ok`);
  ready = describe(database);
} catch (error) {
  database?.close();
  fs.rmSync(output, { force: true }); // Tệp do chính lần chạy này tạo ra và không dùng được.
  stop(`Bản sao lưu không dùng được: ${error.message}`, 1);
}
database.close();
process.exitCode = ready ? 0 : 3;
