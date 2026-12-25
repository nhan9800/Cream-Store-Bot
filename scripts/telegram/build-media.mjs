// Builds the Cenar animated custom-emoji pack and banners for the Telegram shop.
// Run on a workstation after changing artwork: node scripts/telegram/build-media.mjs
// Output is committed, so production never needs fonts, SVG text or ffmpeg.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import ffmpeg from 'ffmpeg-static';
import sharp from 'sharp';

const ROOT = path.resolve(import.meta.dirname, '../..');
const OUT = path.join(ROOT, 'assets/telegram');
const LUCIDE = path.join(ROOT, 'assets/emojis/ui26');
const BRANDS = path.join(OUT, 'brands');
const PREVIEW = path.join(ROOT, 'scratch/telegram');
const TAU = Math.PI * 2;
const only = new Set(process.argv.slice(2));

const COLORS = {
  mint: ['#7BE7C6', '#1FA883'], coral: ['#FFA48F', '#EF5B45'], violet: ['#B9A5FF', '#6A4DF0'],
  gold: ['#FFD98A', '#EE9B1F'], blue: ['#8CC8FF', '#2B7DEB'], pink: ['#FFB0D6', '#E3488F'],
  ink: ['#3B5A4E', '#12211B'], green: ['#8CF0A8', '#1DA851'], red: ['#FF9C9C', '#DE3344'],
};

// slot: [art, colour, motion, fallback emoji, search keywords]
export const EMOJI = {
  logo: ['cenar', 'ink', 'float', '💚', 'cenar'],
  spark: ['spark', 'gold', 'twinkle', '✨', 'spark'],
  cart: ['cart', 'mint', 'drive', '🛒', 'cart shop'],
  package: ['package', 'coral', 'hop', '📦', 'package'],
  search: ['search', 'blue', 'orbit', '🔎', 'search'],
  receipt: ['receipt', 'violet', 'float', '🧾', 'orders'],
  shield: ['shield', 'green', 'pulse', '🛡', 'warranty'],
  support: ['heart', 'pink', 'beat', '💬', 'support'],
  home: ['home', 'mint', 'hop', '🏠', 'home'],
  back: ['left', 'ink', 'nudgeLeft', '⬅️', 'back'],
  next: ['right', 'ink', 'nudgeRight', '➡️', 'next'],
  clock: ['clock', 'blue', 'tick', '⏰', 'time'],
  price: ['tag', 'gold', 'swing', '🏷', 'price'],
  qr: ['qr', 'violet', 'scan', '📱', 'qr'],
  card: ['card', 'blue', 'float', '💳', 'pay'],
  check: ['check', 'green', 'pop', '✅', 'done'],
  cross: ['cross', 'red', 'shake', '❌', 'cancel'],
  loading: ['loading', 'blue', 'spin', '⏳', 'loading'],
  gift: ['gift', 'pink', 'shake', '🎁', 'gift'],
  key: ['key', 'gold', 'swing', '🔑', 'key'],
  info: ['info', 'blue', 'pulse', '💡', 'info'],
  alert: ['alert', 'gold', 'shake', '⚠️', 'warning'],
  rocket: ['rocket', 'coral', 'launch', '🚀', 'fast'],
  star: ['star', 'gold', 'twinkle', '⭐️', 'star'],
  globe: ['link', 'mint', 'float', '🌐', 'website'],
  refresh: ['refresh', 'mint', 'spin', '🔄', 'refresh'],
  tools: ['settings', 'ink', 'spin', '🧰', 'tools'],
  book: ['book', 'coral', 'float', '📚', 'learning'],
  brain: ['brain', 'violet', 'beat', '🤖', 'ai'],
  vpn: ['lock', 'green', 'hop', '🔐', 'vpn'],
  chatgpt: ['openai', 'ink', 'slowSpin', '🟢', 'chatgpt'],
  claude: ['claude', 'coral', 'slowSpin', '🟠', 'claude'],
  gemini: ['gemini', 'blue', 'twinkle', '🔷', 'gemini'],
  capcut: ['capcut', 'ink', 'float', '🎬', 'capcut'],
  adobe: ['adobe', 'red', 'float', '🎨', 'adobe'],
  grok: ['x', 'ink', 'pulse', '⚫️', 'grok'],
  perplexity: ['perplexity', 'mint', 'slowSpin', '🔮', 'perplexity'],
  discord: ['discord', 'violet', 'hop', '👾', 'discord'],
};

