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
  ...['discord', 'decor', 'ai', 'gearup', 'exitlag', 'premium', 'service', 'other'].map(key => [key, [key, 'OTHER']]),
]);

const aliases = new Map([
  ['spotify_family', 'spotify'], ['gear', 'gearup'], ['boost', 'discord'], ['game', 'discord'],
]);

const shortCodes = new Map([
  ['nichu', 'nitro'], ['nicho', 'nitro'],
  ['nf', 'netflix'], ['net', 'netflix'], ['spo', 'spotify'], ['spot', 'spotify'],
  ['yt', 'youtube'], ['ytp', 'youtube'], ['gpt', 'ai'], ['cc', 'ai'],
  ...['adobe', 'gemini', 'claude', 'chatgpt', 'capcut', 'canva', 'office'].map(key => [key, 'ai']),
  ...['duolingo', 'meitu', 'locket'].map(key => [key, 'premium']),
]);

function skuKey(token) {
  return shortCodes.get(token) || (services.has(token) && !['other', 'premium'].includes(token) ? token : null);
}

function labelKey(value) {
  const text = normalizeServiceSearch(value)
    .replace(/<a?:[a-z0-9_]+:\d+>/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ').trim();
  // A receipt may contain a quantity, SKU, duration and profile notes.
  // Only expand whole codes with a duration, never fragments of other words.
  const standalone = skuKey(text);
  if (standalone) return standalone;
  if (/\b(setup|bot custom|website custom|duy tri bot|bot booking|fix bot|store custom|thiet ke website)\b/.test(text)) return 'service';
  if (/\b(decor|decoration|nameplate|profile effect|avatar decoration|trang tri ho so)\b/.test(text)) return 'decor';
  if (/\bgear\s*up\b/.test(text)) return 'gearup';
  if (/\bexit\s*lag\b/.test(text)) return 'exitlag';
  if (/\b(server boosts?|boost server|nang cap may chu)\b/.test(text)) return 'discord';
  const candidates = new Set([
    [/\b(spotify|(?:so\s*)?pot\s*ti\s*fy)\b/, 'spotify'],
    [/\b(you\s*tube|yt premium)\b/, 'youtube'],
    [/\b(net\s*flix|nf premium)\b/, 'netflix'],
    [/\b(nitro|nicho|nichu)\b/, 'nitro'],
    [/\b(chat\s*gpt|gpt|gemini|claude|cap\s*cut|adobe|office|onedrive|canva|antigravity|google one)\b/, 'ai'],
    [/\b(locket|duolingo|meitu)\b/, 'premium'],
  ].filter(([pattern]) => pattern.test(text)).map(([, key]) => key));
  for (const [, token] of text.matchAll(/\b([a-z]+)\s*[1-9]\d?\s*(?:m|mo|months?|thang|t|d|ngay|y|nam)\b/g)) {
    const key = skuKey(token);
    if (key) candidates.add(key);
  }
  if (candidates.size > 1) return 'other';
  if (candidates.size) return candidates.values().next().value;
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

export function annualNitroPlan(name, months) {
  const s = normalizeServiceSearch(name).replace(/<a?:\w+:\d+>/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();
  // Legacy shorthand does not prove the renewal mode or any delivery.
  if (/^nichu(?:gh|bs)$/.test(s) && Number(months) === 12) return 'review';
  if (!/\b(?:nitro|nichu|nicho)(?:\b|\d)/.test(s) || /\b(?:server|trial|decor|nameplate|effect)\b/.test(s)) return null;
  if (!/(?:12\s*(?:m|t|months?|thang)|1\s*(?:y|nam|year))\b/.test(s) && Number(months) !== 12) return null;
  if (/\b(?:mua (?:1|mot) lan|cap (?:1|mot) lan|full paid|one time|full 12|1 lan)\b/.test(s)) return 'once';
  if (/\b(?:tu dong|auto|2\s*(?:thang|months?|m)\s*(?:lan|moi lan)|gia han moi 2)\b/.test(s)) return 'cycle';
  if (/\blogin\b/.test(s)) return 'once';
  return /\b(?:nichu|nicho|nitro)\s*12\s*(?:m|t)\b/.test(s) ? 'cycle' : 'review';
}
