// Internal projections only. The public API passes its existing explicit allow-list.
export function readWebCatalog(database, columns = 'pc.*') {
  return database.prepare(`SELECT ${columns} FROM product_catalog pc
    WHERE pc.is_active = 1 AND pc.guild_id = 'WEB'
    ORDER BY pc.is_featured DESC, pc.sort_order ASC, pc.name ASC, pc.id ASC`).all();
}
