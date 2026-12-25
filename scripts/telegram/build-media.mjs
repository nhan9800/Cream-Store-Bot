// Builds the Cenar animated custom-emoji pack and banners for the Telegram shop.
// Run on a workstation after changing artwork:
//   node scripts/telegram/build-media.mjs --modules <node_modules with three 0.179 and playwright-core> [name…]
// The 3D models live in studio.js. The output is committed, so production never
// needs a browser, fonts or ffmpeg.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import ffmpeg from 'ffmpeg-static';
import sharp from 'sharp';
import { openStudio } from './studio-browser.mjs';

const ROOT = path.resolve(import.meta.dirname, '../..');
const OUT = path.join(ROOT, 'assets/telegram');
const PREVIEW = path.join(ROOT, 'scratch/telegram');
const TAU = Math.PI * 2, FPS = 30, LOOP = 2.4, PAGES = 4;

// slot: [ordinary emoji shown when animation is unavailable, search keywords]
export const EMOJI = {
  logo: ['💖', 'cenar'], spark: ['✨', 'spark'], cart: ['🛒', 'cart shop'], package: ['📦', 'package'], search: ['🔎', 'search'],
  receipt: ['🧾', 'orders'], shield: ['🛡', 'warranty'], support: ['💬', 'support'], home: ['🏠', 'home'], back: ['⬅️', 'back'], next: ['➡️', 'next'],
  clock: ['⏰', 'time'], price: ['💰', 'price'], qr: ['📱', 'qr'], card: ['💳', 'pay'], check: ['✅', 'done'], cross: ['❌', 'cancel'], loading: ['⏳', 'loading'],
  gift: ['🎁', 'gift'], key: ['🔑', 'key'], info: ['💡', 'info'], alert: ['⚠️', 'warning'], rocket: ['🚀', 'fast'], star: ['⭐️', 'star'], party: ['🎉', 'party'],
  globe: ['🌐', 'website'], refresh: ['🔄', 'refresh'], tools: ['⚙️', 'tools'], book: ['🎓', 'learning'], brain: ['🤖', 'ai'], vpn: ['🔐', 'vpn'],
  minus: ['➖', 'less'], plus: ['➕', 'more'], like: ['👍', 'received'],
  chatgpt: ['🟢', 'chatgpt'], claude: ['🟠', 'claude'], gemini: ['🔷', 'gemini'], capcut: ['🎬', 'capcut'], adobe: ['🎨', 'adobe'], grok: ['⚫️', 'grok'],
  perplexity: ['🔮', 'perplexity'], discord: ['👾', 'discord'],
  // CENAR in mint, STORE in coral. Shown only as a set; otherwise the name is plain text.
  name_1: ['🍀', 'c'], name_2: ['🌿', 'e'], name_3: ['🌱', 'n'], name_4: ['🍃', 'a'], name_5: ['🌳', 'r'],
  name_6: ['🌹', 's'], name_7: ['🌺', 't'], name_8: ['🌸', 'o'], name_9: ['🌷', 'r'], name_10: ['💐', 'e'],
};

