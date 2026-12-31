import Database from 'better-sqlite3';
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';

export type ResearchInterest = {
  id: number;
  name: string;
  query: string;
  created_at: string;
  sources_enabled?: string;
  cron_expression: string | null;
  schedule_enabled: number | null;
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
  // Migration for sources_enabled
  try { db.exec(`ALTER TABLE research_interests ADD COLUMN sources_enabled TEXT`); } catch {}
  // Set default for existing rows
  try {
    db.exec(`UPDATE research_interests SET sources_enabled = '{\"arxiv\":true,\"openalex\":true,\"acl_anthology\":true}' WHERE sources_enabled IS NULL`);
  } catch {}
  // Migration for cron schedule columns
  try { db.exec(`ALTER TABLE research_interests ADD COLUMN cron_expression TEXT`); } catch {}
  try { db.exec(`ALTER TABLE research_interests ADD COLUMN schedule_enabled INTEGER DEFAULT 0`); } catch {}
  // Runs history table
  db.exec(`
    CREATE TABLE IF NOT EXISTS runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      interest_id INTEGER NOT NULL,
      trigger TEXT NOT NULL,
      status TEXT NOT NULL,
      papers_found INTEGER NOT NULL DEFAULT 0,
      pdfs_extracted INTEGER NOT NULL DEFAULT 0,
      papers_analyzed INTEGER NOT NULL DEFAULT 0,
      error_summary TEXT,
      started_at TEXT NOT NULL,
      finished_at TEXT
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
  // Migration for analysis columns
  try { db.exec(`ALTER TABLE papers ADD COLUMN analysis_status TEXT DEFAULT 'pending'`); } catch {}
  try { db.exec(`ALTER TABLE papers ADD COLUMN summary TEXT`); } catch {}
  try { db.exec(`ALTER TABLE papers ADD COLUMN analysis_error TEXT`); } catch {}
  // Research ideas table
  db.exec(`
    CREATE TABLE IF NOT EXISTS research_ideas (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      paper_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      gap_description TEXT NOT NULL,
      proposed_followup TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY(paper_id) REFERENCES papers(id) ON DELETE CASCADE
    );
  `);
  return db;
}

export type InterestCreate = { name: string; query: string; sources_enabled?: string };

export function createInterest(db: Database.Database, data: InterestCreate): ResearchInterest {
  const sources = data.sources_enabled ?? '{"arxiv":true,"openalex":true,"acl_anthology":true}';
  const stmt = db.prepare(
    `INSERT INTO research_interests (name, query, created_at, sources_enabled) VALUES (?, ?, datetime('now'), ?)`
  );
  const info = stmt.run(data.name, data.query, sources);
  const id = Number(info.lastInsertRowid);
  return getInterestById(db, id)!;
}

export function listInterests(db: Database.Database): ResearchInterest[] {
  const stmt = db.prepare(
    `SELECT id, name, query, created_at, sources_enabled, cron_expression, schedule_enabled FROM research_interests ORDER BY created_at DESC`
  );
  return stmt.all() as unknown as ResearchInterest[];
}

export function getInterestById(db: Database.Database, id: number): ResearchInterest | undefined {
  const stmt = db.prepare(
    `SELECT id, name, query, created_at, sources_enabled, cron_expression, schedule_enabled FROM research_interests WHERE id = ?`
  );
  const row = stmt.get(id) as unknown as ResearchInterest | undefined;
  return row ?? undefined;
}

export type InterestUpdate = Partial<Pick<ResearchInterest, 'name' | 'query' | 'sources_enabled' | 'cron_expression' | 'schedule_enabled'>>;

export function updateInterest(db: Database.Database, id: number, data: InterestUpdate): ResearchInterest | undefined {
  const current = getInterestById(db, id);
  if (!current) return undefined;
  const name = data.name ?? current.name;
  const query = data.query ?? current.query;
  const sources_enabled = data.sources_enabled ?? current.sources_enabled;
  const cron_expression = data.cron_expression === undefined ? current.cron_expression : data.cron_expression;
  const schedule_enabled = data.schedule_enabled === undefined ? current.schedule_enabled : data.schedule_enabled;
  const stmt = db.prepare(
    `UPDATE research_interests SET name = ?, query = ?, sources_enabled = ?, cron_expression = ?, schedule_enabled = ? WHERE id = ?`
  );
  stmt.run(name, query, sources_enabled, cron_expression, schedule_enabled ?? null, id);
  return getInterestById(db, id);
}

export function deleteInterest(db: Database.Database, id: number): boolean {
  const stmt = db.prepare(`DELETE FROM research_interests WHERE id = ?`);
  const info = stmt.run(id);
  return info.changes > 0;
}

// papers and research_ideas rows cascade on interest delete; runs are not
// covered by a foreign key, so clean them up explicitly.
export function deleteInterestWithRuns(db: Database.Database, id: number): boolean {
  const tx = db.transaction(() => {
    deleteRunsForInterest(db, id);
    const stmt = db.prepare(`DELETE FROM research_interests WHERE id = ?`);
    const info = stmt.run(id);
    return info.changes > 0;
  });
  return tx();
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
  analysis_status?: string | null;
  summary?: string | null;
  analysis_error?: string | null;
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

export const PAPER_COLUMNS = `id, interest_id, source, external_id, doi, title, authors_json, abstract, published_at, pdf_url, landing_url, created_at, extraction_status, page_count, word_count, extracted_text, extraction_error, analysis_status, summary, analysis_error`;

export function listPapers(db: Database.Database, interestId?: number): Paper[] {
  const base = `SELECT ${PAPER_COLUMNS} FROM papers`;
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
  const get = db.prepare(`SELECT ${PAPER_COLUMNS} FROM papers WHERE interest_id = ? AND source = ? AND external_id = ?`);
  const row = get.get(data.interest_id, data.source, data.external_id) as unknown as Paper | undefined;
  return row ?? null;
}

export function getPaperById(db: Database.Database, id: number): Paper | undefined {
  const stmt = db.prepare(`SELECT ${PAPER_COLUMNS} FROM papers WHERE id = ?`);
  return stmt.get(id) as unknown as Paper | undefined;
}

export type ResearchIdea = {
  id: number;
  paper_id: number;
  title: string;
  gap_description: string;
  proposed_followup: string;
  created_at: string;
};

export function setAnalysisState(
  db: Database.Database,
  paperId: number,
  status: 'pending' | 'analyzed' | 'failed',
  summary: string | null = null,
  error: string | null = null,
): void {
  db.prepare(
    `UPDATE papers SET analysis_status = ?, summary = ?, analysis_error = ? WHERE id = ?`,
  ).run(status, summary, error, paperId);
}

export function replacePaperIdeas(db: Database.Database, paperId: number, ideas: Array<Pick<ResearchIdea, 'title' | 'gap_description' | 'proposed_followup'>>): number {
  const tx = db.transaction((list: typeof ideas) => {
    db.prepare(`DELETE FROM research_ideas WHERE paper_id = ?`).run(paperId);
    const insert = db.prepare(`
      INSERT INTO research_ideas (paper_id, title, gap_description, proposed_followup, created_at)
      VALUES (?, ?, ?, ?, datetime('now'))
    `);
    for (const idea of list) {
      insert.run(paperId, idea.title, idea.gap_description, idea.proposed_followup);
    }
  });
  tx(ideas);
  return ideas.length;
}

export function listIdeasForPaper(db: Database.Database, paperId: number): ResearchIdea[] {
  const stmt = db.prepare(
    `SELECT id, paper_id, title, gap_description, proposed_followup, created_at FROM research_ideas WHERE paper_id = ? ORDER BY created_at, id`,
  );
  return stmt.all(paperId) as unknown as ResearchIdea[];
}

export type ResearchIdeaWithPaper = ResearchIdea & {
  paper_title: string;
  paper_id: number;
  pdf_url: string | null;
};

export function listAllIdeas(db: Database.Database): ResearchIdeaWithPaper[] {
  const stmt = db.prepare(`
    SELECT ri.id, ri.paper_id, ri.title, ri.gap_description, ri.proposed_followup, ri.created_at,
           p.title AS paper_title, p.pdf_url
    FROM research_ideas ri
    JOIN papers p ON p.id = ri.paper_id
    ORDER BY ri.created_at DESC, ri.id DESC
  `);
  return stmt.all() as unknown as ResearchIdeaWithPaper[];
}

export type RunTrigger = 'scheduled' | 'manual';

export type RunStatus = 'running' | 'completed' | 'failed';

export type Run = {
  id: number;
  interest_id: number;
  trigger: RunTrigger;
  status: RunStatus;
  papers_found: number;
  pdfs_extracted: number;
  papers_analyzed: number;
  error_summary: string | null;
  started_at: string;
  finished_at: string | null;
};

export function createRun(
  db: Database.Database,
  data: { interest_id: number; trigger: RunTrigger },
): number {
  const stmt = db.prepare(`
    INSERT INTO runs (interest_id, trigger, status, papers_found, pdfs_extracted, papers_analyzed, error_summary, started_at, finished_at)
    VALUES (?, ?, 'running', 0, 0, 0, NULL, datetime('now'), NULL)
  `);
  const info = stmt.run(data.interest_id, data.trigger);
  return Number(info.lastInsertRowid);
}

export function finishRun(
  db: Database.Database,
  runId: number,
  result: {
    status: Exclude<RunStatus, 'running'>;
    papers_found: number;
    pdfs_extracted: number;
    papers_analyzed: number;
    error_summary: string | null;
  },
): void {
  const stmt = db.prepare(`
    UPDATE runs SET status = ?, papers_found = ?, pdfs_extracted = ?, papers_analyzed = ?, error_summary = ?, finished_at = datetime('now') WHERE id = ?
  `);
  stmt.run(result.status, result.papers_found, result.pdfs_extracted, result.papers_analyzed, result.error_summary, runId);
}

export function listRuns(db: Database.Database, interestId?: number, limit = 100): Run[] {
  const base = `SELECT id, interest_id, trigger, status, papers_found, pdfs_extracted, papers_analyzed, error_summary, started_at, finished_at FROM runs`;
  if (interestId != null) {
    const stmt = db.prepare(`${base} WHERE interest_id = ? ORDER BY started_at DESC, id DESC LIMIT ?`);
    return stmt.all(interestId, limit) as unknown as Run[];
  }
  const stmt = db.prepare(`${base} ORDER BY started_at DESC, id DESC LIMIT ?`);
  return stmt.all(limit) as unknown as Run[];
}

export function getActiveRunForInterest(db: Database.Database, interestId: number): Run | undefined {
  const stmt = db.prepare(`SELECT id, interest_id, trigger, status, papers_found, pdfs_extracted, papers_analyzed, error_summary, started_at, finished_at FROM runs WHERE interest_id = ? AND status = 'running' ORDER BY id DESC LIMIT 1`);
  const row = stmt.get(interestId) as unknown as Run | undefined;
  return row ?? undefined;
}

export function deleteRunsForInterest(db: Database.Database, interestId: number): void {
  const stmt = db.prepare(`DELETE FROM runs WHERE interest_id = ?`);
  stmt.run(interestId);
}
