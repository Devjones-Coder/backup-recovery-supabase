import fs from "node:fs";
import path from "node:path";

import Database from "better-sqlite3";

export function createSqliteConnection(filePath: string): Database.Database {
  if (filePath !== ":memory:") {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
  }

  const db = new Database(filePath);
  db.pragma("journal_mode = WAL");

  db.exec(`
    CREATE TABLE IF NOT EXISTS app_state (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS runtime_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      timestamp TEXT NOT NULL,
      level TEXT NOT NULL,
      category TEXT NOT NULL,
      message TEXT NOT NULL,
      stage TEXT NOT NULL,
      details TEXT,
      duration_ms INTEGER,
      source TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS health_checks (
      target TEXT PRIMARY KEY,
      status TEXT NOT NULL,
      latency_ms INTEGER,
      checked_at TEXT,
      error TEXT
    );

    CREATE TABLE IF NOT EXISTS auth_failures (
      ip TEXT PRIMARY KEY,
      failure_count INTEGER NOT NULL,
      blocked_until TEXT
    );

    CREATE TABLE IF NOT EXISTS backups (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      filename TEXT NOT NULL UNIQUE,
      size_bytes INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      checksum TEXT,
      status TEXT NOT NULL,
      validated_at TEXT,
      restored_at TEXT
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cycle_id TEXT NOT NULL,
      event TEXT NOT NULL,
      timestamp TEXT NOT NULL,
      delivered INTEGER NOT NULL,
      attempt_count INTEGER NOT NULL,
      last_http_status INTEGER,
      last_error TEXT
    );
  `);

  return db;
}
