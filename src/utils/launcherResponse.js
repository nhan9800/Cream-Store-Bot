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
