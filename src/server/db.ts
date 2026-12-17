import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { AuditLogEntry, AuditOutcome, OrderRecord, Product } from '../shared/types.js';

export interface InitialProductSeed {
  id: string;
  name: string;
  brand: string;
  category: string;
  colorway: string;
  priceBdt: number;
  stock: number;
  badge: string;
  accentColor: string;
  description: string;
}

export const INITIAL_PRODUCTS: InitialProductSeed[] = [
  {
    id: 'shoe-airstride-pro',
    name: 'AirStride Velocity Pro',
    brand: 'STRIDE LABS',
    category: 'Performance Running',
    colorway: 'Cobalt / Chalk White',
    priceBdt: 6850,
    stock: 12,
    badge: 'Best Seller',
    accentColor: '#2563EB',
    description: 'Dual-density nitrogen foam midsole engineered for responsive road miles and daily tempo training.'
  },
  {
    id: 'shoe-cloudstep-urban',
    name: 'CloudStep Urban Knit',
    brand: 'CLOUDSTEP',
    category: 'Everyday Lifestyle',
    colorway: 'Obsidian / Emerald',
    priceBdt: 5200,
    stock: 18,
    badge: 'Lightweight',
    accentColor: '#059669',
    description: 'Breathable 3D engineered knit upper paired with an anatomical cork-blend insole for all-day comfort.'
  },
  {
    id: 'shoe-apexcourt-88',
    name: 'ApexCourt Heritage 88',
    brand: 'APEX ATHLETICS',
    category: 'Court Classic',
    colorway: 'Crimson / Ivory',
    priceBdt: 5900,
    stock: 9,
    badge: 'Limited Drop',
    accentColor: '#DC2626',
    description: 'Full-grain tumbled leather low-top silhouette with herringbone traction outsole and stitched cupsole.'
  },
  {
    id: 'shoe-trailblaze-gtx',
    name: 'TrailBlaze Summit X',
    brand: 'TERRA GEAR',
    category: 'All-Weather Trail',
    colorway: 'Amber / Slate',
    priceBdt: 7950,
    stock: 7,
    badge: 'Water Repellent',
    accentColor: '#D97706',
    description: 'Ripstop weather-shielded upper with 4.5mm multi-directional lugs built for wet pavement and gravel.'
  }
];

