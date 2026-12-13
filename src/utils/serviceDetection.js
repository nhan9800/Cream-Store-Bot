export function normalizeServiceSearch(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

// The order group controls stock routing. Only four products support a
// dedicated subscription link. Discord Server Boost and Decor are not Nitro.
const services = new Map([
  ['netflix', ['netflix', 'NETFLIX']],
  ['spotify', ['spotify', 'SPOTIFY']],
  ['youtube', ['youtube', 'YOUTUBE']],
  ['nitro', ['discord', 'NITRO']],
  ...['discord', 'decor', 'ai', 'gearup', 'premium', 'service', 'other'].map(key => [key, [key, 'OTHER']]),
]);

const aliases = new Map([
  ['spotify_family', 'spotify'], ['gear', 'gearup'], ['boost', 'discord'], ['game', 'discord'],
]);

const shortCodes = new Map([
  ['nf', 'netflix'], ['net', 'netflix'], ['spo', 'spotify'], ['spot', 'spotify'],
  ['yt', 'youtube'], ['ytp', 'youtube'], ['gpt', 'ai'], ['cc', 'ai'],
]);

function labelKey(value) {
  const text = normalizeServiceSearch(value)
    .replace(/<a?:[a-z0-9_]+:\d+>/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ').trim();
  // Abbreviations are only accepted as complete SKUs. Never match 'pre' in
  // Premium, 'net' in Internet, or the name inside a Discord emoji.
  const sku = text.match(/^([a-z]+)(?:\s*[1-9]\d?\s*(?:m|thang|months?|d|ngay|y|nam))?$/);
  if (sku) {
    const key = shortCodes.get(sku[1]) || sku[1];
    if (services.has(key) && !['other', 'premium'].includes(key)) return key;
    if (['adobe', 'gemini', 'claude', 'chatgpt', 'capcut', 'canva', 'office'].includes(key)) return 'ai';
    if (['duolingo', 'meitu', 'locket'].includes(key)) return 'premium';
  }
  if (/\b(setup|bot custom|website custom|duy tri bot|bot booking|fix bot|store custom|thiet ke website)\b/.test(text)) return 'service';
  if (/\b(decor|decoration|nameplate|profile effect|avatar decoration|trang tri ho so)\b/.test(text)) return 'decor';
  if (/\bgear\s*up\b/.test(text)) return 'gearup';
  if (/\b(server boosts?|boost server|nang cap may chu)\b/.test(text)) return 'discord';
  const candidates = [
    [/\b(spotify|(?:so\s*)?pot\s*ti\s*fy)\b/, 'spotify'],
    [/\b(you\s*tube|yt premium)\b/, 'youtube'],
    [/\b(net\s*flix|nf premium)\b/, 'netflix'],
    [/\b(nitro|nicho)\b/, 'nitro'],
    [/\b(chat\s*gpt|gpt|gemini|claude|cap\s*cut|adobe|office|onedrive|canva|antigravity|google one)\b/, 'ai'],
    [/\b(locket|duolingo|meitu)\b/, 'premium'],
  ].filter(([pattern]) => pattern.test(text));
  if (candidates.length > 1) return 'other';
  if (candidates.length) return candidates[0][1];
  if (/\b(discord|boost)\b/.test(text)) return 'discord';
  return null;
}

export function classifyProduct(name, serviceType = '') {
  const label = labelKey(name);
  const raw = normalizeServiceSearch(serviceType);
  const metadata = aliases.get(raw) || raw;
  const explicit = metadata !== 'other' && services.has(metadata) ? metadata : null;
  // Preserve explicit catalog stock routing on creation. For historical
  // links, a clear label supersedes stale or generic service metadata.
  const inferred = services.get(label || explicit || 'other');
  return {
    serviceType: explicit ? services.get(explicit)[0] : inferred[0],
    serviceFamily: inferred[1],
  };
}

export function isSpotifyProductName(value) {
  return labelKey(value) === 'spotify';
}
