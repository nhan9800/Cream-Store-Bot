import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { db, initDatabase } from '../database/db.js';
import { verifyBackupRestore } from './backupService.js';

// Bản sao lưu tạo tay từ trang quản trị và thao tác khôi phục đè lên dữ liệu đang chạy.
// SQLite chép nguyên từng trang nên một tệp hỏng cũng "khôi phục thành công" và làm hỏng
// dữ liệu thật. Vì vậy: kiểm tra tệp trước, giữ lại dữ liệu hiện tại, kiểm tra sau khi chép.
const FILE_NAME = /^backup_\d+\.sqlite$/;
const REQUIRED_TABLES = ['orders', 'customer_profiles', 'product_catalog', 'web_users'];
// Chép toàn bộ trong một lượt để các truy vấn khác không chen vào giữa hai nửa dữ liệu.
const IN_ONE_STEP = { progress: () => 0x7fffffff };

export class DatabaseRestoreError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'DatabaseRestoreError';
    this.status = status;
  }
}

let restoring = false;

export function manualBackupDirectory() {
  return path.resolve(path.dirname(db.name), '..', 'backups');
}

export async function createManualBackup() {
  const directory = manualBackupDirectory();
  fs.mkdirSync(directory, { recursive: true });
  let stamp = Date.now();
  while (fs.existsSync(path.join(directory, `backup_${stamp}.sqlite`))) stamp += 1;
  const filename = `backup_${stamp}.sqlite`;
  const filePath = path.join(directory, filename);
  try {
    await db.backup(filePath, IN_ONE_STEP);
    fs.chmodSync(filePath, 0o600);
    verifyBackupRestore(filePath);
  } catch (error) {
    // Chỉ xóa tệp dở vừa tạo ở trên, để danh sách không bao giờ có bản không dùng được.
    fs.rmSync(filePath, { force: true });
    throw error;
  }
  return { filename, filePath };
}

// Cả hai cửa hàng dùng chung thư mục backups, nên phải nhận ra bản của cửa hàng kia.
function mainGuild(database) {
  return database.prepare('SELECT guild_id FROM orders GROUP BY guild_id ORDER BY COUNT(*) DESC, guild_id LIMIT 1')
    .get()?.guild_id ?? null;
}

function openVerifiedBackup(filePath) {
  let source;
  let problem = 'Tệp sao lưu bị hỏng nên không được khôi phục. Dữ liệu hiện tại vẫn giữ nguyên.';
  try {
    source = new Database(filePath, { fileMustExist: true });
    if (source.pragma('integrity_check', { simple: true }) === 'ok') {
      const tables = new Set(source.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").pluck().all());
      if (!REQUIRED_TABLES.every((name) => tables.has(name))) {
        problem = 'Tệp này không chứa dữ liệu của bot nên không được khôi phục. Dữ liệu hiện tại vẫn giữ nguyên.';
      } else {
        const [wanted, current] = [mainGuild(source), mainGuild(db)];
        if (!wanted || !current || wanted === current) return source;
        problem = 'Tệp sao lưu này thuộc cửa hàng khác nên không được khôi phục. Dữ liệu hiện tại vẫn giữ nguyên.';
      }
    }
  } catch { /* Tệp không đọc được cũng là tệp hỏng. */ }
  source?.close();
  throw new DatabaseRestoreError(422, problem);
}

// Bản cũ có thể thiếu bảng hoặc cột mà bản phát hành sau đã thêm. initDatabase lo phần chung;
// một số dịch vụ (ví dụ shop Telegram) tự tạo bảng khi khởi động nên lấy lại từ dữ liệu trước đó.
function addMissingSchema(previousPath) {
  initDatabase();
  const previous = new Database(previousPath, { fileMustExist: true });
  try {
    const schema = previous.prepare(`SELECT name, sql FROM sqlite_master
      WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY type = 'table' DESC`).all();
    const present = new Set(db.prepare('SELECT name FROM sqlite_master').pluck().all());
    for (const { name, sql } of schema) if (!present.has(name)) db.exec(sql);
  } finally {
    previous.close();
  }
}

async function overwriteLiveDatabase(source, previousPath) {
  await source.backup(db.name, IN_ONE_STEP);
  addMissingSchema(previousPath);
  const integrity = db.pragma('integrity_check', { simple: true });
  if (integrity !== 'ok') throw new Error(`integrity_check=${integrity}`);
}

export async function restoreManualBackup(filename) {
  // Chống path traversal: chỉ nhận đúng tên tệp do hệ thống tạo ra.
  if (typeof filename !== 'string' || !FILE_NAME.test(filename)) {
    throw new DatabaseRestoreError(400, 'Tên file backup không hợp lệ');
  }
  const filePath = path.join(manualBackupDirectory(), filename);
  if (!fs.existsSync(filePath)) throw new DatabaseRestoreError(404, 'Không tìm thấy file backup tương ứng');
  if (restoring) throw new DatabaseRestoreError(409, 'Đang khôi phục một bản khác. Vui lòng chờ xong rồi thử lại.');
  restoring = true;
  let source;
  try {
    source = openVerifiedBackup(filePath);
    let previous;
    try {
      previous = await createManualBackup();
    } catch (error) {
      console.error('[BACKUP-RESTORE] Không giữ lại được dữ liệu hiện tại:', error.message);
      throw new DatabaseRestoreError(500, 'Chưa giữ lại được dữ liệu hiện tại nên không khôi phục. Kiểm tra dung lượng hosting.');
    }
    try {
      await overwriteLiveDatabase(source, previous.filePath);
    } catch (error) {
      console.error('[BACKUP-RESTORE] Khôi phục lỗi, đang đưa dữ liệu cũ trở lại:', error.message);
      const undo = new Database(previous.filePath, { fileMustExist: true });
      try {
        await undo.backup(db.name, IN_ONE_STEP);
      } finally {
        undo.close();
      }
      throw new DatabaseRestoreError(500, 'Khôi phục không thành công. Dữ liệu trước đó đã được đưa trở lại.');
    }
    return { previous: previous.filename };
  } finally {
    source?.close();
    restoring = false;
  }
}