export function createDatabase(dbPath?: string): DatabaseSync {
  const resolvedPath = dbPath ?? process.env.DB_PATH ?? path.resolve(process.cwd(), 'data', 'orders.db');

  if (resolvedPath !== ':memory:') {
    fs.mkdirSync(path.dirname(resolvedPath), { recursive: true });
  }

  const db = new DatabaseSync(resolvedPath);
  if (resolvedPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
  }
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec('PRAGMA foreign_keys = ON;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS products (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      brand TEXT NOT NULL,
      category TEXT NOT NULL,
      colorway TEXT NOT NULL,
      price_bdt INTEGER NOT NULL CHECK (price_bdt > 0),
      stock INTEGER NOT NULL CHECK (stock >= 0),
      initial_stock INTEGER NOT NULL CHECK (initial_stock >= 0),
      badge TEXT NOT NULL,
      accent_color TEXT NOT NULL,
      description TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY,
      idempotency_key TEXT NOT NULL UNIQUE,
      checkout_session_id TEXT NOT NULL UNIQUE,
      payload_hash TEXT NOT NULL,
      product_id TEXT NOT NULL REFERENCES products(id),
      product_name TEXT NOT NULL,
      shoe_size TEXT NOT NULL,
      quantity INTEGER NOT NULL CHECK (quantity > 0),
      unit_price_bdt INTEGER NOT NULL CHECK (unit_price_bdt > 0),
      total_bdt INTEGER NOT NULL CHECK (total_bdt > 0),
      customer_name TEXT NOT NULL,
      customer_email TEXT NOT NULL,
      customer_phone TEXT NOT NULL,
      shipping_address TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'CONFIRMED',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS idempotency_keys (
      idempotency_key TEXT PRIMARY KEY,
      checkout_session_id TEXT NOT NULL,
      payload_hash TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('IN_PROGRESS', 'COMPLETED')),
      response_status INTEGER,
      response_body TEXT,
      order_id TEXT,
      locked_until INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      idempotency_key TEXT NOT NULL,
      checkout_session_id TEXT,
      outcome TEXT NOT NULL,
      http_status INTEGER NOT NULL,
      order_id TEXT,
      message TEXT NOT NULL,
      latency_ms INTEGER NOT NULL,
      simulated_delay_ms INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
  `);

  seedProducts(db);
  return db;
}

export function seedProducts(db: DatabaseSync): void {
  const countRow = db.prepare('SELECT COUNT(*) AS count FROM products').get() as { count: number };
  if (countRow.count > 0) return;

  const insert = db.prepare(`
    INSERT INTO products (
      id, name, brand, category, colorway, price_bdt, stock, initial_stock, badge, accent_color, description
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  for (const item of INITIAL_PRODUCTS) {
    insert.run(
      item.id,
      item.name,
      item.brand,
      item.category,
      item.colorway,
      item.priceBdt,
      item.stock,
      item.stock,
      item.badge,
      item.accentColor,
      item.description
    );
  }
}

export function resetDemoData(db: DatabaseSync): void {
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec('DELETE FROM audit_logs; DELETE FROM idempotency_keys; DELETE FROM orders; DELETE FROM products;');
    seedProducts(db);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function inImmediateTransaction<T>(db: DatabaseSync, work: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Ignore rollback errors if transaction was already rolled back.
    }
    throw err;
  }
}

export function mapProductRow(row: Record<string, unknown>): Product {
  return {
    id: String(row.id),
    name: String(row.name),
    brand: String(row.brand),
    category: String(row.category),
    colorway: String(row.colorway),
    priceBdt: Number(row.price_bdt),
    stock: Number(row.stock),
    initialStock: Number(row.initial_stock),
    badge: String(row.badge),
    accentColor: String(row.accent_color),
    description: String(row.description)
  };
}

export function mapOrderRow(row: Record<string, unknown>): OrderRecord {
  return {
    id: String(row.id),
    idempotencyKey: String(row.idempotency_key),
    checkoutSessionId: String(row.checkout_session_id),
    productId: String(row.product_id),
    productName: String(row.product_name),
    shoeSize: String(row.shoe_size),
    quantity: Number(row.quantity),
    unitPriceBdt: Number(row.unit_price_bdt),
    totalBdt: Number(row.total_bdt),
    customerName: String(row.customer_name),
    customerEmail: String(row.customer_email),
    customerPhone: String(row.customer_phone),
    shippingAddress: String(row.shipping_address),
    status: 'CONFIRMED',
    createdAt: String(row.created_at)
  };
}

export function listProducts(db: DatabaseSync): Product[] {
  const rows = db.prepare('SELECT * FROM products ORDER BY rowid ASC').all() as Record<string, unknown>[];
  return rows.map(mapProductRow);
}

export function listOrders(db: DatabaseSync, limit = 25): OrderRecord[] {
  const rows = db
    .prepare('SELECT * FROM orders ORDER BY created_at DESC, rowid DESC LIMIT ?')
    .all(limit) as Record<string, unknown>[];
  return rows.map(mapOrderRow);
}

export function listAuditLogs(db: DatabaseSync, limit = 40): AuditLogEntry[] {
  const rows = db
    .prepare('SELECT * FROM audit_logs ORDER BY id DESC LIMIT ?')
    .all(limit) as Record<string, unknown>[];

  return rows.map((row) => ({
    id: Number(row.id),
    idempotencyKey: String(row.idempotency_key),
    checkoutSessionId: row.checkout_session_id ? String(row.checkout_session_id) : null,
    outcome: String(row.outcome) as AuditOutcome,
    httpStatus: Number(row.http_status),
    orderId: row.order_id ? String(row.order_id) : null,
    message: String(row.message),
    latencyMs: Number(row.latency_ms),
    simulatedDelayMs: Number(row.simulated_delay_ms),
    createdAt: String(row.created_at)
  }));
}

export function recordAuditLog(
  db: DatabaseSync,
  entry: {
    idempotencyKey: string;
    checkoutSessionId: string | null;
    outcome: AuditOutcome;
    httpStatus: number;
    orderId: string | null;
    message: string;
    latencyMs: number;
    simulatedDelayMs: number;
  }
): void {
  db.prepare(
    `INSERT INTO audit_logs (
      idempotency_key, checkout_session_id, outcome, http_status, order_id, message, latency_ms, simulated_delay_ms, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    entry.idempotencyKey,
    entry.checkoutSessionId,
    entry.outcome,
    entry.httpStatus,
    entry.orderId,
    entry.message,
    entry.latencyMs,
    entry.simulatedDelayMs,
    new Date().toISOString()
  );
}
