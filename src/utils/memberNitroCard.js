import { memberNitro } from '../services/memberNitro.js';

const status = {
  active:['verified','Đang hoạt động'], soon:['clock','Sắp đến kỳ'], late:['warn','Đã qua mốc gia hạn'],
  issue:['support','Shop đang kiểm tra'], review:['scan','Đang đối soát'],
  complete:['celebrate','Đã cấp đủ 12 tháng'], expired:['expiry','Đã hết hạn'],
};
const day = at => new Intl.DateTimeFormat('vi-VN',{timeZone:'Asia/Ho_Chi_Minh',day:'2-digit',month:'2-digit',year:'numeric'}).format(at);
const eventLabel = {started:'Kích hoạt',renewed:'Gia hạn',checked:'Đối soát'};

export function nitroCard(i, {icon,button,row}, prefix, page, showHistory, reportTarget) {
  const {enabled,plans} = memberNitro(i.guildId,i.user.id);
  const index = Math.min(page||0,plans.length-1);
  const plan = plans[index];
  const alerts = button(prefix+(enabled?'mute':'notify')+':'+Math.max(index,0),
    enabled?'Tắt thông báo':'Nhận thông báo','reminder');
  if (!plan) return {
    title:icon('gift')+' Gói của tôi', subtitle:'Discord Nitro Boost · 12 tháng',
    sections:[{title:icon('search')+' Chưa có gói gia hạn định kỳ',
      content:'Gói cấp 2 tháng mỗi kỳ sẽ xuất hiện sau khi shop bàn giao. Nếu thiếu đơn, hãy kiểm tra tài khoản Discord dùng khi mua.'}],
    actions:enabled?[row(alerts)]:[],
  };
  const {code,state,months,nextAt,expiresAt,history} = plan;
  const [symbol,label] = status[state];
  const sections = [{title:icon(symbol)+' '+label, content:months===null
    ? 'Shop đang kiểm tra số tháng đã cấp và ngày gia hạn của đơn này.'
    : [icon('diamond')+' Đã cấp **'+months+'/12 tháng**  ·  '+months/2+' trong 6 kỳ',
      '`'+ '▰'.repeat(months/2)+'▱'.repeat(6-months/2) +'`  ·  Mỗi kỳ 2 tháng'].join('\n')}];
  if (expiresAt) sections.push({title:icon('created')+' Lịch của bạn',
    content:[nextAt && icon('refresh')+(state==='late'?' Kỳ chờ xác nhận':' Gia hạn tiếp theo')+'  **'+day(nextAt)+'**',
      icon('expiry')+' Hết hạn toàn gói  **'+day(expiresAt)+'**'].filter(Boolean).join('\n')});
  if (showHistory) sections.push({title:icon('history')+' Lịch sử gia hạn',
    content:history.map(e=>day(e.at)+'  ·  '+eventLabel[e.kind]+'  ·  **'+e.months+'/12 tháng**').join('\n') ||
      'Chưa có lần gia hạn nào được ghi nhận riêng.'});
  sections.push({content:[!['expired','complete'].includes(state) && icon('shield')+' Shop chủ động gia hạn. Bạn không cần mở ticket để nhắc lịch.',
    plan.reminder && icon('reminder')+' Đến kỳ trong vòng **'+({'24h':'24 giờ','3d':'3 ngày','7d':'7 ngày'})[plan.reminder]+'**.',
    '-# '+icon('info')+' Nhắc trước 7 ngày, 3 ngày và 24 giờ khi mở /cenar hoặc trang tài khoản · '+(enabled?'Đang bật':'Đang tắt')+' · Không gửi DM.'].filter(Boolean).join('\n')});
  const actions = [row(button(prefix+(showHistory?'plans':'cycles')+':'+index,
    showHistory?'Ẩn lịch sử':'Lịch sử gia hạn','history'),
    button(reportTarget(code),'Báo sự cố','ticket_open'),alerts)];
  if(plans.length>1) actions.push(row(
    index>0 && button(prefix+'plans:'+(index-1),'Gói trước','folder'),
    index+1<plans.length && button(prefix+'plans:'+(index+1),'Gói tiếp','next')));
  return {title:icon('sparkles')+' Discord Nitro Boost',
    subtitle:'**12 tháng**  ·  Gia hạn định kỳ  ·  `'+code+'`'+(plans.length>1?'  ·  Gói '+(index+1)+'/'+plans.length:''),sections,actions};
}