// ── Encoding ──────────────────────────────────────────────────────────────
/** Colour under transparent pixels follows the nearest edge, so VP9 leaves no dark fringe. */
async function emojiPixels(png) {
  const raw = await sharp(png).resize(100, 100, { kernel: 'lanczos3' }).ensureAlpha().raw().toBuffer();
  const spread = await sharp(raw, { raw: { width: 100, height: 100, channels: 4 } }).blur(5).raw().toBuffer();
  for (let i = 0; i < raw.length; i += 4) if (raw[i + 3] < 3) { raw[i + 3] = 0; raw[i] = spread[i]; raw[i + 1] = spread[i + 1]; raw[i + 2] = spread[i + 2]; }
  return raw;
}
function encode(options, frames, file) {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', ...options, file]);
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
const rawInput = (format, width, height) => ['-f', 'rawvideo', '-pix_fmt', format, '-s', `${width}x${height}`, '-r', String(FPS), '-i', '-'];

/** Telegram refuses the whole pack when one animated emoji is larger, although video stickers may be 256 KB. */
export const EMOJI_BYTES = 64 * 1024;

async function buildEmoji(studio, slot) {
  const count = Math.round(LOOP * FPS), file = path.join(OUT, 'emoji', `${slot}.webm`), frames = [];
  await studio.icon(slot, 384);
  let next = studio.frame(0);
  for (let i = 0; i < count; i++) { const png = await next; if (i + 1 < count) next = studio.frame((i + 1) / count); frames.push(await emojiPixels(png)); }
  // The lowest CRF, so the best picture, that still fits.
  let low = 20, high = 63, best = null;
  const size = async crf => {
    await encode([...rawInput('rgba', 100, 100), '-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p', '-b:v', '0', '-crf', String(crf), '-deadline', 'best', '-cpu-used', '0', '-g', String(count), '-an', '-auto-alt-ref', '0'], frames, file);
    return fs.statSync(file).size;
  };
  while (low <= high) {
    const crf = Math.floor((low + high) / 2), bytes = await size(crf);
    if (bytes <= EMOJI_BYTES) { best = { crf, bytes }; high = crf - 1; } else low = crf + 1;
  }
  if (!best) throw new Error(`${slot} is larger than Telegram allows`);
  await size(best.crf);
  console.log(slot, `crf=${best.crf}`, `bytes=${best.bytes}`);
  return best.bytes;
}

// ── Banners: background, 3D layer, lettering ─────────────────────────────────
const W = 960, H = 540;
const LOGO = `data:image/png;base64,${(await sharp(path.join(OUT, 'brands/cenar-logo.png')).resize(960, 960, { kernel: 'lanczos3' }).sharpen({ sigma: 1.2 }).png().toBuffer()).toString('base64')}`;
const FONT = 'font-family="Segoe UI, Arial, sans-serif"';
const svg = (body, width = W, height = H) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${body}</svg>`);
const pool = (cx, cy, rx, opacity = 0.42) => `<ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${rx * 0.17}" fill="url(#pool)" opacity="${opacity}"/>`;
const backdrop = (t, a, b) => `<defs><radialGradient id="a"><stop offset="0" stop-color="${a}" stop-opacity=".55"/><stop offset="1" stop-color="${a}" stop-opacity="0"/></radialGradient>
  <radialGradient id="b"><stop offset="0" stop-color="${b}" stop-opacity=".45"/><stop offset="1" stop-color="${b}" stop-opacity="0"/></radialGradient>
  <radialGradient id="pool"><stop offset="0" stop-color="#000" stop-opacity=".9"/><stop offset="1" stop-color="#000" stop-opacity="0"/></radialGradient>
  <linearGradient id="base" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#10261D"/><stop offset="1" stop-color="#0A1210"/></linearGradient></defs>
  <rect width="${W}" height="${H}" fill="url(#base)"/>
  <circle cx="${220 + 70 * Math.sin(TAU * t)}" cy="${150 + 50 * Math.cos(TAU * t)}" r="380" fill="url(#a)"/>
  <circle cx="${780 + 60 * Math.cos(TAU * t)}" cy="${430 + 50 * Math.sin(TAU * t)}" r="350" fill="url(#b)"/>`;
const dust = (t, count) => Array.from({ length: count }, (_, i) => {
  const x = (i * 137.5) % W, y = (((i * 91.3) % H - t * H * (2 + i % 3)) % H + H) % H;
  return `<circle cx="${x}" cy="${y}" r="${1.4 + i % 3}" fill="${i % 3 ? '#7BE7C6' : '#FFC98A'}" opacity="${0.12 + 0.3 * Math.sin(Math.PI * y / H)}"/>`;
}).join('');

const newsBanner = (title, line, warm = '#EF5B45') => ({ seconds: LOOP, height: 420, back: t => `${backdrop(t, '#1FA883', warm)}${dust(t, 18)}${pool(712, 376, 190, 0.6)}`,
  front: () => `<g ${FONT}><rect x="56" y="92" width="214" height="42" rx="21" fill="#7BE7C6" fill-opacity=".14" stroke="#7BE7C6" stroke-opacity=".55"/>
    <text x="164" y="120" font-size="20" font-weight="700" fill="#A6F3DB" text-anchor="middle" letter-spacing="2">CENAR STORE</text>
    <text x="54" y="232" font-size="78" font-weight="800" fill="#FFF7EA">${title}</text><text x="57" y="296" font-size="27" font-weight="600" fill="#DCEBE4">${line}</text></g>` });
const VIDEOS = {
  news: newsBanner('Thông báo', 'Tin mới từ shop'), 'news-sale': newsBanner('Ưu đãi', 'Giá tốt tại Cenar Store', '#FF5F8A'),
  'news-new': newsBanner('Hàng mới', 'Vừa có tại Cenar Store', '#6A4DF0'), 'news-note': newsBanner('Lưu ý', 'Bạn đọc giúp shop nhé', '#F2A33A'),
  home: { seconds: 10, back: t => `${backdrop(t, '#1FA883', '#EF5B45')}${dust(t, 24)}${pool(702, 470, 240, 0.6)}`,
    front: () => `<g ${FONT}><rect x="56" y="98" width="196" height="42" rx="21" fill="#7BE7C6" fill-opacity=".14" stroke="#7BE7C6" stroke-opacity=".55"/>
      <text x="155" y="126" font-size="20" font-weight="700" fill="#A6F3DB" text-anchor="middle" letter-spacing="3">BẢNG GIÁ</text>
      <text x="54" y="220" font-size="80" font-weight="800" fill="#FFF7EA">Cenar</text><text x="54" y="302" font-size="80" font-weight="800" fill="#FF8A75">Store</text>
      <text x="57" y="356" font-size="25" font-weight="600" fill="#DCEBE4">Xem gói và giá mới nhất</text><text x="57" y="392" font-size="25" font-weight="600" fill="#DCEBE4">Đặt hàng trên website</text></g>` },
  work: { seconds: 4.8, back: t => {
    const run = 220 + 260 * ((t * 2) % 1), u = (t * 2) % 1;
    return `${backdrop(t, '#2B7DEB', '#EF5B45')}${dust(t, 14)}<line x1="220" y1="258" x2="740" y2="258" stroke="#fff" stroke-opacity=".14" stroke-width="8" stroke-linecap="round"/>
      <line x1="220" y1="258" x2="${run}" y2="258" stroke="#7BE7C6" stroke-width="8" stroke-linecap="round" opacity="${Math.min(1, (1 - u) * 6)}"/>${[220, 480, 740].map(x => pool(x, 346, 78)).join('')}`; },
  front: () => `<g ${FONT} text-anchor="middle"><text x="480" y="108" font-size="46" font-weight="800" fill="#FFF7EA">Shop đang chuẩn bị hàng</text>
      ${[[220, 'Đã thanh toán'], [480, 'Shop chuẩn bị'], [740, 'Giao vào chat']].map(([x, text]) => `<text x="${x}" y="402" font-size="25" font-weight="700" fill="#FFF7EA">${text}</text>`).join('')}
      <text x="480" y="470" font-size="24" font-weight="600" fill="#BFE9DA">Shop sẽ gửi hàng vào chat này</text></g>` },
  done: { seconds: LOOP, back: t => `${backdrop(t, '#1DA851', '#6A4DF0')}${Array.from({ length: 46 }, (_, i) => {
    const a = i * 2.39996, reach = 130 + (i * 47) % 260, p = Math.min(1, t * 1.6), d = reach * (1 - (1 - p) ** 3), x = W / 2 + d * 1.4 * Math.cos(a), y = 200 + d * 0.85 * Math.sin(a) + 130 * p * p;
    return `<rect x="${x - 6}" y="${y - 4}" width="14" height="9" rx="2.5" fill="${['#7BE7C6', '#FF8A75', '#FFD98A', '#B9A5FF', '#FFB0D6'][i % 5]}" opacity="${Math.max(0, 1 - p ** 3)}" transform="rotate(${(i * 40 + 500 * t) % 360} ${x} ${y})"/>`; }).join('')}${pool(480, 330, 170)}`,
  front: () => `<g ${FONT} text-anchor="middle"><text x="480" y="412" font-size="56" font-weight="800" fill="#FFF7EA">Đã giao hàng</text>
      <text x="480" y="460" font-size="25" font-weight="600" fill="#BFE9DA">Cảm ơn bạn đã chọn Cenar Store</text></g>` },
  order: { seconds: LOOP, height: 420, back: t => `${backdrop(t, '#1FA883', '#EF5B45')}${dust(t, 18)}${pool(700, 372, 190, 0.6)}`,
    front: () => `<g ${FONT}><rect x="56" y="82" width="214" height="42" rx="21" fill="#7BE7C6" fill-opacity=".14" stroke="#7BE7C6" stroke-opacity=".55"/>
      <text x="164" y="110" font-size="20" font-weight="700" fill="#A6F3DB" text-anchor="middle" letter-spacing="2">CENAR STORE</text>
      <text x="54" y="218" font-size="80" font-weight="800" fill="#FFF7EA">Đơn mới</text>
      <text x="57" y="278" font-size="27" font-weight="600" fill="#DCEBE4">Website, Discord, Telegram</text>
      <text x="57" y="318" font-size="27" font-weight="600" fill="#DCEBE4">Cảm ơn bạn đã chọn shop!</text></g>` },
  // The bot's profile picture is the shop logo itself, breathing slowly under a few sparkles.
  avatar: { seconds: LOOP * 2, width: 640, height: 640, flat: true, front: () => '', back: t => {
    const size = 640 * (1.02 + 0.02 * Math.sin(TAU * t)), at = (640 - size) / 2;
    return `<image href="${LOGO}" x="${at}" y="${at}" width="${size}" height="${size}"/>${[[430, 92, 26, 0], [120, 168, 20, 0.3], [548, 252, 22, 0.55], [92, 372, 18, 0.75], [520, 470, 24, 0.15]].map(([x, y, r, from]) => {
      const p = (t * 2 - from + 2) % 1, k = p < 0.45 ? Math.sin(Math.PI * p / 0.45) * r : 0;
      return k > 0.5 ? `<path transform="translate(${x} ${y}) scale(${k})" d="M0 -1Q.12 -.12 1 0Q.12 .12 0 1Q-.12 .12 -1 0Q-.12 -.12 0 -1Z" fill="#fff"/>` : ''; }).join('')}`; } },
};
async function buildVideo(studios, name) {
  const { seconds, back, front, flat = false, width = W, height = H } = VIDEOS[name], count = Math.round(seconds * FPS), lettering = svg(front(), width, height);
  if (!flat) await Promise.all(studios.map(studio => studio.scene(name)));
  const render = async i => {
    const t = i / count, layers = flat ? [] : [{ input: await sharp(await studios[i % studios.length].frame(t)).resize(width, height, { kernel: 'lanczos3' }).png({ compressionLevel: 1 }).toBuffer() }];
    return sharp(svg(back(t), width, height)).extract({ left: 0, top: 0, width, height }).composite([...layers, { input: lettering }]).flatten({ background: '#0C1712' }).removeAlpha().raw().toBuffer();
  };
  async function* frames() {
    const queue = [];
    for (let i = 0; i < count; i++) { queue.push(render(i)); if (queue.length >= studios.length * 2) yield await queue.shift(); }
    while (queue.length) yield await queue.shift();
  }
  await encode([...rawInput('rgb24', width, height), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '21', '-preset', 'slow', '-movflags', '+faststart', '-an'], frames(), path.join(OUT, `${name}.mp4`));
  await sharp(await render(Math.floor(count * 0.32)), { raw: { width, height, channels: 3 } }).png().toFile(path.join(PREVIEW, `${name}.png`));
}

// The QR is drawn over this frame at runtime; all lettering is already pixels.
async function buildQrFrame(studio) {
  const icon = async (slot, t, size) => { await studio.icon(slot, size * 2); return sharp(await studio.frame(t)).resize(size).png().toBuffer(); };
  const back = svg(`<defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#14402F"/><stop offset="1" stop-color="#0A1210"/></linearGradient>
    <radialGradient id="r"><stop offset="0" stop-color="#EF5B45" stop-opacity=".4"/><stop offset="1" stop-color="#EF5B45" stop-opacity="0"/></radialGradient></defs>
    <rect width="900" height="1080" fill="url(#bg)"/><circle cx="820" cy="980" r="380" fill="url(#r)"/><g ${FONT}><text x="194" y="96" font-size="46" font-weight="800" fill="#FFF7EA">Cenar <tspan fill="#FF8A75">Store</tspan></text>
    <text x="196" y="138" font-size="24" font-weight="600" fill="#A6F3DB">Quét bằng ứng dụng ngân hàng</text>
    <rect x="110" y="196" width="680" height="680" rx="44" fill="#fff"/><rect x="104" y="190" width="692" height="692" rx="50" fill="none" stroke="#FFC75A" stroke-width="6"/>
    <text x="450" y="950" font-size="32" font-weight="700" fill="#FFF7EA" text-anchor="middle">Số tiền và nội dung đã điền sẵn</text>
    <text x="450" y="1000" font-size="25" font-weight="600" fill="#BFE9DA" text-anchor="middle">Giữ nguyên nội dung để hệ thống tự xác nhận</text></g>`, 900, 1080);
  await sharp(back).composite([{ input: await icon('logo', 0.06, 148), left: 38, top: 28 }, { input: await icon('qr', 0.9, 156), left: 668, top: 22 }])
    .png({ compressionLevel: 9, palette: true, quality: 95 }).toFile(path.join(OUT, 'qr-frame.png'));
}

async function contactSheet(studio) {
  const slots = Object.keys(EMOJI), columns = 10, cell = 116, rows = Math.ceil(slots.length / columns), cells = [];
  for (const [i, slot] of slots.entries()) { await studio.icon(slot, 256); cells.push({ input: await sharp(await studio.frame(0.94)).resize(108).png().toBuffer(), left: 4 + (i % columns) * cell, top: 4 + Math.floor(i / columns) * cell }); }
  for (const [name, background] of [['emoji-dark', '#17212B'], ['emoji-light', '#FFFFFF']]) {
    await sharp({ create: { width: columns * cell, height: rows * cell, channels: 4, background } }).composite(cells).png().toFile(path.join(PREVIEW, `${name}.png`));
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  const args = process.argv.slice(2), at = args.indexOf('--modules'), modules = at >= 0 ? args.splice(at, 2)[1] : null;
  if (!modules) { console.error('Usage: node scripts/telegram/build-media.mjs --modules <node_modules> [emoji slot | video:home | qr-frame | sheet …]'); process.exit(1); }
  const only = new Set(args), wants = name => !only.size || only.has(name);
  fs.mkdirSync(path.join(OUT, 'emoji'), { recursive: true });
  fs.mkdirSync(PREVIEW, { recursive: true });
  const studios = await Promise.all(Array.from({ length: PAGES }, () => openStudio(modules)));
  try {
    const slots = Object.keys(EMOJI).filter(wants), waiting = [...slots];
    let total = 0;
    await Promise.all(studios.map(async studio => { while (waiting.length) { const size = await buildEmoji(studio, waiting.shift()); total += size; } }));
    for (const file of fs.readdirSync(path.join(OUT, 'emoji'))) if (!Object.hasOwn(EMOJI, file.replace('.webm', ''))) fs.rmSync(path.join(OUT, 'emoji', file));
    fs.writeFileSync(path.join(OUT, 'emoji.json'), `${JSON.stringify(Object.fromEntries(Object.entries(EMOJI).map(([slot, [emoji, keywords]]) => [slot, { emoji, keywords }])), null, 2)}\n`);
    for (const name of Object.keys(VIDEOS)) if (wants(`video:${name}`)) await buildVideo(studios, name);
    if (wants('qr-frame')) await buildQrFrame(studios[0]);
    if (wants('sheet')) await contactSheet(studios[0]);
    console.log(`emoji=${slots.length} bytes=${total}`);
  } finally { await Promise.all(studios.map(studio => studio.close())); }
}
