// A guild upload restriction must not invalidate a valid payment invoice.
// Stop sending files to that guild for a short period; keep the provider's
// existing checkout and native payment details available instead.
const restrictedUntil = new Map();
const restrictionTtlMs = 15 * 60 * 1000;

export function isGuildUploadRestricted(error) {
  return Number(error?.code ?? error?.rawError?.code) === 400001;
}

export async function sendPaymentWithUploadFallback({ guildId, buildPayload, deliver }) {
  const key = String(guildId ?? '');
  const now = Date.now();
  for (const [guild, deadline] of restrictedUntil) {
    if (deadline <= now) restrictedUntil.delete(guild);
  }
  const allowFiles = !key || !restrictedUntil.has(key);
  const payload = await buildPayload(allowFiles);
  try {
    return await deliver(payload);
  } catch (error) {
    // Other failures (including rate limits and ambiguous network timeouts)
    // must retain the normal Discord.js handling, without another send.
    if (!allowFiles || !payload.files?.length || !isGuildUploadRestricted(error)) throw error;
    if (key) {
      if (restrictedUntil.size >= 200) restrictedUntil.delete(restrictedUntil.keys().next().value);
      restrictedUntil.set(key, Date.now() + restrictionTtlMs);
    }
    return deliver(await buildPayload(false));
  }
}
