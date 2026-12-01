import { createEmojiResolver } from '../utils/emojiHelper.js';
import { PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import { confirmOrderPaidManually, getLatestOrderForTicket, sendOrRefreshPaymentQr, sendVietQRPayment,
  syncPaymentStatusFromPayOS, repriceOrderPaymentQr } from '../services/paymentService.js';
import { getOrderByCode } from '../services/orderService.js';
import { formatCurrency } from '../utils/formatters.js';
import { getGuildConfig } from '../services/guildConfigService.js';
import { assertStaffCapability } from '../utils/permissions.js';
import { updateOrderLogMessage } from '../services/notificationService.js';
import { scheduleAdminOrderCenterRefresh } from '../services/adminOrderCenterService.js';

// Reject negative/malformed values instead of stripping arbitrary characters.
export function parseQrAmount(value) {
  const s = String(value ?? '').trim().toLowerCase().replace(/\s*(?:vnd|đ)$/u,'').trim();
  let amount;
  if (/^\d+(?:[.,]\d{1,2})?k$/.test(s)) amount=Number(s.slice(0,-1).replace(',','.'))*1000;
  else if (/^\d+$/.test(s) || /^\d{1,3}([., ])\d{3}(?:\1\d{3})*$/.test(s)) amount=Number(s.replace(/[., ]/g,''));
  return Number.isSafeInteger(amount) && amount>0 ? amount : null;
}

export const data = new SlashCommandBuilder()
  .setName('qr')
  .setDescription('Gửi QR, sửa số tiền đơn chưa trả hoặc xác nhận thanh toán tay.')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addStringOption(o=>o.setName('provider').setDescription('Chọn kênh thanh toán').addChoices(
    {name:'PayOS (checkout link)',value:'payos'},{name:'VietQR (chuyển khoản — xác nhận tay)',value:'vietqr'}))
  .addStringOption(o=>o.setName('ma_don').setDescription('Mã đơn, bỏ trống để lấy đơn gần nhất trong ticket'))
  .addStringOption(o=>o.setName('so_tien').setDescription('Giá mới của đơn chưa trả (70k / 70000); xác nhận tay: số tiền đã nhận'))
  .addBooleanOption(o=>o.setName('xac_nhan_tay').setDescription('Bật CHỈ khi shop đã thực nhận tiền'))
  .addBooleanOption(o=>o.setName('dong_bo_payos').setDescription('Gọi PayOS kiểm tra trạng thái mới nhất; không đổi giá'));

export async function execute(interaction) {
  const E=createEmojiResolver(interaction?.guildId);
  await interaction.deferReply({flags:64});
  let repriced;
  try {
    const member=await interaction.guild?.members.fetch(interaction.user.id).catch(()=>null);
    if (!assertStaffCapability(member,getGuildConfig(interaction.guildId),'MANAGE')) {
      await interaction.editReply(`${E('status_warn')} Chỉ manager mới được quản lý QR và số tiền đơn.`);return;
    }
    const manual=interaction.options.getBoolean('xac_nhan_tay')??false;
    const forceSync=interaction.options.getBoolean('dong_bo_payos')??false;
    const provider=interaction.options.getString('provider')??'payos';
    const rawAmount=interaction.options.getString('so_tien');
    const amount=rawAmount==null?null:parseQrAmount(rawAmount);
    if (rawAmount!=null && amount==null) {
      await interaction.editReply(`${E('status_warn')} Số tiền không hợp lệ. Nhập số VND lớn hơn 0, ví dụ \`70k\`, \`70000\` hoặc \`70.000\`.`);return;
    }
    if (manual && forceSync || forceSync && rawAmount!=null) {
      await interaction.editReply(`${E('status_warn')} Hãy tách thao tác: đồng bộ PayOS, sửa giá hoặc xác nhận tay. Không dùng chung trong một lệnh.`);return;
    }
    const rawCode=interaction.options.getString('ma_don');
    const fallback=rawCode?null:getLatestOrderForTicket(interaction.channelId);
    const orderCode=rawCode?.trim().toUpperCase()||fallback?.order_code;
    const order=orderCode?getOrderByCode(orderCode):null;
    if (!order || order.guild_id!==interaction.guildId) {
      await interaction.editReply(`${E('status_warn')} Không tìm thấy đơn trong máy chủ này. Nhập \`ma_don\` hoặc dùng lệnh trong ticket của đơn.`);return;
    }
    if (manual) {
      if (order.payment_status==='PAID') {await interaction.editReply(`${E('status_info')} Đơn này đã thanh toán rồi.`);return;}
      const updated=await confirmOrderPaidManually(interaction.guild,orderCode,amount??order.total_amount);
      await interaction.editReply(`${E('status_check')} Đã xác nhận tay thanh toán cho đơn \`${updated.order_code}\`.`);return;
    }
    if (forceSync) {
      const result=await syncPaymentStatusFromPayOS({client:interaction.client,orderCode});
      await interaction.editReply(result.synced?`${E('status_check')} Đã đồng bộ đơn \`${orderCode}\`: **${result.state}**.`
        :`${E('status_info')} PayOS hiện trả về \`${result.state||'UNKNOWN'}\` cho đơn \`${orderCode}\`.`);return;
    }
    if (order.payment_status==='PAID') {await interaction.editReply(`${E('status_info')} Đơn này đã thanh toán rồi, không cần gửi lại QR.`);return;}
    if (order.status!=='PENDING_PAYMENT' || order.payment_status!=='UNPAID') {
      await interaction.editReply(`${E('status_warn')} Đơn không còn chờ thanh toán. Hãy kiểm tra trạng thái trước khi gửi hoặc sửa QR.`);return;
    }
    if (amount!=null) {
      repriced=await repriceOrderPaymentQr({guild:interaction.guild,orderCode,amount,actorId:interaction.user.id,provider});
      if (repriced.changed) {
        scheduleAdminOrderCenterRefresh(interaction.guildId,250);
        await updateOrderLogMessage(interaction.guild,repriced.order).catch(()=>null);
      }
      if (repriced.deliveryWarning) {
        await interaction.editReply(`${E('status_warn')} ${repriced.deliveryWarning}\nTổng đơn hiện tại: **${formatCurrency(repriced.order.total_amount)}**.`);return;
      }
    }
    const options={guild:interaction.guild,orderCode,...(repriced?{expectedOrder:repriced.order}:{})};
    const price=repriced?.changed?`Đã sửa **${formatCurrency(repriced.before.total_amount)} → ${formatCurrency(repriced.order.total_amount)}**. `:'';
    if (provider==='vietqr') {
      await sendVietQRPayment(options);
      await interaction.editReply(`${E('status_check')} ${price}Đã gửi QR **VietQR** cho đơn \`${orderCode}\`.\n> Chỉ dùng \`/qr xac_nhan_tay:true\` sau khi shop thực nhận tiền.`);return;
    }
    try {
      await sendOrRefreshPaymentQr(options);
      await interaction.editReply(`${E('status_check')} ${price}Đã gửi QR + checkout **PayOS** cho đơn \`${orderCode}\`.`);
    } catch (error) {
      // A price correction never changes provider automatically after uncertainty.
      if (repriced || ['PAYMENT_RECONCILIATION_REQUIRED','PAYMENT_IDENTITY_MISMATCH','PAYMENT_METHOD_LOCKED','PAYMENT_DELIVERY_FAILED'].includes(error.code)) throw error;
      await sendVietQRPayment(options);
      await interaction.editReply(`${E('status_warn')} PayOS chưa khả dụng. Đã gửi QR **VietQR** cho đơn \`${orderCode}\`; kiểm tra tiền thực nhận trước khi xác nhận tay.`);
    }
  } catch (error) {
    console.error('[QR]',error.code||error.name);
    const saved=repriced?.changed?`Giá đã lưu **${formatCurrency(repriced.order.total_amount)}**; chưa gửi được QR mới. Chạy lại \`/qr\` cùng mã đơn và số tiền sau khi kiểm tra.\n`:'';
    await interaction.editReply(`${E('status_warn')} ${saved}${error.message}`);
  }
}
