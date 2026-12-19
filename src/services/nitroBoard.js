import { ModalBuilder,TextInputBuilder,TextInputStyle,ActionRowBuilder,PermissionFlagsBits as P } from 'discord.js';
import { isManager } from '../utils/permissions.js';
import { STORE_ONE_GUILD_ID as store } from '../utils/locale.js';
import { careControls } from '../utils/careControls.js';
import { getGuildConfig } from './guildConfigService.js';
import { channelId,scanNitro,updateNitro,getSetting,putSetting,hash } from './nitroCycles.js';

const labels={late:'Quá hạn',urgent:'Trong 24 giờ',soon:'Trong 3 ngày',week:'Trong 7 ngày',issue:'Có sự cố',review:'Đối soát',active:'Đang duy trì'};
const actions={claim:'Nhận xử lý',release:'Bàn giao',issue:'Gặp sự cố',later:'Nhắc lại',verify:'Đối soát',done:'Đã gia hạn'};
const silent={allowedMentions:{parse:[],users:[],roles:[]}};
const title='Nitro 12 tháng · Lịch gia hạn';
const privateChannel=c=>c?.id===channelId && c.guildId===store && c.permissionOverwrites.cache.get(store)?.deny.has(P.ViewChannel)
  && !c.permissionOverwrites.cache.some(o=>o.id!==c.client.user.id && o.allow.has(P.ViewChannel));
const stamp=t=>'<t:'+Math.floor(t/1000)+':f>';
const code=r=>/^[A-Z0-9_-]{3,32}$/i.test(r.code)?r.code:'#'+r.id;
const summary=r=>`**${code(r)}** · ${labels[r.stage]} · ${r.owner?'<@'+r.owner+'>':'Chưa nhận'}\n`+
  (r.reason||`Kỳ ${r.months/2+1}/6 · Đã cấp ${r.months}/12 tháng · ${stamp(r.due)}`)+(r.snoozed?' · Đã hoãn':'');
function render(data,mode='board',page=0) {
  const {icon,button,row}=careControls(store);
  const {rows,matched,skipped,once,completed}=data;
  const group=mode==='review'?rows.filter(r=>r.reason):mode==='due'?rows.filter(r=>!r.reason&&r.stage!=='active'):rows;
  const n=k=>rows.filter(r=>r.stage===k).length;
  const btn=(id,text,key)=>button('n12:'+id,text,key,'icon_sparkle');
  if(mode==='board'){
    const pending=rows.filter(r=>r.stage!=='active'&&!r.snoozed);
    return {...silent,embeds:[{color:n('late')?0xf57476:0x987cfa,title,
      description:[
        `${icon('clock')} **Quá hạn ${n('late')}**  ·  24 giờ tới **${n('urgent')}**  ·  Sự cố **${n('issue')}**`,
        `${icon('created')} **1–3 ngày** ${n('soon')}  ·  **3–7 ngày** ${n('week')}  ·  **Sau 7 ngày** ${n('active')}`,
        `${icon('scan')} **Đối soát** ${n('review')}  ·  **Đã cấp đủ** ${completed}`,
        `${icon('receipt')} Rà soát ${matched} đơn · ${once} mua một lần · ${skipped} ngoài diện xử lý`,
        '',`### ${icon('tracking')} Ưu tiên hôm nay`,
        pending.slice(0,5).map((r,i)=>icon('num'+(i+1))+' '+summary(r)).join('\n\n')||'Không có việc cần xử lý ngay.',
        '', icon('shield')+' **6 kỳ · 2 tháng/kỳ** — kiểm tra trên nguồn rồi mới xác nhận.',
        icon('tip')+' Nhận xử lý trước khi cấp. Không nhập mật khẩu vào Discord.',
      ].join('\n'),footer:{text:'Cenar Store · Nội bộ · Giờ hiển thị theo thiết bị'}}],
      components:[row(btn('due:0','Đến hạn','reminder'),btn('review:0','Đối soát','clipboard'),btn('all:0','Tất cả','folder'),btn('refresh','Làm mới','refresh'))]};
  }
  const last=Math.max(0,Math.ceil(group.length/4)-1);
  const p=Math.min(page,last), slice=group.slice(p*4,p*4+4);
  const buttons=slice.map((r,i)=>btn('item:'+r.id,code(r).slice(0,23),'num'+(i+1)));
  return {...silent,content:`### ${icon('folder')} ${group.length} đơn · Trang ${p+1}/${last+1}\n`+
    (slice.map((r,i)=>icon('num'+(i+1))+' '+summary(r)).join('\n\n')||'Không có đơn trong nhóm này.'),
    components:[buttons.length&&row(...buttons),row(p>0&&btn(mode+':'+(p-1),'Trước','history'),btn(mode+':'+p,'Tải lại','refresh'),p<last&&btn(mode+':'+(p+1),'Tiếp','next'))].filter(Boolean)};
}

