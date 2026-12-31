import { describe, it, expect, beforeEach } from 'vitest';
import { getDb, createInterest, listInterests, deleteInterest, type InterestCreate, createPaper, listPapers, replacePaperIdeas, updateIdeaTriage, updatePaperTriage, listAllIdeas } from './db/index.js';
import Database from 'better-sqlite3';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import type { Database as DBType } from 'better-sqlite3';

describe('Research interests persistence', () => {
  let dbPath: string;
  let db: DBType;

  beforeEach(() => {
    dbPath = join(tmpdir(), `test-db-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
    process.env.DB_PATH = dbPath;
    const dir = dbPath.substring(0, dbPath.lastIndexOf('/'));
    mkdirSync(dir, { recursive: true });
    db = getDb();
  });

  it('creates, lists and deletes interests', () => {
    const created = createInterest(db, { name: 'LLM Reasoning', query: 'chain of thought verification' });
    expect(created.id).toBeGreaterThan(0);
    expect(created.name).toBe('LLM Reasoning');
    expect(created.query).toBe('chain of thought verification');

    const list = listInterests(db);
    expect(list).toHaveLength(1);
    expect(list[0].name).toBe('LLM Reasoning');

    const ok = deleteInterest(db, created.id);
    expect(ok).toBe(true);
    expect(listInterests(db)).toHaveLength(0);
  });

  it('validates trimmed input at boundary', () => {
    const created = createInterest(db, { name: '  Test ', query: '  query  ' });
    expect(created.name).toBe('  Test ');
    // DB stores raw, validation happens in API layer
  });
});

describe('Paper deduplication', () => {
  let dbPath: string;
  let db: DBType;

  beforeEach(() => {
    dbPath = join(tmpdir(), `test-db-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
    process.env.DB_PATH = dbPath;
    const dir = dbPath.substring(0, dbPath.lastIndexOf('/'));
    mkdirSync(dir, { recursive: true });
    db = getDb();
  });

  it('does not duplicate papers with same interest, source, external_id', () => {
    const interest = createInterest(db, { name: 'Test', query: 'q' });
    const paperData = {
      interest_id: interest.id,
      source: 'arxiv',
      external_id: '2101.00001',
      title: 'Same Title',
      authors_json: JSON.stringify(['A']),
      pdf_url: 'https://arxiv.org/pdf/2101.00001.pdf',
    };
    createPaper(db, paperData);
    createPaper(db, paperData); // duplicate
    const papers = listPapers(db, interest.id);
    expect(papers).toHaveLength(1);
    expect(papers[0].external_id).toBe('2101.00001');
  });
});

describe('Triage persistence', () => {
  let dbPath: string;
  let db: DBType;
  let paperId: number;
  let ideaId: number;

  beforeEach(() => {
    dbPath = join(tmpdir(), `test-db-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
    process.env.DB_PATH = dbPath;
    const dir = dbPath.substring(0, dbPath.lastIndexOf('/'));
    mkdirSync(dir, { recursive: true });
    db = getDb();
    const interest = createInterest(db, { name: 'Test', query: 'q' });
    const paper = createPaper(db, {
      interest_id: interest.id,
      source: 'arxiv',
      external_id: '2102.00002',
      title: 'Triage Paper',
      authors_json: JSON.stringify(['A']),
    });
    paperId = paper!.id;
    replacePaperIdeas(db, paperId, [
      { title: 'Idea One', gap_description: 'gap', proposed_followup: 'follow' },
    ]);
    ideaId = db.prepare(`SELECT id FROM research_ideas WHERE paper_id = ?`).get(paperId).id as number;
  });

  it('toggles paper dismissed and stores a note', () => {
    const dismissed = updatePaperTriage(db, paperId, { dismissed: true });
    expect(dismissed?.dismissed).toBe(1);

    const restored = updatePaperTriage(db, paperId, { dismissed: false, note: 'check later' });
    expect(restored?.dismissed).toBe(0);
    expect(restored?.note).toBe('check later');

    const cleared = updatePaperTriage(db, paperId, { note: '' });
    expect(cleared?.note).toBeNull();
    expect(cleared?.dismissed).toBe(0);
  });

  it('toggles idea starred and stores a note', () => {
    const starred = updateIdeaTriage(db, ideaId, { starred: true });
    expect(starred?.starred).toBe(1);

    const updated = updateIdeaTriage(db, ideaId, { starred: false, note: 'promising' });
    expect(updated?.starred).toBe(0);
    expect(updated?.note).toBe('promising');
  });

  it('returns undefined for nonexistent ids', () => {
    expect(updatePaperTriage(db, 999999, { dismissed: true })).toBeUndefined();
    expect(updateIdeaTriage(db, 999999, { starred: true })).toBeUndefined();
  });

  it('hides dismissed papers by default and shows them when asked', () => {
    updatePaperTriage(db, paperId, { dismissed: true });
    const interest = listInterests(db)[0];
    expect(listPapers(db, { interestId: interest.id })).toHaveLength(0);
    expect(listPapers(db, { interestId: interest.id, includeDismissed: true })).toHaveLength(1);
  });

  it('filters ideas to starred only', () => {
    updateIdeaTriage(db, ideaId, { starred: true });
    expect(listAllIdeas(db, { starredOnly: true })).toHaveLength(1);
    updateIdeaTriage(db, ideaId, { starred: false });
    expect(listAllIdeas(db, { starredOnly: true })).toHaveLength(0);
  });

  it('is idempotent across migrations on an existing database', () => {
    // Open the same database file a second time; migrations must not fail.
    const reopened = getDb();
    expect(reopenColumns(reopened, 'papers')).toContain('dismissed');
    expect(reopenColumns(reopened, 'papers')).toContain('note');
    expect(reopenColumns(reopened, 'research_ideas')).toContain('starred');
    expect(reopenColumns(reopened, 'research_ideas')).toContain('note');
  });
});

function reopenColumns(db: DBType, table: string): string[] {
  return db.prepare(`PRAGMA table_info(${table})`).all().map((col: { name: string }) => col.name);
}