const ease = x => x < 0.5 ? 4 * x ** 3 : 1 - (-2 * x + 2) ** 3 / 2;
// Every motion starts and ends in the same pose, so each emoji loops cleanly.
const MOTION = {
  float: t => ({ y: -5 * Math.sin(TAU * t) }),
  hop: t => { const j = t < 0.5 ? Math.sin(Math.PI * t * 2) : 0; return { y: -11 * j, sy: 1 + 0.06 * j - (t > 0.5 && t < 0.62 ? 0.1 * Math.sin(Math.PI * (t - 0.5) / 0.12) : 0) }; },
  pulse: t => ({ s: 1 + 0.1 * Math.sin(TAU * t) ** 2 }),
  beat: t => ({ s: 1 + 0.17 * (Math.exp(-(((t - 0.18) / 0.06) ** 2)) + 0.7 * Math.exp(-(((t - 0.38) / 0.06) ** 2))) }),
  twinkle: t => ({ s: 1 + 0.14 * Math.sin(TAU * t), r: 14 * Math.sin(TAU * t) }),
  spin: t => ({ r: 360 * ease(t) }),
  slowSpin: t => ({ r: 360 * t }),
  swing: t => ({ r: 15 * Math.sin(TAU * t) * (1 - 0.3 * t * (1 - t)) }),
  shake: t => ({ r: t < 0.6 ? 13 * Math.sin(TAU * t * 5) * Math.sin(Math.PI * t / 0.6) : 0 }),
  nudgeLeft: t => ({ x: -9 * Math.sin(Math.PI * t) ** 2 }),
  nudgeRight: t => ({ x: 9 * Math.sin(Math.PI * t) ** 2 }),
  orbit: t => ({ x: 7 * Math.sin(TAU * t), y: 7 * Math.cos(TAU * t) }),
  tick: t => ({ r: 360 * (Math.floor(t * 8) + Math.min(1, (t * 8 % 1) * 4)) / 8 }),
  drive: t => { const x = t < 0.5 ? 70 * ease(t * 2) ** 2 : -70 * (1 - ease(t * 2 - 1)) ** 2; return { x, r: t < 0.5 ? -4 * Math.sin(Math.PI * t * 2) : 0 }; },
  launch: t => { const u = t < 0.55 ? ease(t / 0.55) ** 2 : -((1 - ease((t - 0.55) / 0.45)) ** 2); return { x: 62 * u, y: -62 * u }; },
  pop: t => ({ s: t < 0.35 ? 1 + 0.26 * Math.sin(Math.PI * t / 0.35) : 1, r: t < 0.35 ? -8 * Math.sin(TAU * t / 0.35) : 0 }),
  scan: () => ({}),
};

