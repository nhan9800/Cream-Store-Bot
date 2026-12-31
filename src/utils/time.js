const VIETNAM_OFFSET = 7 * 60 * 60 * 1000;
const onVietnamCalendar = (value) => new Date(new Date(value).getTime() + VIETNAM_OFFSET);

/** Midnight in Vietnam, whatever the time zone of the hosting. */
export function startOfVietnamDay(value = new Date()) {
  const local = onVietnamCalendar(value);
  return new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) - VIETNAM_OFFSET);
}

export function startOfVietnamMonth(value = new Date()) {
  const local = onVietnamCalendar(value);
  return new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), 1) - VIETNAM_OFFSET);
}

/** The same day some months later in Vietnam; a shorter month ends on its last day (31/12 + 2 months = 28/02). */
export function addVietnamMonths(value, months) {
  const local = onVietnamCalendar(value);
  const day = local.getUTCDate();
  local.setUTCDate(1);
  local.setUTCMonth(local.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth() + 1, 0)).getUTCDate();
  local.setUTCDate(Math.min(day, lastDay));
  return new Date(local.getTime() - VIETNAM_OFFSET);
}

export function addMinutes(date, minutes) {
  const result = new Date(date);
  result.setMinutes(result.getMinutes() + minutes);
  return result;
}

export function addHours(date, hours) {
  const result = new Date(date);
  result.setHours(result.getHours() + hours);
  return result;
}

export function formatDateTime(dateLike) {
  const date = new Date(dateLike);

  return new Intl.DateTimeFormat('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
    dateStyle: 'short',
    timeStyle: 'short',
  }).format(date);
}

export function formatDurationSince(dateLike) {
  if (!dateLike) return 'chưa có dữ liệu';

  const target = new Date(dateLike).getTime();
  const now = Date.now();
  const diff = Math.max(0, now - target);
  const days = Math.floor(diff / (24 * 60 * 60 * 1000));

  if (days === 0) return 'hôm nay';
  if (days < 30) return `${days} ngày`;

  const months = Math.floor(days / 30);
  if (months < 12) return `${months} tháng`;

  const years = Math.floor(months / 12);
  const remMonths = months % 12;
  return remMonths ? `${years} năm ${remMonths} tháng` : `${years} năm`;
}
