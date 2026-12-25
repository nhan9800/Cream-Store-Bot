import { telegramRequest } from '../services/backupTelegramTransport.js';

/** Telegram failures never carry the token, URL, chat ID or message content. */
export class TelegramError extends Error {
  constructor(code, { description = '', retryAfter = null } = {}) {
    super(`TELEGRAM_${code}`);
    this.name = 'TelegramError';
    this.code = code;
    this.retryAfter = retryAfter;
    Object.defineProperty(this, 'description', { value: String(description).slice(0, 200), enumerable: false });
  }
}
const wait = ms => new Promise(resolve => { setTimeout(resolve, ms); });

/** `files`: { attachName: { data: Buffer, name, type } }, referenced as attach://attachName. */
export function createTelegramApi(token, { request = telegramRequest, sleep = wait } = {}) {
  if (!/^\d{5,}:[\w-]{30,}$/.test(token || '')) throw new TelegramError('INVALID_TOKEN');
  return async function call(method, params = {}, { files, timeoutMs = 20_000 } = {}) {
    if (!/^[a-zA-Z]+$/.test(method)) throw new TelegramError('INVALID_METHOD');
    let headers = { 'content-type': 'application/json' }, body = JSON.stringify(params);
    if (files) {
      const form = new FormData();
      for (const [key, value] of Object.entries(params)) {
        if (value !== undefined) form.append(key, typeof value === 'string' ? value : JSON.stringify(value));
      }
      for (const [key, file] of Object.entries(files)) form.append(key, new Blob([file.data], { type: file.type }), file.name);
      const encoded = new Response(form);
      headers = { 'content-type': encoded.headers.get('content-type') };
      body = Buffer.from(await encoded.arrayBuffer());
    }
    for (let attempt = 0; ; attempt++) {
      let response, data;
      try {
        response = await request(`https://api.telegram.org/bot${token}/${method}`, { method: 'POST', headers, body }, files ? Math.max(timeoutMs, 90_000) : timeoutMs);
        data = await response.json();
      } catch { throw new TelegramError('NETWORK'); }
      if (data?.ok === true) return data.result;
      const code = Number(data?.error_code ?? response?.status) || 'INVALID_RESPONSE';
      const retryAfter = Number(data?.parameters?.retry_after) || null;
      // 429 is a definite rejection, so one short wait cannot duplicate a message.
      if (code === 429 && attempt === 0 && retryAfter && retryAfter <= 5) { await sleep(retryAfter * 1000); continue; }
      throw new TelegramError(code, { description: data?.description, retryAfter });
    }
  };
}
