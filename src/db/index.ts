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
  db.exec(`
    CREATE TABLE IF NOT EXISTS papers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      interest_id INTEGER NOT NULL,
      source TEXT NOT NULL,
      external_id TEXT NOT NULL,
      doi TEXT,
      title TEXT NOT NULL,
      authors_json TEXT NOT NULL,
      abstract TEXT,
      published_at TEXT,
      pdf_url TEXT,
      landing_url TEXT,
      created_at TEXT NOT NULL,
      UNIQUE(interest_id, source, external_id),
      FOREIGN KEY(interest_id) REFERENCES research_interests(id) ON DELETE CASCADE
    );
  `);
  // Migration for extraction columns
  try { db.exec(`ALTER TABLE papers ADD COLUMN extraction_status TEXT DEFAULT 'pending'`); } catch {}
  try { db.exec(`ALTER TABLE papers ADD COLUMN page_count INTEGER`); } catch {}
  try { db.exec(`ALTER TABLE papers ADD COLUMN word_count INTEGER`); } catch {}
  try { db.exec(`ALTER TABLE papers ADD COLUMN extracted_text TEXT`); } catch {}
  try { db.exec(`ALTER TABLE papers ADD COLUMN extraction_error TEXT`); } catch {}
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

export type Paper = {
  id: number;
  interest_id: number;
  source: string;
  external_id: string;
  doi: string | null;
  title: string;
  authors_json: string;
  abstract: string | null;
  published_at: string | null;
  pdf_url: string | null;
  landing_url: string | null;
  created_at: string;
  extraction_status?: string | null;
  page_count?: number | null;
  word_count?: number | null;
  extracted_text?: string | null;
  extraction_error?: string | null;
};

export type PaperCreate = {
  interest_id: number;
  source: string;
  external_id: string;
  doi?: string | null;
  title: string;
  authors_json: string;
  abstract?: string | null;
  published_at?: string | null;
  pdf_url?: string | null;
  landing_url?: string | null;
};

export function listPapers(db: Database.Database, interestId?: number): Paper[] {
  const base = `SELECT id, interest_id, source, external_id, doi, title, authors_json, abstract, published_at, pdf_url, landing_url, created_at, extraction_status, page_count, word_count, extracted_text, extraction_error FROM papers`;
  if (interestId != null) {
    const stmt = db.prepare(`${base} WHERE interest_id = ? ORDER BY created_at DESC`);
    return stmt.all(interestId) as unknown as Paper[];
  }
  const stmt = db.prepare(`${base} ORDER BY created_at DESC`);
  return stmt.all() as unknown as Paper[];
}

export function createPaper(db: Database.Database, data: PaperCreate): Paper | null {
  const stmt = db.prepare(`
    INSERT OR IGNORE INTO papers (
      interest_id, source, external_id, doi, title, authors_json, abstract, published_at, pdf_url, landing_url, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
  `);
  try {
    stmt.run(
      data.interest_id,
      data.source,
      data.external_id,
      data.doi ?? null,
      data.title,
      data.authors_json,
      data.abstract ?? null,
      data.published_at ?? null,
      data.pdf_url ?? null,
      data.landing_url ?? null
    );
  } catch {
    return null;
  }
  const get = db.prepare(`SELECT id, interest_id, source, external_id, doi, title, authors_json, abstract, published_at, pdf_url, landing_url, created_at, extraction_status, page_count, word_count, extracted_text, extraction_error FROM papers WHERE interest_id = ? AND source = ? AND external_id = ?`);
  const row = get.get(data.interest_id, data.source, data.external_id) as unknown as Paper | undefined;
  return row ?? null;
}

export function getPaperById(db: Database.Database, id: number): Paper | undefined {
  const stmt = db.prepare(`SELECT id, interest_id, source, external_id, doi, title, authors_json, abstract, published_at, pdf_url, landing_url, created_at, extraction_status, page_count, word_count, extracted_text, extraction_error FROM papers WHERE id = ?`);
  return stmt.get(id) as unknown as Paper | undefined;
}