function art(name) {
  if (name === 'cenar') {
    return `<image href="data:image/png;base64,${fs.readFileSync(path.join(BRANDS, 'cenar-mark.png')).toString('base64')}" x="-36" y="-36" width="72" height="72"/>`;
  }
  const brand = path.join(BRANDS, `${name}.svg`);
  if (fs.existsSync(brand)) {
    const svg = fs.readFileSync(brand, 'utf8');
    const [, , w, h] = /viewBox="([\d.-]+)[ ,]+([\d.-]+)[ ,]+([\d.]+)[ ,]+([\d.]+)"/.exec(svg).slice(1).reduce((a, v) => [...a, Number(v)], []);
    const scale = 56 / Math.max(w, h);
    const body = svg.replace(/^[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '').replace(/<title>[\s\S]*?<\/title>/g, '');
    const rule = /fill-rule="evenodd"/.test(svg) ? 'fill-rule="evenodd"' : '';
    return `<g transform="scale(${scale}) translate(${-w / 2} ${-h / 2})" fill="#fff" ${rule}>${body.replace(/fill="(?!none|url)[^"]*"/g, 'fill="#fff"')}</g>`;
  }
  const svg = fs.readFileSync(path.join(LUCIDE, `cenar_ui26_${name}.svg`), 'utf8');
  const glyph = /<g transform="translate\(25 25\) scale\(3\.25\)"[^>]*>([\s\S]*)<\/g><\/svg>/.exec(svg)[1];
  return `<g transform="scale(2.55) translate(-12 -12)" fill="none" stroke="#fff" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round">${glyph}</g>`;
}

export function emojiFrame(slot, t) {
  const [name, colour, motion] = EMOJI[slot];
  const [light, dark] = COLORS[colour];
  const { x = 0, y = 0, r = 0, s = 1, sy = 1 } = MOTION[motion](t);
  const shine = -70 + 270 * Math.min(1, t * 1.5);
  const scan = motion === 'scan' ? `<rect x="22" y="${26 + 45 * (0.5 - 0.5 * Math.cos(TAU * t))}" width="56" height="4" rx="2" fill="#FFE08A"/>` : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="100" height="100" viewBox="0 0 100 100">
    <defs><linearGradient id="g" x1="0" y1="0" x2=".7" y2="1"><stop offset="0" stop-color="${light}"/><stop offset="1" stop-color="${dark}"/></linearGradient>
    <linearGradient id="s"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".5" stop-color="#fff" stop-opacity=".45"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>
    <clipPath id="c"><rect x="4" y="4" width="92" height="92" rx="28"/></clipPath></defs>
    <rect x="4" y="4" width="92" height="92" rx="28" fill="url(#g)"/>
    <g clip-path="url(#c)"><rect x="${shine}" y="-20" width="34" height="140" fill="url(#s)" transform="rotate(20 50 50)"/>
    <g transform="translate(${50 + x} ${50 + y}) rotate(${r}) scale(${s} ${s * sy})">${art(name)}</g>${scan}</g>
    <rect x="6" y="6" width="88" height="88" rx="26" fill="none" stroke="#fff" stroke-opacity=".28" stroke-width="3"/></svg>`;
}

function encode(args, frames, file) {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', ...args, file]);
    let log = '';
    child.stderr.on('data', chunk => { log += chunk; });
    child.on('error', reject);
    child.on('close', code => code ? reject(new Error(log.slice(-800))) : resolve());
    (async () => {
      for await (const frame of frames) if (!child.stdin.write(frame)) await new Promise(ok => child.stdin.once('drain', ok));
      child.stdin.end();
    })().catch(reject);
  });
}

async function buildEmoji(slot) {
  const count = 60; // 2 s at 30 fps; Telegram allows 3 s, 30 fps, 100x100, no audio.
  async function* frames() {
    for (let i = 0; i < count; i++) yield sharp(Buffer.from(emojiFrame(slot, i / count))).ensureAlpha().raw().toBuffer();
  }
  const file = path.join(OUT, 'emoji', `${slot}.webm`);
  await encode(['-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', '100x100', '-r', '30', '-i', '-',
    '-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p', '-b:v', '0', '-crf', '28', '-an', '-row-mt', '1', '-auto-alt-ref', '0'], frames(), file);
  const size = fs.statSync(file).size;
  if (size > 256 * 1024) throw new Error(`${slot} is larger than Telegram allows`);
  return size;
}

const W = 960, H = 540;
const icon = (slot, x, y, size, t) => {
  const inner = emojiFrame(slot, t).replace(/<svg[^>]*>/, '').replace('</svg>', '')
    .replace(/id="([gsc])"/g, `id="$1-${slot}"`).replace(/url\(#([gsc])\)/g, `url(#$1-${slot})`);
  return `<g transform="translate(${x - size / 2} ${y - size / 2}) scale(${size / 100})">${inner}</g>`;
};
const backdrop = (t, a, b) => `<defs><radialGradient id="a"><stop offset="0" stop-color="${a}" stop-opacity=".5"/><stop offset="1" stop-color="${a}" stop-opacity="0"/></radialGradient>
  <radialGradient id="b"><stop offset="0" stop-color="${b}" stop-opacity=".42"/><stop offset="1" stop-color="${b}" stop-opacity="0"/></radialGradient></defs>
  <rect width="${W}" height="${H}" fill="#0C1712"/>
  <circle cx="${220 + 70 * Math.sin(TAU * t)}" cy="${170 + 50 * Math.cos(TAU * t)}" r="360" fill="url(#a)"/>
  <circle cx="${790 + 60 * Math.cos(TAU * t)}" cy="${420 + 50 * Math.sin(TAU * t)}" r="330" fill="url(#b)"/>`;
const FONT = `font-family="Segoe UI, Arial, sans-serif"`;
const mark = (cx, cy, size) => `<image href="data:image/png;base64,${fs.readFileSync(path.join(BRANDS, 'cenar-mark.png')).toString('base64')}" x="${cx - size / 2}" y="${cy - size / 2}" width="${size}" height="${size}"/>`;

function homeFrame(t) {
  const around = ['chatgpt', 'claude', 'gemini', 'capcut', 'adobe', 'grok', 'vpn', 'perplexity'];
  const cx = 710, cy = 262;
  // One full turn per loop, while each tile keeps its own two-second motion.
  const tiles = around.map((slot, i) => {
    const a = TAU * (i / around.length + t);
    return icon(slot, cx + 178 * Math.cos(a), cy + 160 * Math.sin(a), 74, (t * 5) % 1);
  }).join('');
  const particles = Array.from({ length: 22 }, (_, i) => {
    const x = (i * 137.5) % W, base = (i * 91.3) % H, y = ((base - t * H * (2 + i % 3)) % H + H) % H;
    return `<circle cx="${x}" cy="${y}" r="${1.4 + i % 3}" fill="${i % 3 ? '#7BE7C6' : '#FF8A75'}" opacity="${0.15 + 0.3 * Math.sin(Math.PI * y / H)}"/>`;
  }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${W}" height="${H}">${backdrop(t, '#1FA883', '#EF5B45')}${particles}
    <ellipse cx="${cx}" cy="${cy}" rx="178" ry="160" fill="none" stroke="#7BE7C6" stroke-opacity=".22" stroke-width="2" stroke-dasharray="6 10" stroke-dashoffset="${-32 * t}"/>
    ${tiles}${mark(cx, cy + 7 * Math.sin(TAU * t * 3), 188)}
    <g ${FONT}><rect x="58" y="112" width="212" height="42" rx="21" fill="#7BE7C6" fill-opacity=".14" stroke="#7BE7C6" stroke-opacity=".5"/>
    <text x="164" y="140" font-size="20" font-weight="700" fill="#A6F3DB" text-anchor="middle" letter-spacing="3">AUTO BUY</text>
    <text x="56" y="232" font-size="78" font-weight="800" fill="#FFF7EA">Cenar</text><text x="56" y="312" font-size="78" font-weight="800" fill="#FF8A75">Store</text>
    <text x="58" y="366" font-size="25" font-weight="600" fill="#DCEBE4">Chọn gói · Quét QR</text>
    <text x="58" y="402" font-size="25" font-weight="600" fill="#DCEBE4">Nhận hàng ngay trong chat</text></g>
    <rect x="58" y="436" width="250" height="5" rx="2.5" fill="#fff" fill-opacity=".12"/>
    <rect x="${58 + 170 * (0.5 - 0.5 * Math.cos(TAU * t * 3))}" y="436" width="80" height="5" rx="2.5" fill="#7BE7C6"/></svg>`;
}

function doneFrame(t) {
  const burst = Array.from({ length: 40 }, (_, i) => {
    const a = i * 2.39996, reach = 130 + (i * 47) % 260, p = Math.min(1, t * 1.7), d = reach * (1 - (1 - p) ** 3);
    const x = W / 2 + d * 1.35 * Math.cos(a), y = 205 + d * 0.85 * Math.sin(a) + 130 * p * p;
    const colour = ['#7BE7C6', '#FF8A75', '#FFD98A', '#B9A5FF', '#FFB0D6'][i % 5];
    return `<rect x="${x - 6}" y="${y - 4}" width="13" height="8" rx="2" fill="${colour}" opacity="${Math.max(0, 1 - p ** 3)}" transform="rotate(${(i * 40 + 500 * t) % 360} ${x} ${y})"/>`;
  }).join('');
  const ring = (t * 2) % 1;
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${W}" height="${H}">${backdrop(t, '#1DA851', '#6A4DF0')}
    <circle cx="${W / 2}" cy="205" r="${92 + 90 * ring}" fill="none" stroke="#8CF0A8" stroke-width="${5 * (1 - ring)}" opacity="${0.6 * (1 - ring)}"/>${burst}
    ${icon('check', W / 2, 205, 170, t)}
    <g ${FONT} text-anchor="middle"><text x="${W / 2}" y="385" font-size="54" font-weight="800" fill="#FFF7EA">Đã giao hàng</text>
    <text x="${W / 2}" y="432" font-size="25" font-weight="600" fill="#BFE9DA">Cảm ơn bạn đã chọn Cenar Store</text></g></svg>`;
}

function workFrame(t) {
  const steps = [['card', 250, 'Đã thanh toán'], ['package', 480, 'Đang lấy hàng'], ['gift', 710, 'Giao vào chat']];
  const run = 250 + 460 * t;
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${W}" height="${H}">${backdrop(t, '#2B7DEB', '#EF5B45')}
    <g ${FONT} text-anchor="middle"><text x="${W / 2}" y="110" font-size="46" font-weight="800" fill="#FFF7EA">Đang chuẩn bị hàng</text>
    <line x1="250" y1="275" x2="710" y2="275" stroke="#fff" stroke-opacity=".16" stroke-width="8" stroke-linecap="round"/>
    <line x1="250" y1="275" x2="${run}" y2="275" stroke="#7BE7C6" stroke-width="8" stroke-linecap="round" opacity="${Math.min(1, (1 - t) * 6)}"/>
    <circle cx="${run}" cy="275" r="11" fill="#fff" opacity="${Math.min(1, t * 8, (1 - t) * 8)}"/>
    ${steps.map(([slot, x, label]) => `${icon(slot, x, 275, 128, (t * 2) % 1)}<text x="${x}" y="385" font-size="24" font-weight="700" fill="#DCEBE4">${label}</text>`).join('')}
    <text x="${W / 2}" y="462" font-size="23" font-weight="600" fill="#9FBFB2">Hàng sẽ tự gửi vào đây, bạn không cần làm gì thêm</text></g></svg>`;
}

async function buildAvatar() {
  const frames = async function* () {
    for (let i = 0; i < 90; i++) {
      const t = i / 90;
      yield sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="640" height="640"><g transform="scale(1.19)">${backdrop(t, '#1FA883', '#EF5B45')}</g>
        <circle cx="320" cy="320" r="${212 + 12 * Math.sin(TAU * t)}" fill="none" stroke="#7BE7C6" stroke-opacity=".3" stroke-width="4" stroke-dasharray="14 18" stroke-dashoffset="${-64 * t}"/>
        ${mark(320, 320 + 9 * Math.sin(TAU * t), 330)}</svg>`)).extract({ left: 0, top: 0, width: 640, height: 640 }).flatten({ background: '#0C1712' }).removeAlpha().raw().toBuffer();
    }
  };
  await encode(['-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', '640x640', '-r', '30', '-i', '-', '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    '-crf', '22', '-preset', 'slow', '-movflags', '+faststart', '-an'], frames(), path.join(OUT, 'avatar.mp4'));
}

async function buildBanner(name, frame, seconds) {
  const count = seconds * 30;
  async function* frames() {
    for (let i = 0; i < count; i++) yield sharp(Buffer.from(frame(i / count))).flatten().removeAlpha().raw().toBuffer();
  }
  await encode(['-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${W}x${H}`, '-r', '30', '-i', '-', '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    '-crf', '21', '-preset', 'slow', '-movflags', '+faststart', '-an'], frames(), path.join(OUT, `${name}.mp4`));
  await sharp(Buffer.from(frame(0.25))).png().toFile(path.join(PREVIEW, `${name}.png`));
}

// The QR is drawn over this frame at runtime; all lettering is already pixels.
async function buildQrFrame() {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="900" height="1080">
    <defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#123528"/><stop offset="1" stop-color="#0C1712"/></linearGradient>
    <radialGradient id="r"><stop offset="0" stop-color="#EF5B45" stop-opacity=".4"/><stop offset="1" stop-color="#EF5B45" stop-opacity="0"/></radialGradient></defs>
    <rect width="900" height="1080" fill="url(#bg)"/><circle cx="820" cy="980" r="380" fill="url(#r)"/>
    ${mark(110, 104, 116)}<g ${FONT}><text x="188" y="98" font-size="46" font-weight="800" fill="#FFF7EA">Cenar <tspan fill="#FF8A75">Store</tspan></text>
    <text x="190" y="138" font-size="24" font-weight="600" fill="#A6F3DB">Quét bằng ứng dụng ngân hàng</text>
    <rect x="110" y="196" width="680" height="680" rx="44" fill="#fff"/><rect x="104" y="190" width="692" height="692" rx="50" fill="none" stroke="#7BE7C6" stroke-width="5"/>
    <text x="450" y="950" font-size="32" font-weight="700" fill="#FFF7EA" text-anchor="middle">Số tiền và nội dung đã điền sẵn</text>
    <text x="450" y="1000" font-size="25" font-weight="600" fill="#BFE9DA" text-anchor="middle">Giữ nguyên nội dung để hệ thống tự xác nhận</text></g></svg>`;
  await sharp(Buffer.from(svg)).png({ compressionLevel: 9, palette: true }).toFile(path.join(OUT, 'qr-frame.png'));
}

async function contactSheet() {
  const slots = Object.keys(EMOJI), columns = 10, rows = Math.ceil(slots.length / columns);
  const cells = await Promise.all(slots.map(async (slot, i) => ({ input: await sharp(Buffer.from(emojiFrame(slot, 0.12))).png().toBuffer(),
    left: 10 + (i % columns) * 110, top: 10 + Math.floor(i / columns) * 110 })));
  await sharp({ create: { width: columns * 110 + 10, height: rows * 110 + 10, channels: 4, background: '#17212B' } }).composite(cells).png().toFile(path.join(PREVIEW, 'emoji.png'));
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  fs.mkdirSync(path.join(OUT, 'emoji'), { recursive: true });
  fs.mkdirSync(PREVIEW, { recursive: true });
  const slots = Object.keys(EMOJI).filter(slot => !only.size || only.has(slot));
  let total = 0;
  for (let i = 0; i < slots.length; i += 8) {
    for (const size of await Promise.all(slots.slice(i, i + 8).map(buildEmoji))) total += size;
  }
  fs.writeFileSync(path.join(OUT, 'emoji.json'), `${JSON.stringify(Object.fromEntries(Object.entries(EMOJI)
    .map(([slot, [, , , emoji, keywords]]) => [slot, { emoji, keywords }])), null, 2)}\n`);
  if (!only.size || only.has('home')) await buildBanner('home', homeFrame, 10);
  if (!only.size || only.has('done')) await buildBanner('done', doneFrame, 3);
  if (!only.size || only.has('work')) await buildBanner('work', workFrame, 4);
  if (!only.size || only.has('avatar')) await buildAvatar();
  if (!only.size || only.has('qr-frame')) await buildQrFrame();
  await contactSheet();
  console.log(`emoji=${slots.length} bytes=${total}`);
}
