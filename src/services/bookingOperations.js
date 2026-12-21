// Aggregate in the Booking process. The Store process never opens the other SQLite database.
const kind = 'cenar:booking-operations';
const fields = ['upcoming', 'waiting', 'active', 'conflicts', 'review', 'checkedAt'];
export function bookingOperations(db, guild, now = Date.now()) {
  // Conflicts are based on confirmed time, not requested extensions.
  return db.prepare(`WITH scheduled AS (
    SELECT s.ticket_id, s.customer_id, s.host_id, s.status,
      COALESCE(s.started_at,s.starts_at) AS start, s.ends_at AS finish
    FROM booking_sessions s
    WHERE s.guild_id=@guild AND s.status IN ('CONFIRMED','ACTIVE')
      AND s.ends_at > @now AND s.starts_at < @end
      AND (s.status='ACTIVE' OR EXISTS (
        SELECT 1 FROM tickets t WHERE t.id=s.ticket_id AND t.status='OPEN'))
      AND NOT EXISTS (
        SELECT 1 FROM booking_auto_reservations a JOIN booking_invoices i
        ON i.ticket_id=a.ticket_id AND i.kind='BASE'
        WHERE a.ticket_id=s.ticket_id AND a.checkout_expires_at<=@now AND i.status<>'PAID')
  )
  SELECT @now AS checkedAt,
    (SELECT COUNT(*) FROM scheduled WHERE status='CONFIRMED' AND start>=@now) AS upcoming,
    (SELECT COUNT(*) FROM booking_sessions s JOIN tickets t ON t.id=s.ticket_id
      WHERE s.guild_id=@guild AND s.status='REQUESTED' AND t.status='OPEN' AND s.ends_at>@now) AS waiting,
    (SELECT COUNT(*) FROM booking_sessions WHERE guild_id=@guild AND status='ACTIVE') AS active,
    (SELECT COUNT(*) FROM scheduled a JOIN scheduled b ON a.ticket_id<b.ticket_id
      AND (a.host_id=b.host_id OR a.customer_id=b.customer_id)
      AND a.start<b.finish AND b.start<a.finish) AS conflicts,
    (SELECT COUNT(*) FROM booking_sessions s WHERE s.guild_id=@guild AND
      (s.status='NEEDS_REVIEW' OR EXISTS (SELECT 1 FROM booking_invoices i
       WHERE i.ticket_id=s.ticket_id AND i.status='NEEDS_REVIEW'))) AS review`)
    .get({guild, now, end:now + 86_400_000});
}

// Only these numeric fields can cross the launcher. Never forward arbitrary child messages.
export function bookingMessage(message) {
  if (message?.type !== kind || !fields.every(k => Number.isSafeInteger(message.data?.[k]) && message.data[k] >= 0)) return null;
  return { type:kind, data:Object.fromEntries(fields.map(k => [k, message.data[k]])) };
}

export function relayBookingOperations(booking, store) {
  booking.on('message', message => {
    const safe = bookingMessage(message);
    if (safe && store.connected) store.send(safe, () => {});
  });
}

let latest = null;
export function recentBookingOperations(now = Date.now()) {
  return latest && now >= latest.checkedAt && now - latest.checkedAt < 120_000 ? latest : null;
}

export function connectBookingOperations(db, guild, proc = process) {
  if (!proc.connected || proc.env.IS_CHILD_BOT !== 'true') return;
  if (proc.env.ENV_FILE === '.env') {
    proc.on('message', message => {
      const safe = bookingMessage(message);
      if (safe) latest = safe.data;
    });
  } else if (proc.env.ENV_FILE === '.env.store2') {
    const refresh = () => {
      if (!proc.connected) return;
      try {
        latest = bookingOperations(db, guild);
        proc.send({ type:kind, data:latest }, () => {});
      } catch {
        latest = null; // During startup tables may not exist yet. The other process expires stale samples.
      }
    };
    refresh();
    const timer = setInterval(refresh, 60_000);
    timer.unref();
    proc.once('disconnect', () => clearInterval(timer));
  }
}
