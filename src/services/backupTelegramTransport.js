import { Agent, fetch as fetchWithAgent } from 'undici';

// Scope the connection policy to Telegram. Do not change DNS or the global Discord client.
const ipv4 = new Agent({ connect: { family: 4, timeout: 20_000 } });
const connectErrors = new Set(['ENETUNREACH', 'EHOSTUNREACH', 'ECONNREFUSED', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT']);
const knownErrors = new Set([...connectErrors, 'ENOTFOUND', 'ETIMEDOUT', 'ECONNRESET', 'EPIPE',
  'UND_ERR_SOCKET', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'ERR_TLS_CERT_ALTNAME_INVALID',
  'CERT_HAS_EXPIRED', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'DEPTH_ZERO_SELF_SIGNED_CERT']);

// Never log an upstream URL, token, request body or chat description.
function failure(error) {
  const cause = error?.cause ?? error;
  const code = error?.name === 'TimeoutError' ? 'TIMEOUT'
    : knownErrors.has(cause?.code) ? cause.code : 'NETWORK_ERROR';
  const beforeSend = connectErrors.has(code) || (code === 'ETIMEDOUT' && cause.syscall === 'connect');
  return { code, beforeSend };
}

async function request(url, options, timeoutMs) {
  const init = () => ({ redirect: 'error', ...options, signal: AbortSignal.timeout(timeoutMs) });
  try {
    return await fetch(url, init());
  } catch (error) {
    // Retry exactly once, only when no HTTP request could have reached Telegram.
    const first = failure(error);
    if (!first.beforeSend) throw new Error(first.code);
    try {
      // Always pair an Agent with its own fetch. New Node versions use a different dispatcher ABI.
      return await fetchWithAgent(url, { ...init(), dispatcher: ipv4 });
    } catch (retryError) {
      throw new Error(`${first.code}/IPV4_${failure(retryError).code}`);
    }
  }
}

export async function telegramBackupRequest(token, method, headers, body) {
  if (!['sendDocument', 'deleteMessage'].includes(method)) throw new Error('INVALID_METHOD');
  const response = await request(`https://api.telegram.org/bot${token}/${method}`,
    { method: 'POST', headers, body }, method === 'sendDocument' ? 90_000 : 12_000);
  const data = await response.json().catch(() => null);
  if (response.ok !== false && data?.ok === true) return data;
  if (method === 'deleteMessage' && /message to delete not found/i.test(data?.description ?? '')) return { ok: true };
  const status = Number(data?.error_code ?? response.status);
  const error = new Error(Number.isInteger(status) && status >= 400 && status <= 599 ? `HTTP_${status}` : 'INVALID_RESPONSE');
  const wait = data?.parameters?.retry_after;
  if (status === 429 && Number.isSafeInteger(wait) && wait > 0 && wait < 1e9) {
    error.retryAt = new Date(Date.now() + wait * 1000).toISOString();
  }
  throw error;
}

// Non-mutating connectivity check for a previously failed backup. No credentials.
export async function probeTelegramTransport() {
  try {
    const res = await request('https://api.telegram.org/', { method: 'HEAD', redirect: 'manual' }, 12_000);
    return `HTTP_${res.status}`;
  } catch (error) {
    return error.message;
  }
}