let running;
let status = { state: 'waiting' };
export const nitroBoardHealth = () => ({ ...status });
export function syncNitroBoard(client){
  if(!running) running=publish(client).then(managed=>{
    status={ state:'ready', at:Date.now() };
    return managed;
  }).catch(error=>{
    const known=['PRIVATE_CHANNEL_REQUIRED','EMOJI_NOT_READY','WRONG_AUTHOR'];
    const reason=known.includes(error.message)?error.message:Number(error.code)||'SYNC_FAILED';
    status={ state:'error', reason, at:Date.now() };
    throw error;
  }).finally(()=>{running=null});
  return running;
}
async function publish(client){
  const c=await client.channels.fetch(channelId,{force:true});
  if(!privateChannel(c)) throw Error('PRIVATE_CHANNEL_REQUIRED');
  if (!getSetting('firstScan')) putSetting('firstScan',String(Date.now()));
  const data=scanNitro();
  const payload=render(data);
  if(!payload.embeds[0].description.includes('cenar_ui')||payload.components[0].toJSON().components.some(b=>!b.emoji)) throw Error('EMOJI_NOT_READY');
  const digest=hash(payload);
  const old=getSetting('board');
  let msg=old && await c.messages.fetch({message:old,force:true}).catch(e=>{if(e.code!==10008)throw e;return null});
  if(!msg) msg=(await c.messages.fetch({limit:50})).find(m=>m.author.id===client.user.id&&m.embeds[0]?.title===title);
  if(!msg) msg=await c.send({...payload,nonce:'n12:'+channelId,enforceNonce:true});
  else if(msg.author.id!==client.user.id) throw Error('WRONG_AUTHOR');
  else if(!old||digest!==getSetting('hash')||msg.embeds[0]?.description!==payload.embeds[0].description) await msg.edit(payload);
  if(old!==msg.id) putSetting('board',msg.id);
  if(digest!==getSetting('hash')) putSetting('hash',digest);
  const today=new Date(Date.now()+7*3600000).toISOString();
  const due=data.rows.filter(r=>!r.snoozed&&['late','urgent','issue','soon','week'].includes(r.stage));
  if(due.length&&Number(today.slice(11,13))>=8&&getSetting('daily')!==today.slice(0,10)){
    const day=today.slice(0,10);
    const critical=due.filter(r=>['late','urgent','issue'].includes(r.stage)).length;
    await c.send({...silent,content:`${careControls(store).icon('clock')} **${day} · Nitro** · ${due.length} việc trong tuần · **${critical} cần ưu tiên** · ${due.filter(r=>!r.owner).length} chưa nhận. [Mở bảng gia hạn](${msg.url})`,
      nonce:'n12day'+day,enforceNonce:true});
    putSetting('daily',day);
  }
  return data.managed;
}

export async function handleNitroBoard(i){
  const reply=(content)=>i.reply({...silent,content,ephemeral:true});
  if(i.guildId!==store||!privateChannel(i.channel)||!isManager(i.member,getGuildConfig(store))) return reply('Chỉ quản lý được thao tác tại kênh nội bộ.');
  const [,action,arg,rev]=i.customId.split(':');
  const data=scanNitro();
  const {button,row,icon}=careControls(store);
  if(['due','all','review'].includes(action)&&/^\d+$/.test(arg))
    return i.reply({...render(data,action,Number(arg)),ephemeral:true});
  if(action==='refresh'){
    await i.deferReply({ephemeral:true});
    await syncNitroBoard(i.client);
    return i.editReply('Đã kiểm tra lại lịch Nitro.');
  }
  const r=data.rows.find(x=>x.id===Number(arg));
  if(!r) return reply('Hồ sơ đã thay đổi. Hãy mở lại bảng.');
  if(action==='item'){
    const mine=r.owner===i.user.id;
    const transcript=/^(?:CN|CR)_\d{6}$/.test(r.code)
      ? icon('folder')+' [Xem hội thoại đơn '+r.code+'](https://cenarstore.xyz/admin/live-chat?order='+r.code+')\n'
      : '';
    const b=(a,key)=>button('n12:'+a+':'+r.id+':'+r.rev,actions[a],key);
    return i.reply({...silent,ephemeral:true,content:icon('receipt')+' '+summary(r)+'\n'+
      (r.start&&Number.isFinite(Date.parse(r.start))?'Mốc bắt đầu '+stamp(Date.parse(r.start))+'\n':'')+
      transcript+
      (r.blocked?'Cần kiểm tra đơn và hồ sơ trên trang quản trị.':r.reason?'Đối chiếu loại gói, ngày bắt đầu và số tháng đã cấp với biên nhận của nhà cung cấp.':'Kiểm tra biên nhận kỳ này trước khi cấp thêm. Chỉ xác nhận khi đã cấp đủ 2 tháng cho kỳ này.'),
      components:r.owner&&!mine?[]:[row(!mine&&b('claim','staff'),mine&&b('release','history'),
        mine&&!r.blocked&&(r.reason?b('verify','scan'):r.stage!=='active'&&b('done','shield')),
        mine&&b('issue','support'),mine&&(!r.due||r.due>Date.now())&&b('later','clock'))]});
  }
  if(!Object.hasOwn(actions,action)||r.rev!==rev) return reply('Bảng đã thay đổi. Hãy mở lại đơn.');
  if(['verify','done'].includes(action)&&i.isButton()){
    const input=new TextInputBuilder().setCustomId('months').setLabel(action==='verify'?'Số tháng chẵn 2–12, 0 nếu mua một lần':'Nhập 2 để xác nhận đã cấp thêm 2 tháng')
      .setRequired(true).setStyle(TextInputStyle.Short).setMaxLength(2);
    return i.showModal(new ModalBuilder().setCustomId(i.customId).setTitle((actions[action]+' · '+code(r)).slice(0,45))
      .addComponents(new ActionRowBuilder().addComponents(input)));
  }
  const value=i.isModalSubmit()?i.fields.getTextInputValue('months').trim():'';
  if((action==='done'&&value!=='2')||(action==='verify'&&!/^(0|2|4|6|8|10|12)$/.test(value))) return reply('Chưa xác nhận. Không thay đổi kỳ.');
  try{updateNitro(r.id,rev,i.user.id,action,Number(value));}
  catch{return reply('Không thể ghi nhận. Kiểm tra người nhận, tiến độ và số tháng rồi tải lại bảng.');}
  await reply(icon('verified')+' **'+code(r)+'** · '+actions[action]+(action==='later'?' trong tối đa 24 giờ':'')+'. Đã lưu.');
  await syncNitroBoard(i.client);
}
