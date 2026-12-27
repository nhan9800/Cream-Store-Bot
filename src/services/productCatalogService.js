import { isGeminiSalePaused, GEMINI_PAUSE_NOTICE } from '../config/geminiProAntigravity202611.js';
import { config } from '../config.js';
import { readWebCatalog } from './webCatalog.js';
import { db, nowIso } from '../database/db.js';
import { resolveProductEmoji } from './emojiService.js';
import { aiProductDuration } from '../utils/aiProductFacts.js';

// ═══════════════════════════════════════════════
// Product Catalog CRUD
// ═══════════════════════════════════════════════

function normalizedCatalogValue(value) {
  return String(value || '').trim().toLowerCase();
}

export function isCatalogProductPaused(productOrService) {
  const paused = Array.isArray(config.pausedCatalogServices)
    ? config.pausedCatalogServices
    : [];
  if (!paused.length) return false;

  const product = productOrService && typeof productOrService === 'object'
    ? productOrService
    : { service_type: productOrService };
  const serviceType = normalizedCatalogValue(product.service_type);
  const productKey = normalizedCatalogValue(product.product_key);
  const name = normalizedCatalogValue(product.name);

  return paused.some((service) => {
    if (!service) return false;
    if (service === serviceType) return true;
    return service === 'spotify'
      && (serviceType === 'spotify'
        || productKey.startsWith('spotify-premium-')
        || /\bspotify\b/.test(name));
  });
}

export function getActiveProducts(guildId, { includePaused = false } = {}) {
  let products = readWebCatalog(db);
  if (!products || products.length === 0) {
    products = db.prepare(
      'SELECT * FROM product_catalog WHERE guild_id = ? AND is_active = 1 ORDER BY sort_order ASC, id ASC'
    ).all(guildId);
  }
  return includePaused ? products : products.filter((product) => !isCatalogProductPaused(product));
}

export function getAllProducts(guildId) {
  let products = db.prepare(
    "SELECT * FROM product_catalog WHERE guild_id = 'WEB' ORDER BY sort_order ASC, id ASC"
  ).all();
  if (!products || products.length === 0) {
    products = db.prepare(
      'SELECT * FROM product_catalog WHERE guild_id = ? ORDER BY sort_order ASC, id ASC'
    ).all(guildId);
  }
  return products;
}

export function getProductById(productId) {
  return db.prepare('SELECT * FROM product_catalog WHERE id = ?').get(productId) ?? null;
}

export function getProductByName(guildId, name) {
  let product = db.prepare(
    "SELECT * FROM product_catalog WHERE guild_id = 'WEB' AND LOWER(name) = LOWER(?) LIMIT 1"
  ).get(name) ?? null;
  if (!product) {
    product = db.prepare(
      'SELECT * FROM product_catalog WHERE guild_id = ? AND LOWER(name) = LOWER(?) LIMIT 1'
    ).get(guildId, name) ?? null;
  }
  return product;
}

