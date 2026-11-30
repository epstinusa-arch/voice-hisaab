// SQLite persistence for Voice Hisaab (standalone version).
//
// Uses bun:sqlite — no external database, no ORM. The database file lives at
// data/voice-hisaab.db (override the folder with DATA_DIR) and is created on
// first run. The table mirrors the original drizzle schema
// (server/src/schema.ts in the hosted version):
//   id INTEGER PK AUTOINCREMENT, type TEXT, amount REAL, person TEXT,
//   item TEXT, raw_text TEXT, created_at INTEGER (ms since epoch)

import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import path from "node:path";

const dataDir =
  process.env.DATA_DIR ?? path.resolve(import.meta.dir, "../../data");
mkdirSync(dataDir, { recursive: true });

export const dbPath = path.join(dataDir, "voice-hisaab.db");
export const db = new Database(dbPath, { create: true });

db.exec(`
  CREATE TABLE IF NOT EXISTS ledger_entries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    type TEXT NOT NULL,
    amount REAL NOT NULL,
    person TEXT,
    item TEXT,
    raw_text TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )
`);

export interface EntryRow {
  id: number;
  type: string;
  amount: number;
  person: string | null;
  item: string | null;
  raw_text: string;
  created_at: number; // ms since epoch
}
