import { createClient, type Client } from '@libsql/client';

let client: Client;

export function getDb(): Client {
  if (!client) {
    const url = process.env.TURSO_DATABASE_URL;
    const authToken = process.env.TURSO_AUTH_TOKEN;

    if (!url) {
      throw new Error('TURSO_DATABASE_URL environment variable is not set.');
    }

    client = createClient({ url, authToken });
  }
  return client;
}

let schemaInitialized = false;

export async function initSchema() {
  if (schemaInitialized) return;

  const db = getDb();

  const creates = [
    `CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      tax_rate REAL NOT NULL DEFAULT 0,
      service_rate REAL NOT NULL DEFAULT 0,
      budget REAL DEFAULT NULL,
      is_closed INTEGER NOT NULL DEFAULT 0,
      host_id TEXT DEFAULT NULL,
      event_time TEXT DEFAULT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE TABLE IF NOT EXISTS participants (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      name TEXT NOT NULL,
      party_size INTEGER NOT NULL DEFAULT 1,
      joined_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      participant_id TEXT NOT NULL,
      item_name TEXT NOT NULL,
      price REAL NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE TABLE IF NOT EXISTS session_bans (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      name TEXT NOT NULL,
      banned_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE TABLE IF NOT EXISTS session_attachments (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      uploaded_by TEXT DEFAULT NULL,
      url TEXT NOT NULL,
      pathname TEXT DEFAULT NULL,
      filename TEXT NOT NULL,
      content_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL DEFAULT 0,
      label TEXT DEFAULT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE TABLE IF NOT EXISTS session_receipts (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      uploaded_by TEXT DEFAULT NULL,
      data TEXT NOT NULL,
      dismissed INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
  ];

  for (const sql of creates) {
    await db.execute(sql);
  }

  const migrations = [
    `ALTER TABLE sessions ADD COLUMN budget REAL DEFAULT NULL`,
    `ALTER TABLE sessions ADD COLUMN is_closed INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE sessions ADD COLUMN host_id TEXT DEFAULT NULL`,
    `ALTER TABLE sessions ADD COLUMN event_time TEXT DEFAULT NULL`,
    `ALTER TABLE participants ADD COLUMN party_size INTEGER NOT NULL DEFAULT 1`,
    `ALTER TABLE participants ADD COLUMN shared_names TEXT DEFAULT NULL`,
    `ALTER TABLE orders ADD COLUMN quantity INTEGER NOT NULL DEFAULT 1`,
    `ALTER TABLE orders ADD COLUMN unit_price REAL DEFAULT NULL`,
    // JSON array of items picked from a scan (lib/scanPick.ts). NULL = legacy receipt.
    `ALTER TABLE session_receipts ADD COLUMN picked TEXT DEFAULT NULL`,
  ];

  for (const sql of migrations) {
    try {
      await db.execute(sql);
    } catch {
      // Column already exists
    }
  }

  schemaInitialized = true;
}
