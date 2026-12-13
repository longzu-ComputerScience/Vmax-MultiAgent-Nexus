// Durable state for the Hub PoC. node:sqlite (built into Node 24, no native build), WAL mode.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export function openDb(path) {
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS runs (
      id TEXT PRIMARY KEY,
      idem_key TEXT UNIQUE,              -- duplicate submissions return the existing run
      agent TEXT NOT NULL,               -- codex | claude | fake
      cwd TEXT NOT NULL,
      prompt TEXT NOT NULL,
      opts TEXT NOT NULL DEFAULT '{}',   -- adapter options (sandbox, tools)
      state TEXT NOT NULL,               -- QUEUED | RUNNING | SUCCEEDED | FAILED | CANCELLED
      attempt INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL DEFAULT 2,
      session_id TEXT,                   -- provider session/thread id, used to resume instead of restart
      runner_pid INTEGER,
      log_path TEXT,
      cancel_requested INTEGER NOT NULL DEFAULT 0,
      result TEXT,
      error TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS events (
      run_id TEXT NOT NULL REFERENCES runs(id),
      attempt INTEGER NOT NULL,
      seq INTEGER NOT NULL,              -- line number in the runner log: ingestion is idempotent
      ts INTEGER NOT NULL,
      type TEXT NOT NULL,
      data TEXT,
      PRIMARY KEY (run_id, attempt, seq)
    );
  `);
  return db;
}

export const now = () => Date.now();
