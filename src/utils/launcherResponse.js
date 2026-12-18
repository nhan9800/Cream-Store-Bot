// Never acknowledge a webhook or replay a write when its outcome is unknown.
export function temporarilyUnavailable(res) {
  if (res.destroyed || res.writableEnded) return;
  if (res.headersSent) return res.destroy();
  res.writeHead(503, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store', 'Retry-After': '5', Connection: 'close',
  });
  res.end(JSON.stringify({ ok: false, error: 'SERVICE_TEMPORARILY_UNAVAILABLE' }));
}

// Hold a small number of trusted, bodyless storefront reads while this
// particular child opens its port. No request has gone upstream at this point.
// The normal child middleware still checks identity, permissions and rate limits.
export function startupReadGate(child, trusted) {
  const waiting = new Set();
  let pending = true;
  function onMessage(message) {
    if (message === 'storefront-listening') finish(true);
  }
  function finish(forward) {
    if (!pending) return;
    pending = false;
    child.off('message', onMessage);
    clearTimeout(expiry);
    for (const settle of waiting) settle(forward);
  }
  child.on('message', onMessage);
  // A missed signal must not permanently hold requests. Fall back to proxying
  // normally, with the same unavailable response on a refused connection.
  const expiry = setTimeout(() => finish(true), 20_000);
  expiry.unref();
  return {
    close: () => finish(false),
    wait(req, res, url) {
      if (!pending || req.method !== 'GET' || req.headers['transfer-encoding'] ||
          (req.headers['content-length'] && req.headers['content-length'] !== '0')) return;
      const path = url.split('?', 1)[0];
      const own = /^\/api\/bot\/auth\/user\/([A-Za-z0-9_-]{1,80})$/.exec(path);
      if (path !== '/api/bot/products' && (!own || own[1] !== req.headers['x-user-id'])) return;
      if (!trusted(req.headers['x-bot-api-key'])) return;
      if (waiting.size >= 32 || res.destroyed) return Promise.resolve(false);
      return new Promise(resolve => {
        const settle = ok => {
          waiting.delete(settle);
          res.off('close', cancel);
          clearTimeout(timeout);
          resolve(ok);
        };
        const cancel = () => settle(false);
        // Leave room in the website's 2s first-attempt budget for the response.
        const timeout = setTimeout(cancel, 1250);
        waiting.add(settle);
        res.once('close', cancel);
      });
    },
  };
}
