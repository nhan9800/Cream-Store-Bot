import fs from 'node:fs';
import path from 'node:path';
import { telegramBackupRequest } from './backupTelegramTransport.js';

// Giữ số bản sao lưu ngoài host theo BACKUP_REMOTE_KEEP (mặc định 1 = chỉ bản mới nhất).
// Telegram chỉ cho bot xóa tin nhắn gửi trong vòng 48 giờ, nên bot xóa bản cũ ngay sau
// mỗi lần gửi thành công và ghi lại message_id vào file trạng thái.
export const TELEGRAM_DELETE_WINDOW_MS = 48 * 60 * 60 * 1000;

export function getRemoteKeepCount(env = process.env) {
  const value = Number.parseInt(String(env.BACKUP_REMOTE_KEEP ?? '1'), 10);
  return Number.isInteger(value) && value >= 1 && value <= 30 ? value : 1;
}

export function readRemoteState(statePath) {
  try {
    const parsed = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    return {
      telegram: Array.isArray(parsed?.telegram) ? parsed.telegram : [],
    };
  } catch {
    return { telegram: [] };
  }
}

export function writeRemoteState(statePath, state) {
  fs.mkdirSync(path.dirname(statePath), { recursive: true });
  const temporaryPath = `${statePath}.${process.pid}.tmp`;
  fs.writeFileSync(temporaryPath, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(temporaryPath, statePath);
}

async function telegramDeleteMessage(token, chatId, messageId) {
  await telegramBackupRequest(token, 'deleteMessage', { 'Content-Type': 'application/json' },
    JSON.stringify({ chat_id: chatId, message_id: messageId }));
  return { deleted: true };
}

// Ghi nhận bản vừa gửi rồi xóa các bản cũ hơn số lượng cần giữ.
export async function pruneTelegramBackups({ statePath, token, chatId, newEntry, keep, now = Date.now() }) {
  const valid = entry => {
    const sent = Date.parse(entry?.sentAt);
    return /^[1-9]\d*$/.test(String(entry?.messageId)) && Number.isSafeInteger(Number(entry.messageId))
      && Number.isFinite(sent) && sent <= now;
  };
  if (!Number.isInteger(keep) || keep < 1 || !valid(newEntry)) throw new Error('INVALID_RETENTION_INPUT');
  const state = readRemoteState(statePath);
  // A duplicate receipt must never make the newly uploaded document a delete target.
  const key = entry => JSON.stringify([String(entry.chatId ?? chatId), String(entry.messageId)]);
  const seen = new Set([key(newEntry)]);
  const entries = [newEntry];
  const result = { deleted: 0, failed: [], expired: 0, invalid: 0 };
  const previous = state.telegram.filter(entry => {
    if (!valid(entry)) {
      result.invalid++;
      return false;
    }
    return true;
  }).sort((a, b) => Date.parse(b.sentAt) - Date.parse(a.sentAt));
  for (const entry of previous) {
    const id = key(entry);
    if (seen.has(id)) continue;
    seen.add(id);
    entries.push(entry);
  }
  const retained = entries.slice(0, keep);
  // Persist the receipt before any network cleanup, including on a restart.
  writeRemoteState(statePath, { ...state, telegram: entries });
  for (const entry of entries.slice(keep)) {
    // Telegram deleteMessage only accepts messages strictly younger than 48 hours.
    // Leave older documents in the chat for manual review, without issuing a request.
    if (now - Date.parse(entry.sentAt) >= TELEGRAM_DELETE_WINDOW_MS) {
      result.expired++;
      continue;
    }
    let outcome;
    try {
      outcome = result.rateLimited ? { deleted: false, error: 'HTTP_429' }
        : await telegramDeleteMessage(token, entry.chatId ?? chatId, entry.messageId);
    } catch (error) {
      if (error.message === 'HTTP_429') {
        result.rateLimited = true;
        result.retryAt = error.retryAt;
      }
      outcome = { deleted: false, error: String(error.message || error) };
    }
    if (outcome.deleted) {
      result.deleted += 1;
      continue;
    }
    retained.push(entry); // thử lại ở lần gửi sau
    result.failed.push({ messageId: entry.messageId, error: outcome.error });
  }
  writeRemoteState(statePath, { ...state, telegram: retained });
  return result;
}

/** Thời điểm (ISO) của bản Telegram mới nhất đã gửi thành công, hoặc null. */
export function lastTelegramSentAt(statePath) {
  const latest = readRemoteState(statePath).telegram
    .map((entry) => Date.parse(entry.sentAt))
    .filter(Number.isFinite)
    .sort((a, b) => b - a)[0];
  return latest ? new Date(latest).toISOString() : null;
}

export function lastTelegramSendDay(statePath, timeZone = 'Asia/Ho_Chi_Minh') {
  const latest = readRemoteState(statePath).telegram
    .map((entry) => Date.parse(entry.sentAt))
    .filter(Number.isFinite)
    .sort((a, b) => b - a)[0];
  return latest ? new Date(latest).toLocaleDateString('vi-VN', { timeZone }) : null;
}

// Google Drive (scope drive.file chỉ thấy file do chính ứng dụng tạo): xóa các bản
// cùng store trong thư mục đích, giữ lại `keep` bản mới nhất.
export async function pruneGoogleDriveBackups({ accessToken, folderId, prefix, keep }) {
  const query = `'${String(folderId).replace(/'/g, "\\'")}' in parents and name contains '${prefix}-' and trashed = false`;
  const listUrl = new URL('https://www.googleapis.com/drive/v3/files');
  listUrl.search = new URLSearchParams({
    q: query,
    orderBy: 'createdTime desc',
    fields: 'files(id,name,createdTime)',
    pageSize: '100',
    supportsAllDrives: 'true',
    includeItemsFromAllDrives: 'true',
  }).toString();
  const listRes = await fetch(listUrl, { headers: { Authorization: `Bearer ${accessToken}` } });
  const listed = await listRes.json();
  if (listed.error) throw new Error(listed.error.message || 'Google Drive list error');
  const files = (listed.files || []).filter((file) => String(file.name).endsWith('.cenc'));
  const result = { deleted: 0, failed: [] };
  for (const file of files.slice(keep)) {
    const res = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(file.id)}?supportsAllDrives=true`,
      { method: 'DELETE', headers: { Authorization: `Bearer ${accessToken}` } },
    );
    if (res.status === 204 || res.status === 404 || res.ok) result.deleted += 1;
    else result.failed.push({ fileId: file.id, status: res.status });
  }
  return result;
}
