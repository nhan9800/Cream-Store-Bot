// Payment-link creation and manager repricing share one lock per process/order.
// Database snapshot checks remain necessary for receipts and other processes.
const tails = new Map();
export async function withOrderPaymentLock(code, operation) {
  const key = String(code);
  const previous = tails.get(key) || Promise.resolve();
  const current = previous.catch(() => {}).then(operation);
  tails.set(key, current);
  try { return await current; }
  finally { if (tails.get(key) === current) tails.delete(key); }
}
