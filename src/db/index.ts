import Database from 'better-sqlite3';
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';

export type ResearchInterest = {
  id: number;
  name: string;
  query: string;
  created_at: string;
};

function getDbPath() {
  return process.env.DB_PATH ?? join(process.cwd(), 'data', 'research.db');
}

function ensureDir() {
  const path = getDbPath();
  const dir = path.substring(0, path.lastIndexOf('/'));
  try {
    mkdirSync(dir, { recursive: true });
  } catch {}
}

export function getDb(): Database.Database {
  ensureDir();
  const db = new Database(getDbPath());
  db.exec(`
    CREATE TABLE IF NOT EXISTS research_interests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      query TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
  `);
  return db;
}

export type InterestCreate = { name: string; query: string };

export function createInterest(db: Database.Database, data: InterestCreate): ResearchInterest {
  const stmt = db.prepare(
    `INSERT INTO research_interests (name, query, created_at) VALUES (?, ?, datetime('now'))`
  );
  const info = stmt.run(data.name, data.query);
  const id = Number(info.lastInsertRowid);
  return getInterestById(db, id)!;
}

export function listInterests(db: Database.Database): ResearchInterest[] {
  const stmt = db.prepare(
    `SELECT id, name, query, created_at FROM research_interests ORDER BY created_at DESC`
  );
  return stmt.all() as unknown as ResearchInterest[];
}

export function getInterestById(db: Database.Database, id: number): ResearchInterest | undefined {
  const stmt = db.prepare(
    `SELECT id, name, query, created_at FROM research_interests WHERE id = ?`
  );
  const row = stmt.get(id) as unknown as ResearchInterest | undefined;
  return row ?? undefined;
}

export function deleteInterest(db: Database.Database, id: number): boolean {
  const stmt = db.prepare(`DELETE FROM research_interests WHERE id = ?`);
  const info = stmt.run(id);
  return info.changes > 0;
}
