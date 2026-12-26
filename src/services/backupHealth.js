// Lịch là 12 giờ một bản, gửi ra ngoài lúc 03:00 và 15:00, lỗi thì thử lại mỗi giờ.
// Quá 26 giờ nghĩa là đã lỡ hai lượt liên tiếp, không còn là trục trặc nhất thời.
export const BACKUP_LATE_MS = 26 * 60 * 60 * 1000;

export const BACKUP_STATES = ['READY', 'LOCAL_FAILED', 'LOCAL_LATE', 'OFFSITE_OFF', 'OFFSITE_LATE', 'UNKNOWN'];

const time = (value) => {
  const parsed = Date.parse(value ?? '');
  return Number.isFinite(parsed) ? parsed : null;
};

/**
 * Tình trạng sao lưu của một cửa hàng, chỉ gồm trạng thái và thời điểm nên hiển thị công khai được.
 * - READY: bản trên hosting và bản ngoài hosting đều mới.
 * - LOCAL_FAILED / LOCAL_LATE: chưa có bản mới dùng được ngay trên hosting.
 * - OFFSITE_OFF / OFFSITE_LATE: hosting mất thì mất dữ liệu, vì bản bên ngoài thiếu hoặc đã cũ.
 * - UNKNOWN: chưa có lần sao lưu nào được ghi lại.
 */
export function backupHealth(status, telegramSentAt, now = Date.now()) {
  const completedAt = time(status?.completedAt);
  if (completedAt === null) return { state: 'UNKNOWN', localAt: null, offsiteAt: null };
  const verified = status.local?.status === 'success' && status.restoreVerification?.status === 'success';
  const localAt = verified ? completedAt : null;
  const driveAt = status.googleDrive?.status === 'success' ? completedAt : null;
  const offsiteAt = Math.max(time(telegramSentAt) ?? 0, driveAt ?? 0) || null;
  const unset = (target) => target?.status === 'skipped' && target.reason === 'not_configured';
  const late = (at) => at === null || now - at > BACKUP_LATE_MS;
  let state = 'READY';
  if (!verified) state = 'LOCAL_FAILED';
  else if (late(localAt)) state = 'LOCAL_LATE';
  else if (unset(status.telegram) && unset(status.googleDrive)) state = 'OFFSITE_OFF';
  else if (late(offsiteAt)) state = 'OFFSITE_LATE';
  return { state, localAt, offsiteAt };
}