function normalizeOrderProductName(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Resolve a staff-entered order name to one canonical active WEB catalog row. */
export function findCatalogProductForOrder(guildId, name) {
  const wanted = normalizeOrderProductName(name);
  if (!wanted) return null;
  const matches = getActiveProducts(guildId).filter((product) => (
    normalizeOrderProductName(product.name) === wanted
  ));
  return matches.length === 1 ? matches[0] : null;
}

export function addProduct({
  guildId,
  name,
  description,
  price,
  ctvPrice = null,
  durationMonths = 1,
  serviceType = 'other',
  emoji = 'order_product',
}) {
  const timestamp = nowIso();
  const catalogGuildId = 'WEB';
  const duplicate = db.prepare(`SELECT * FROM product_catalog WHERE guild_id = ? AND LOWER(TRIM(name)) = LOWER(TRIM(?)) AND duration_months = ? LIMIT 1`).get(catalogGuildId, name, durationMonths);
  if (duplicate) return duplicate;
  const key = String(name || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 120);
  const maxSort = db.prepare('SELECT MAX(sort_order) AS mx FROM product_catalog WHERE guild_id = ?').get(catalogGuildId);
  const sortOrder = (maxSort?.mx ?? 0) + 1;

  const result = db.prepare(`
    INSERT INTO product_catalog (guild_id, name, description, price, ctv_price, duration_months, service_type, emoji, sort_order, product_key, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    catalogGuildId,
    name,
    description ?? null,
    Math.max(0, Number(price) || 0),
    ctvPrice === null ? null : Math.max(0, Number(ctvPrice) || 0),
    durationMonths,
    serviceType,
    emoji,
    sortOrder,
    key,
    timestamp,
    timestamp,
  );

  return getProductById(Number(result.lastInsertRowid));
}

export function updateProduct(productId, fields = {}) {
  const product = getProductById(productId);
  if (!product) return null;

  const name = fields.name ?? product.name;
  const description = fields.description !== undefined ? fields.description : product.description;
  const price = fields.price !== undefined ? Math.max(0, Number(fields.price) || 0) : product.price;
  const ctvPrice = fields.ctvPrice !== undefined
    ? (fields.ctvPrice === null ? null : Math.max(0, Number(fields.ctvPrice) || 0))
    : product.ctv_price;
  const durationMonths = fields.durationMonths ?? product.duration_months;
  const serviceType = fields.serviceType ?? product.service_type;
  const emoji = fields.emoji ?? product.emoji;
  const isActive = fields.isActive !== undefined ? (fields.isActive ? 1 : 0) : product.is_active;
  const sortOrder = fields.sortOrder ?? product.sort_order;

  db.prepare(`
    UPDATE product_catalog SET
      name = ?, description = ?, price = ?, ctv_price = ?, duration_months = ?,
      service_type = ?, emoji = ?, is_active = ?, sort_order = ?, updated_at = ?
    WHERE id = ?
  `).run(name, description, price, ctvPrice, durationMonths, serviceType, emoji, isActive, sortOrder, nowIso(), productId);

  return getProductById(productId);
}

export function deleteProduct(productId) {
  return db.prepare('DELETE FROM product_catalog WHERE id = ?').run(productId);
}

export function toggleProduct(productId) {
  const product = getProductById(productId);
  if (!product) return null;
  db.prepare('UPDATE product_catalog SET is_active = ?, updated_at = ? WHERE id = ?')
    .run(product.is_active ? 0 : 1, nowIso(), productId);
  return getProductById(productId);
}

// ═══════════════════════════════════════════════
// Stock Panel tracking
// ═══════════════════════════════════════════════

export function saveStockMessage(guildId, channelId, messageId) {
  // Lưu channel/message ID cho mỗi guild để có thể update panel sau
  db.prepare(`
    UPDATE product_catalog SET stock_channel_id = ?, stock_message_id = ?, updated_at = ?
    WHERE guild_id = 'WEB' AND is_active = 1
  `).run(channelId, messageId, nowIso());
}

// ═══════════════════════════════════════════════
// Product catalog → AI Knowledge text
// ═══════════════════════════════════════════════

export function generateProductKnowledgeText(guildId) {
  const products = getActiveProducts(guildId);
  if (!products.length) return '';

  const lines = ['=== DANH SÁCH SẢN PHẨM HIỆN TẠI ==='];
  if (products.some(isGeminiSalePaused)) lines.push(GEMINI_PAUSE_NOTICE);
  for (const p of products) {
    if (isGeminiSalePaused(p)) continue;
    const priceText = p.price > 0 ? `${Number(p.price).toLocaleString('vi-VN')} VND` : 'Liên hệ';
    const durationText = aiProductDuration(p);
    const emoji = resolveProductEmoji(guildId, p.emoji);
    lines.push(`• [MÃ SP: ${p.id}] ${emoji} ${p.name} — ${priceText} / ${durationText}${p.warranty_policy ? ` — Bảo hành: ${p.warranty_policy}` : ''}${p.description ? ` — ${p.description}` : ''}`);
  }
  lines.push('=====================================');
  return lines.join('\n');
}

export function formatCurrencyShort(value) {
  const amount = Number(value ?? 0);
  if (amount >= 1000) return `${Math.round(amount / 1000)}k`;
  return `${amount}`;
}
