import { Agent, fetch as fetchWithAgent } from 'undici';

// Scope the connection policy to Telegram. Do not change DNS or the global Discord client.
const ipv4 = new Agent({ connect: { family: 4, timeout: 20_000 } });
let preferIPv4Until = 0;
const connectErrors = new Set(['ENETUNREACH', 'EHOSTUNREACH', 'ECONNREFUSED', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT']);
const knownErrors = new Set([...connectErrors, 'ENOTFOUND', 'ETIMEDOUT', 'ECONNRESET', 'EPIPE',
  'UND_ERR_SOCKET', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'ERR_TLS_CERT_ALTNAME_INVALID',
  'CERT_HAS_EXPIRED', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'DEPTH_ZERO_SELF_SIGNED_CERT']);

// Never log an upstream URL, token, request body or chat description.
function failure(error) {
  const cause = error?.cause ?? error;
  const code = error?.name === 'TimeoutError' ? 'TIMEOUT'
    : knownErrors.has(cause?.code) ? cause.code : 'NETWORK_ERROR';
  // Node's dual-stack connect error carries the syscall only on its individual attempts.
  const beforeSend = Array.isArray(cause?.errors)
    ? cause.errors.length > 0 && cause.errors.every(attempt =>
      attempt.syscall === 'connect' && (connectErrors.has(attempt.code) || attempt.code === 'ETIMEDOUT'))
    : connectErrors.has(code) || (code === 'ETIMEDOUT' && cause.syscall === 'connect');
  return { code, beforeSend };
}

export async function telegramRequest(url, options, timeoutMs) {
  const init = () => ({ redirect: 'error', ...options, signal: AbortSignal.timeout(timeoutMs) });
  const sendIPv4 = () => fetchWithAgent(url, { ...init(), dispatcher: ipv4 });
  // Use a successful credential-free probe for the next scheduled upload, never replay
  // an ambiguous write just to test connectivity.
  if (options.method === 'POST' && Date.now() < preferIPv4Until) {
    try {
      return await sendIPv4();
    } catch (error) {
      preferIPv4Until = 0;
      throw new Error(`IPV4_${failure(error).code}`);
    }
  }
  try {
    return await fetch(url, init());
  } catch (error) {
    // Retry exactly once, only when no HTTP request could have reached Telegram.
    const first = failure(error);
    const safeProbe = options.method === 'HEAD' && ['TIMEOUT', 'ETIMEDOUT'].includes(first.code);
    if (!first.beforeSend && !safeProbe) throw new Error(first.code);
    try {
      // Always pair an Agent with its own fetch. New Node versions use a different dispatcher ABI.
      const response = await sendIPv4();
      if (options.method === 'HEAD' && response.status >= 200 && response.status < 400) {
        preferIPv4Until = Date.now() + 2 * 60 * 60 * 1000;
        console.log('[BACKUP-TG] IPv4 probe reached HTTPS endpoint');
      }
      return response;
    } catch (retryError) {
      throw new Error(`${first.code}/IPV4_${failure(retryError).code}`);
    }
  }
}

export async function telegramBackupRequest(token, method, headers, body) {
  if (!['sendDocument', 'deleteMessage'].includes(method)) throw new Error('INVALID_METHOD');
  const response = await telegramRequest(`https://api.telegram.org/bot${token}/${method}`,
    { method: 'POST', headers, body }, method === 'sendDocument' ? 90_000 : 12_000);
  const data = await response.json().catch(() => null);
  if (response.ok !== false && data?.ok === true) return data;
  if (method === 'deleteMessage' && /message to delete not found/i.test(data?.description ?? '')) return { ok: true };
  const status = Number(data?.error_code ?? response.status);
  if (method === 'deleteMessage' && status === 400 && /message (?:can't|cannot) be deleted/i.test(data?.description ?? '')) {
    throw new Error('DELETE_NOT_ALLOWED');
  }
  const error = new Error(Number.isInteger(status) && status >= 400 && status <= 599 ? `HTTP_${status}` : 'INVALID_RESPONSE');
  const wait = data?.parameters?.retry_after;
  if (status === 429 && Number.isSafeInteger(wait) && wait > 0 && wait < 1e9) {
    error.retryAt = new Date(Date.now() + wait * 1000).toISOString();
  }
  throw error;
}

// Non-mutating connectivity check before a due upload. No credentials.
export async function probeTelegramTransport() {
  let res;
  try {
    res = await telegramRequest('https://api.telegram.org/', { method: 'HEAD', redirect: 'manual' }, 12_000);
  } catch (error) {
    return error.message;
  }
  if (res.status === 429) {
    const error = new Error('HTTP_429');
    const retry = res.headers?.get?.('retry-after') ?? '';
    const until = /^\d+$/.test(retry) ? Date.now() + Number(retry) * 1000 : Date.parse(retry);
    if (until > Date.now() && Number.isFinite(new Date(until).getTime())) {
      error.retryAt = new Date(until).toISOString();
    }
    throw error;
  }
  return `HTTP_${res.status}`;
}
