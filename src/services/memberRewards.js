import { randomBytes } from 'node:crypto';
import { db } from '../database/db.js';
import { MEMBER_ROLES } from '../config/membershipProgram.js';
import { memberProgress } from './memberCare.js';
import { creditForPoints, redeemForCredit } from './loyaltyService.js';

const minimum = 200000;
const amount = 20000;
const select = MEMBER_ROLES.find(t => t.key === 'vip');
function reject(message = 'Mã sinh nhật chưa đủ điều kiện hoặc đã dùng. Hãy kiểm tra lại trong Thẻ VIP.') {
  throw Object.assign(new Error(message), {code:'MEMBER_REWARD_INVALID'});
}

// Month only. Calendar boundaries are those of the store, not the server.
export function memberRewards(guild, customer, now = Date.now()) {
  const progress = memberProgress(guild, customer);
  const date = new Date(now + 7 * 3600000);
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth() + 1;
  const saved = db.prepare('SELECT month FROM member_birth_months WHERE guild_id=? AND customer_id=?').get(guild,customer);
  const gift = db.prepare(`SELECT g.code,g.order_code,o.status,o.payment_status FROM member_birthday_gifts g
    LEFT JOIN orders o ON o.order_code=g.order_code AND o.customer_id=g.customer_id AND o.guild_id=g.guild_id
    WHERE g.guild_id=? AND g.customer_id=? AND g.year=?`).get(guild,customer,year);
  const used = Boolean(gift?.order_code && !(gift.status === 'CANCELLED' && gift.payment_status === 'UNPAID'));
  const eligible = progress.totalSpent >= select.minSpent;
  const available = eligible && saved?.month === month && !used;
  const tier = MEMBER_ROLES.find(t => t.key === progress.current.key);
  return {points:progress.points, rate:creditForPoints(1), tier:progress.current.label, perks:tier?.perks || [],
    birthday:{month:saved?.month ?? null, year, minimum, amount, eligible, available, used,
      code:available ? gift?.code ?? null : null}};
}

export function updateRewards(guild, customer, input, now = Date.now()) {
  return db.transaction(() => {
    const {birthday} = memberRewards(guild,customer,now);
    let credit = null;
    if (input.action === 'birthMonth') {
      const month = input.month;
      if (!Number.isInteger(month) || month < 1 || month > 12 || (birthday.month && birthday.month !== month))
        reject('Tháng sinh không hợp lệ hoặc đã được lưu. Hãy liên hệ Cenar Care để sửa.');
      if (!birthday.month) db.prepare('INSERT INTO member_birth_months(guild_id,customer_id,month) VALUES(?,?,?)').run(guild,customer,month);
    } else if (input.action === 'claim') {
      if (!birthday.available) reject();
      if (!birthday.code) db.prepare('INSERT INTO member_birthday_gifts(guild_id,customer_id,year,code) VALUES(?,?,?,?)')
        .run(guild,customer,birthday.year,'BD-'+randomBytes(8).toString('hex').toUpperCase());
    } else if (input.action === 'redeem') {
      const result = redeemForCredit(guild,customer,input.points,input.requestId);
      if (!result.success) reject(result.error);
      credit = result.creditAmount;
    } else reject();
    return {credit, rewards:memberRewards(guild,customer,now)};
  }).immediate();
}

// Called only within the order transaction, after idempotent replay checks.
// A cancelled, never-paid order releases the coupon. Refunds do not.
export function applyBirthday(guild, customer, code, subtotal, orderCode, now = Date.now()) {
  if (!db.inTransaction) throw Error('ORDER_TRANSACTION_REQUIRED');
  const {birthday} = memberRewards(guild,customer,now);
  if (!birthday.code || birthday.code !== code || !Number.isSafeInteger(subtotal) || subtotal < minimum) reject();
  const result = db.prepare('UPDATE member_birthday_gifts SET order_code=? WHERE guild_id=? AND customer_id=? AND year=? AND code=?')
    .run(orderCode,guild,customer,birthday.year,code);
  if (result.changes !== 1) reject();
  return subtotal - amount;
}
