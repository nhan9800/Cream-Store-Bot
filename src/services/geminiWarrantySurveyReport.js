export function listGeminiWarrantySurvey(db, guildId, client) {
  if (!guildId) return [];

  const rows = db.prepare(`
    WITH tracked AS (
      SELECT s.ticket_id, s.order_code FROM gemini_warranty_survey_responses s
      JOIN tickets t ON t.id=s.ticket_id WHERE t.guild_id=?
      UNION
      SELECT t.id, o.order_code FROM tickets t
      JOIN orders o ON o.order_code=t.related_order_code AND o.guild_id=t.guild_id AND o.customer_id=t.customer_id
      WHERE t.guild_id=? AND t.ticket_type='WARRANTY' AND t.status='OPEN' AND o.payment_status='PAID'
        AND o.status IN ('WARRANTY','WARRANTY_OPEN') AND lower(o.product_name) LIKE '%gemini%'
    )
    SELECT t.id AS ticket_id, t.channel_id, t.ticket_code, t.customer_id, t.status AS ticket_status, o.order_code, o.product_name,
      COALESCE(NULLIF(TRIM(u.display_name), ''), NULLIF(TRIM(u.discord_username), ''),
        NULLIF(TRIM(o.customer_name), '')) AS customer_name,
      s.uses_antigravity, s.accepts_warranty, s.responded_at, s.resolution_choice
    FROM tracked k
    JOIN tickets t ON t.id=k.ticket_id
    JOIN orders o ON o.order_code=k.order_code AND o.guild_id=t.guild_id AND o.customer_id=t.customer_id
    LEFT JOIN gemini_warranty_survey_responses s ON s.ticket_id=t.id AND s.order_code=o.order_code
    LEFT JOIN web_users u ON u.discord_id=t.customer_id
    ORDER BY s.responded_at DESC, t.created_at DESC, t.id DESC
  `).all(guildId, guildId);

  const members = client?.guilds?.cache?.get(guildId)?.members?.cache;
  return rows.map(row => {
    const user = client?.users?.cache?.get(row.customer_id);
    const displayName = members?.get(row.customer_id)?.displayName || user?.globalName || user?.username || row.customer_name;
    return {
      ticketId: row.ticket_id,
      customerId: row.customer_id,
      customerName: displayName || `Khách #${row.customer_id.slice(-6)}`,
      orderCode: row.order_code,
      productName: row.product_name,
      ticketCode: row.ticket_code,
      ticketUrl: row.ticket_status === 'OPEN' && /^\d{17,20}$/.test(guildId) && /^\d{17,20}$/.test(row.channel_id)
        ? `https://discord.com/channels/${guildId}/${row.channel_id}` : null,
      response: row.responded_at === null ? null : {
        usesAntigravity: row.uses_antigravity === 1,
        acceptsWarranty: row.accepts_warranty === 1,
        ...(row.resolution_choice && { resolutionChoice: row.resolution_choice }),
        respondedAt: row.responded_at,
      },
    };
  });
}
