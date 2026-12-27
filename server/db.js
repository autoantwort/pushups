import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export function openDb(file) {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(`
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS groups (
      id INTEGER PRIMARY KEY, name TEXT NOT NULL, code TEXT NOT NULL UNIQUE
    );
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY,
      group_id INTEGER NOT NULL REFERENCES groups(id),
      name TEXT NOT NULL,
      name_key TEXT NOT NULL UNIQUE,
      password TEXT NOT NULL,
      joined TEXT NOT NULL,
      remind_at TEXT NOT NULL DEFAULT '19:00',
      last_call INTEGER NOT NULL DEFAULT 1,
      morning_after INTEGER NOT NULL DEFAULT 1,
      telegram_chat TEXT
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      seen INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS entries (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      day TEXT NOT NULL,
      count INTEGER,
      late INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (user_id, day)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS push_subs (
      endpoint TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      sub TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS reminders_sent (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      day TEXT NOT NULL, kind TEXT NOT NULL,
      PRIMARY KEY (user_id, day, kind)
    ) WITHOUT ROWID;
  `);
  return db;
}

export function getMeta(db, key, create) {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(key);
  if (row) return JSON.parse(row.value);
  const value = create();
  db.prepare('INSERT INTO meta VALUES (?, ?)').run(key, JSON.stringify(value));
  return value;
}
