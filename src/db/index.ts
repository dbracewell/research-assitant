import Database from 'better-sqlite3';
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { normalizeDoi, paperMatches } from '../paper-identity.js';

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
    db.exec(`UPDATE research_interests SET sources_enabled = '{"arxiv":true,"openalex":true,"acl_anthology":true}' WHERE sources_enabled IS NULL`);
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
      warnings_json TEXT,
      started_at TEXT NOT NULL,
      finished_at TEXT
    );
  `);
  // Source warnings are kept with the run so scheduled runs are visible too.
  try { db.exec(`ALTER TABLE runs ADD COLUMN warnings_json TEXT`); } catch {}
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
  // Page text is stored separately so extraction diagnostics can identify the
  // source page without sending the complete PDF text to the browser.
  try { db.exec(`ALTER TABLE papers ADD COLUMN extracted_pages_json TEXT`); } catch {}
  try { db.exec(`ALTER TABLE papers ADD COLUMN extraction_error TEXT`); } catch {}
  // Migration for analysis columns
  try { db.exec(`ALTER TABLE papers ADD COLUMN analysis_status TEXT DEFAULT 'pending'`); } catch {}
  try { db.exec(`ALTER TABLE papers ADD COLUMN summary TEXT`); } catch {}
  try { db.exec(`ALTER TABLE papers ADD COLUMN analysis_error TEXT`); } catch {}
  // Migration for triage columns (dismissal and personal notes)
  try { db.exec(`ALTER TABLE papers ADD COLUMN dismissed INTEGER NOT NULL DEFAULT 0`); } catch {}
  try { db.exec(`ALTER TABLE papers ADD COLUMN note TEXT`); } catch {}
  // Research ideas table
  db.exec(`
    CREATE TABLE IF NOT EXISTS research_ideas (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      paper_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      gap_description TEXT NOT NULL,
      proposed_followup TEXT NOT NULL,
      evidence_page INTEGER,
      evidence_section TEXT,
      evidence_quote TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY(paper_id) REFERENCES papers(id) ON DELETE CASCADE
    );
  `);
  // Migration for triage columns (starring and personal notes)
  try { db.exec(`ALTER TABLE research_ideas ADD COLUMN starred INTEGER NOT NULL DEFAULT 0`); } catch {}
  try { db.exec(`ALTER TABLE research_ideas ADD COLUMN note TEXT`); } catch {}
  // Evidence is nullable only for rows created before grounded ideas existed.
  // New LLM results always populate all three fields.
  try { db.exec(`ALTER TABLE research_ideas ADD COLUMN evidence_page INTEGER`); } catch {}
  try { db.exec(`ALTER TABLE research_ideas ADD COLUMN evidence_section TEXT`); } catch {}
  try { db.exec(`ALTER TABLE research_ideas ADD COLUMN evidence_quote TEXT`); } catch {}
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

export type ExtractedPage = {
  page: number;
  text: string;
};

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
  extracted_pages_json?: string | null;
  extraction_error?: string | null;
  analysis_status?: string | null;
  summary?: string | null;
  analysis_error?: string | null;
  dismissed?: number | null;
  note?: string | null;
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

export const PAPER_COLUMNS = `id, interest_id, source, external_id, doi, title, authors_json, abstract, published_at, pdf_url, landing_url, created_at, extraction_status, page_count, word_count, extracted_text, extracted_pages_json, extraction_error, analysis_status, summary, analysis_error, dismissed, note`;

export type PaperListOptions = {
  interestId?: number;
  includeDismissed?: boolean;
};

export function listPapers(db: Database.Database, options: number | PaperListOptions = {}): Paper[] {
  // Accepts a legacy positional interestId, or an options object.
  const opts = typeof options === 'number' ? { interestId: options } : options;
  const where: string[] = [];
  const params: number[] = [];
  if (opts.interestId != null) {
    where.push('interest_id = ?');
    params.push(opts.interestId);
  }
  if (!opts.includeDismissed) {
    where.push(`IFNULL(dismissed, 0) = 0`);
  }
  const whereClause = where.length > 0 ? ` WHERE ${where.join(' AND ')}` : '';
  const stmt = db.prepare(`SELECT ${PAPER_COLUMNS} FROM papers${whereClause} ORDER BY created_at DESC`);
  return stmt.all(...params) as unknown as Paper[];
}

export type PaperUpsertResult = {
  paper: Paper;
  created: boolean;
};

/**
 * Store a paper once per interest, using both DOI and title identity. The
 * source/external-id constraint is only a fallback: two repositories can use
 * different ids for the same paper, and one record may not have a DOI yet.
 */
export function upsertPaper(db: Database.Database, data: PaperCreate): PaperUpsertResult {
  const save = db.transaction((): PaperUpsertResult => {
    const doi = normalizeDoi(data.doi);
    const rows = db.prepare(`SELECT ${PAPER_COLUMNS} FROM papers WHERE interest_id = ?`)
      .all(data.interest_id) as unknown as Paper[];

    const identityMatch = rows.find(row => paperMatches(data, row));
    const sourceMatch = rows.find(row => row.source === data.source && row.external_id === data.external_id);
    const existing = identityMatch ?? sourceMatch;

    if (!existing) {
      const info = db.prepare(`
        INSERT INTO papers (
          interest_id, source, external_id, doi, title, authors_json, abstract, published_at, pdf_url, landing_url, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
      `).run(
        data.interest_id,
        data.source,
        data.external_id,
        doi,
        data.title,
        data.authors_json,
        data.abstract ?? null,
        data.published_at ?? null,
        data.pdf_url ?? null,
        data.landing_url ?? null,
      );
      const paper = getPaperById(db, Number(info.lastInsertRowid));
      if (!paper) throw new Error('Paper insert did not return a row');
      return { paper, created: true };
    }

    const merged = mergePaperMetadata(existing, data);
    db.prepare(`
      UPDATE papers
      SET doi = ?, title = ?, authors_json = ?, abstract = ?, published_at = ?, pdf_url = ?, landing_url = ?
      WHERE id = ?
    `).run(
      merged.doi,
      merged.title,
      merged.authors_json,
      merged.abstract,
      merged.published_at,
      merged.pdf_url,
      merged.landing_url,
      existing.id,
    );
    const paper = getPaperById(db, existing.id);
    if (!paper) throw new Error('Paper update did not return a row');
    return { paper, created: false };
  });
  return save();
}

export function createPaper(db: Database.Database, data: PaperCreate): Paper | null {
  return upsertPaper(db, data).paper;
}

function parseAuthors(raw: string): string[] {
  try {
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) return [];
    return value
      .filter((author): author is string => typeof author === 'string')
      .map(author => author.trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

function mergeAuthors(existing: string, incoming: string): string {
  const authors = parseAuthors(existing);
  for (const author of parseAuthors(incoming)) {
    if (!authors.includes(author)) authors.push(author);
  }
  return JSON.stringify(authors);
}

function pdfUrlRank(url: string | null | undefined): number {
  if (!url) return -1;
  let path = url;
  try {
    path = new URL(url).pathname;
  } catch {
    path = url.split(/[?#]/, 1)[0];
  }
  const lower = path.toLowerCase();
  const fullUrl = url.toLowerCase();
  if ((fullUrl.includes('arxiv.org/pdf/') || fullUrl.includes('aclanthology.org/')) && (lower.includes('/pdf/') || lower.endsWith('.pdf'))) {
    return 3;
  }
  return lower.endsWith('.pdf') ? 2 : 0;
}

function mergePaperMetadata(existing: Paper, incoming: PaperCreate): Pick<Paper, 'doi' | 'title' | 'authors_json' | 'abstract' | 'published_at' | 'pdf_url' | 'landing_url'> {
  const existingDoi = normalizeDoi(existing.doi);
  const incomingDoi = normalizeDoi(incoming.doi);
  const existingPdf = existing.pdf_url ?? null;
  const incomingPdf = incoming.pdf_url ?? null;
  const pdfUrl = pdfUrlRank(incomingPdf) > pdfUrlRank(existingPdf) ? incomingPdf : existingPdf ?? incomingPdf;
  return {
    doi: existingDoi ?? incomingDoi,
    title: existing.title.trim() ? existing.title : incoming.title,
    authors_json: mergeAuthors(existing.authors_json, incoming.authors_json),
    abstract: existing.abstract?.trim() ? existing.abstract : incoming.abstract ?? null,
    published_at: existing.published_at?.trim() ? existing.published_at : incoming.published_at ?? null,
    pdf_url: pdfUrl,
    landing_url: existing.landing_url?.trim() ? existing.landing_url : incoming.landing_url ?? null,
  };
}

export function getPaperById(db: Database.Database, id: number): Paper | undefined {
  const stmt = db.prepare(`SELECT ${PAPER_COLUMNS} FROM papers WHERE id = ?`);
  return stmt.get(id) as unknown as Paper | undefined;
}

export type PaperTriageUpdate = {
  dismissed?: boolean;
  note?: string;
};

export function updatePaperTriage(db: Database.Database, id: number, data: PaperTriageUpdate): Paper | undefined {
  const current = getPaperById(db, id);
  if (!current) return undefined;
  const dismissed = data.dismissed === undefined
    ? (current.dismissed ?? 0)
    : (data.dismissed ? 1 : 0);
  const note = data.note === undefined ? current.note ?? null : (data.note === '' ? null : data.note);
  db.prepare(`UPDATE papers SET dismissed = ?, note = ? WHERE id = ?`).run(dismissed, note, id);
  return getPaperById(db, id);
}

export type ResearchIdea = {
  id: number;
  paper_id: number;
  title: string;
  gap_description: string;
  proposed_followup: string;
  evidence_page?: number | null;
  evidence_section?: string | null;
  evidence_quote?: string | null;
  created_at: string;
  starred?: number | null;
  note?: string | null;
};

export type IdeaTriageUpdate = {
  starred?: boolean;
  note?: string;
};

export function updateIdeaTriage(db: Database.Database, id: number, data: IdeaTriageUpdate): ResearchIdea | undefined {
  const get = db.prepare(
    `SELECT id, paper_id, title, gap_description, proposed_followup, evidence_page, evidence_section, evidence_quote, created_at, starred, note FROM research_ideas WHERE id = ?`
  );
  const current = get.get(id) as unknown as ResearchIdea | undefined;
  if (!current) return undefined;
  const starred = data.starred === undefined
    ? (current.starred ?? 0)
    : (data.starred ? 1 : 0);
  const note = data.note === undefined ? current.note ?? null : (data.note === '' ? null : data.note);
  db.prepare(`UPDATE research_ideas SET starred = ?, note = ? WHERE id = ?`).run(starred, note, id);
  return get.get(id) as unknown as ResearchIdea | undefined;
}

export function setAnalysisState(
  db: Database.Database,
  paperId: number,
  status: 'pending' | 'analyzed' | 'failed',
  summary: string | null = null,
  error: string | null = null,
): void {
  if (status === 'analyzed') {
    if (summary === null) throw new Error('A successful analysis requires a summary');
    db.prepare(
      `UPDATE papers SET analysis_status = ?, summary = ?, analysis_error = ? WHERE id = ?`,
    ).run(status, summary, error, paperId);
    return;
  }

  // Pending and failed refreshes must not erase the last successful summary.
  db.prepare(
    `UPDATE papers SET analysis_status = ?, analysis_error = ? WHERE id = ?`,
  ).run(status, error, paperId);
}

type ResearchIdeaInput = Pick<
  ResearchIdea,
  'title' | 'gap_description' | 'proposed_followup' | 'evidence_page' | 'evidence_section' | 'evidence_quote'
>;

function normalizeIdeaText(value: string): string {
  return value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
}

function sameEvidence(left: ResearchIdeaInput, right: ResearchIdeaInput): boolean {
  return left.evidence_page === right.evidence_page
    && (left.evidence_section ?? '') === (right.evidence_section ?? '')
    && (left.evidence_quote ?? '') === (right.evidence_quote ?? '');
}

function sameIdeaContent(left: ResearchIdeaInput, right: ResearchIdeaInput): boolean {
  return normalizeIdeaText(left.title) === normalizeIdeaText(right.title)
    && normalizeIdeaText(left.gap_description) === normalizeIdeaText(right.gap_description)
    && normalizeIdeaText(left.proposed_followup) === normalizeIdeaText(right.proposed_followup)
    && sameEvidence(left, right);
}

function sameIdeaAngle(left: ResearchIdeaInput, right: ResearchIdeaInput): boolean {
  return normalizeIdeaText(left.gap_description) === normalizeIdeaText(right.gap_description)
    && normalizeIdeaText(left.proposed_followup) === normalizeIdeaText(right.proposed_followup);
}

function hasProtectedTriage(idea: ResearchIdea): boolean {
  return idea.starred === 1 || Boolean(idea.note?.trim());
}

/**
 * Match exact content first so reordered LLM output cannot swap row identities.
 * A second pass recognizes a title-only edit by the stable gap/follow-up angle.
 */
function matchIdeasForReconciliation(existing: ResearchIdea[], incoming: ResearchIdeaInput[]): Map<number, number> {
  const matches = new Map<number, number>();
  const usedExisting = new Set<number>();

  const match = (predicate: (current: ResearchIdea, idea: ResearchIdeaInput) => boolean) => {
    incoming.forEach((idea, incomingIndex) => {
      if (matches.has(incomingIndex)) return;
      const existingIndex = existing.findIndex((current, index) => !usedExisting.has(index) && predicate(current, idea));
      if (existingIndex === -1) return;
      matches.set(incomingIndex, existingIndex);
      usedExisting.add(existingIndex);
    });
  };

  match(sameIdeaContent);
  match(sameIdeaAngle);
  return matches;
}

/**
 * Reconcile a fresh LLM result without replacing row identities or triage.
 * Exact matches and title-only edits update in place. Protected ideas that are
 * no longer returned stay untouched; only unprotected stale ideas are removed.
 */
export function replacePaperIdeas(db: Database.Database, paperId: number, ideas: ResearchIdeaInput[]): number {
  const tx = db.transaction((list: ResearchIdeaInput[]) => {
    const existing = listIdeasForPaper(db, paperId);
    const matches = matchIdeasForReconciliation(existing, list);
    const matchedIds = new Set<number>();
    const update = db.prepare(`
      UPDATE research_ideas
      SET title = ?, gap_description = ?, proposed_followup = ?,
          evidence_page = ?, evidence_section = ?, evidence_quote = ?
      WHERE id = ?
    `);
    const insert = db.prepare(`
      INSERT INTO research_ideas (
        paper_id, title, gap_description, proposed_followup,
        evidence_page, evidence_section, evidence_quote, created_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))
    `);
    const remove = db.prepare(`DELETE FROM research_ideas WHERE id = ?`);

    list.forEach((idea, incomingIndex) => {
      const existingIndex = matches.get(incomingIndex);
      if (existingIndex === undefined) {
        insert.run(
          paperId,
          idea.title,
          idea.gap_description,
          idea.proposed_followup,
          idea.evidence_page ?? null,
          idea.evidence_section ?? null,
          idea.evidence_quote ?? null,
        );
        return;
      }
      const current = existing[existingIndex];
      matchedIds.add(current.id);
      update.run(
        idea.title,
        idea.gap_description,
        idea.proposed_followup,
        idea.evidence_page ?? null,
        idea.evidence_section ?? null,
        idea.evidence_quote ?? null,
        current.id,
      );
    });

    for (const current of existing) {
      if (!matchedIds.has(current.id) && !hasProtectedTriage(current)) {
        remove.run(current.id);
      }
    }
  });
  tx(ideas);
  return ideas.length;
}

const IDEA_COLUMNS = `id, paper_id, title, gap_description, proposed_followup, evidence_page, evidence_section, evidence_quote, created_at, starred, note`;

export function listIdeasForPaper(db: Database.Database, paperId: number): ResearchIdea[] {
  const stmt = db.prepare(
    `SELECT ${IDEA_COLUMNS} FROM research_ideas WHERE paper_id = ? ORDER BY created_at, id`,
  );
  return stmt.all(paperId) as unknown as ResearchIdea[];
}

export type ResearchIdeaWithPaper = ResearchIdea & {
  paper_title: string;
  paper_id: number;
  pdf_url: string | null;
  interest_id: number;
  paper_dismissed: number;
};

export type IdeaListOptions = {
  interestId?: number;
  starredOnly?: boolean;
  includeDismissed?: boolean;
};

export function listAllIdeas(db: Database.Database, options: IdeaListOptions = {}): ResearchIdeaWithPaper[] {
  const where: string[] = [];
  const params: number[] = [];
  if (options.interestId != null) {
    where.push('p.interest_id = ?');
    params.push(options.interestId);
  }
  if (options.starredOnly) {
    where.push('IFNULL(ri.starred, 0) = 1');
  }
  if (!options.includeDismissed) {
    where.push('IFNULL(p.dismissed, 0) = 0');
  }
  const whereClause = where.length > 0 ? ` WHERE ${where.join(' AND ')}` : '';
  const stmt = db.prepare(`
    SELECT ri.id, ri.paper_id, ri.title, ri.gap_description, ri.proposed_followup,
           ri.evidence_page, ri.evidence_section, ri.evidence_quote, ri.created_at, ri.starred, ri.note,
           p.title AS paper_title, p.pdf_url, p.interest_id, IFNULL(p.dismissed, 0) AS paper_dismissed
    FROM research_ideas ri
    JOIN papers p ON p.id = ri.paper_id
    ${whereClause}
    ORDER BY ri.created_at DESC, ri.id DESC
  `);
  return stmt.all(...params) as unknown as ResearchIdeaWithPaper[];
}

export type RunTrigger = 'scheduled' | 'manual';

export type RunStatus = 'running' | 'completed' | 'failed';

export type RunWarning = {
  source: string;
  error: string;
};

export type Run = {
  id: number;
  interest_id: number;
  trigger: RunTrigger;
  status: RunStatus;
  papers_found: number;
  pdfs_extracted: number;
  papers_analyzed: number;
  error_summary: string | null;
  warnings: RunWarning[];
  started_at: string;
  finished_at: string | null;
};

type RunRow = Omit<Run, 'warnings'> & { warnings_json: string | null };

const RUN_COLUMNS = `id, interest_id, trigger, status, papers_found, pdfs_extracted, papers_analyzed, error_summary, warnings_json, started_at, finished_at`;

function isRunWarning(value: unknown): value is RunWarning {
  if (typeof value !== 'object' || value === null) return false;
  const entries = Object.entries(value);
  const source = entries.find(([key]) => key === 'source')?.[1];
  const error = entries.find(([key]) => key === 'error')?.[1];
  return typeof source === 'string' && typeof error === 'string';
}

function parseRunWarnings(raw: string | null): RunWarning[] {
  if (!raw) return [];
  try {
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) return [];
    return value.filter(isRunWarning).map(warning => ({ source: warning.source, error: warning.error }));
  } catch {
    return [];
  }
}

function toRun(row: RunRow): Run {
  const { warnings_json, ...run } = row;
  return { ...run, warnings: parseRunWarnings(warnings_json) };
}

export function createRun(
  db: Database.Database,
  data: { interest_id: number; trigger: RunTrigger },
): number {
  const stmt = db.prepare(`
    INSERT INTO runs (interest_id, trigger, status, papers_found, pdfs_extracted, papers_analyzed, error_summary, warnings_json, started_at, finished_at)
    VALUES (?, ?, 'running', 0, 0, 0, NULL, '[]', datetime('now'), NULL)
  `);
  const info = stmt.run(data.interest_id, data.trigger);
  return Number(info.lastInsertRowid);
}

export function updateRunProgress(
  db: Database.Database,
  runId: number,
  result: {
    papersFound: number;
    pdfsExtracted: number;
    papersAnalyzed: number;
    warnings: RunWarning[];
    errorSummary: string | null;
  },
): void {
  const stmt = db.prepare(`
    UPDATE runs
    SET papers_found = ?, pdfs_extracted = ?, papers_analyzed = ?, warnings_json = ?, error_summary = ?
    WHERE id = ?
  `);
  stmt.run(
    result.papersFound,
    result.pdfsExtracted,
    result.papersAnalyzed,
    JSON.stringify(result.warnings),
    result.errorSummary,
    runId,
  );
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
    warnings?: RunWarning[];
  },
): void {
  const stmt = db.prepare(`
    UPDATE runs
    SET status = ?, papers_found = ?, pdfs_extracted = ?, papers_analyzed = ?, error_summary = ?,
        warnings_json = COALESCE(?, warnings_json), finished_at = datetime('now')
    WHERE id = ?
  `);
  stmt.run(
    result.status,
    result.papers_found,
    result.pdfs_extracted,
    result.papers_analyzed,
    result.error_summary,
    result.warnings === undefined ? null : JSON.stringify(result.warnings),
    runId,
  );
}

export function getRunById(db: Database.Database, runId: number): Run | undefined {
  const stmt = db.prepare(`SELECT ${RUN_COLUMNS} FROM runs WHERE id = ?`);
  const row = stmt.get(runId) as unknown as RunRow | undefined;
  return row ? toRun(row) : undefined;
}

export function listRuns(db: Database.Database, interestId?: number, limit = 100): Run[] {
  const base = `SELECT ${RUN_COLUMNS} FROM runs`;
  if (interestId != null) {
    const stmt = db.prepare(`${base} WHERE interest_id = ? ORDER BY started_at DESC, id DESC LIMIT ?`);
    const rows = stmt.all(interestId, limit) as unknown as RunRow[];
    return rows.map(toRun);
  }
  const stmt = db.prepare(`${base} ORDER BY started_at DESC, id DESC LIMIT ?`);
  const rows = stmt.all(limit) as unknown as RunRow[];
  return rows.map(toRun);
}

export function getActiveRunForInterest(db: Database.Database, interestId: number): Run | undefined {
  const stmt = db.prepare(`SELECT ${RUN_COLUMNS} FROM runs WHERE interest_id = ? AND status = 'running' ORDER BY id DESC LIMIT 1`);
  const row = stmt.get(interestId) as unknown as RunRow | undefined;
  return row ? toRun(row) : undefined;
}

export function deleteRunsForInterest(db: Database.Database, interestId: number): void {
  const stmt = db.prepare(`DELETE FROM runs WHERE interest_id = ?`);
  stmt.run(interestId);
}
