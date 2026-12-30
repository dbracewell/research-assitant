import { describe, it, expect, beforeEach } from 'vitest';
import { getDb, createInterest, listInterests, deleteInterest, type InterestCreate, createPaper, listPapers } from './db/index.js';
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
