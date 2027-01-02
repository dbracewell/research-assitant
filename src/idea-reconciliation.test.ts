import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Database as DBType } from 'better-sqlite3';
import {
  createInterest,
  createPaper,
  getDb,
  listIdeasForPaper,
  replacePaperIdeas,
  updateIdeaTriage,
} from './db/index.js';

const originalIdea = {
  title: 'Study long-context failures',
  gap_description: 'The experiments stop at short contexts.',
  proposed_followup: 'Evaluate failure modes on long documents.',
  evidence_page: 4,
  evidence_section: 'Limitations',
  evidence_quote: 'The experiments stop at short contexts.',
};

describe('idea reconciliation', () => {
  let db: DBType;
  let paperId: number;

  beforeEach(() => {
    process.env.DB_PATH = ':memory:';
    db = getDb();
    const interest = createInterest(db, { name: 'Test', query: 'q' });
    const paper = createPaper(db, {
      interest_id: interest.id,
      source: 'arxiv',
      external_id: '2101.00001',
      title: 'Paper',
      authors_json: '[]',
    });
    if (!paper) throw new Error('expected paper');
    paperId = paper.id;
  });

  afterEach(() => {
    db.close();
  });

  it('reuses unchanged rows without duplicates or lost triage', () => {
    replacePaperIdeas(db, paperId, [originalIdea]);
    const before = listIdeasForPaper(db, paperId);
    updateIdeaTriage(db, before[0].id, { starred: true, note: 'Worth pursuing' });

    replacePaperIdeas(db, paperId, [originalIdea]);
    replacePaperIdeas(db, paperId, [originalIdea]);

    const after = listIdeasForPaper(db, paperId);
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({
      id: before[0].id,
      title: originalIdea.title,
      starred: 1,
      note: 'Worth pursuing',
      evidence_page: 4,
      evidence_section: 'Limitations',
      evidence_quote: 'The experiments stop at short contexts.',
    });
  });

  it('updates a changed title in place without deleting protected triage', () => {
    replacePaperIdeas(db, paperId, [originalIdea]);
    const before = listIdeasForPaper(db, paperId);
    updateIdeaTriage(db, before[0].id, { starred: true, note: 'Keep this note' });

    replacePaperIdeas(db, paperId, [{ ...originalIdea, title: 'Long-context failure study' }]);

    const after = listIdeasForPaper(db, paperId);
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({
      id: before[0].id,
      title: 'Long-context failure study',
      starred: 1,
      note: 'Keep this note',
    });
  });

  it('retains protected ideas omitted from a refresh and removes only stale unprotected ideas', () => {
    const protectedIdea = { ...originalIdea, title: 'Protected idea' };
    const staleIdea = {
      title: 'Stale idea',
      gap_description: 'An old gap.',
      proposed_followup: 'An old follow-up.',
    };
    replacePaperIdeas(db, paperId, [protectedIdea, staleIdea]);
    const before = listIdeasForPaper(db, paperId);
    const protectedRow = before.find(idea => idea.title === protectedIdea.title);
    const staleRow = before.find(idea => idea.title === staleIdea.title);
    if (!protectedRow || !staleRow) throw new Error('expected seeded ideas');
    updateIdeaTriage(db, protectedRow.id, { note: 'Saved research note' });

    const freshIdea = {
      title: 'Fresh idea',
      gap_description: 'A new gap.',
      proposed_followup: 'A new follow-up.',
    };
    replacePaperIdeas(db, paperId, [freshIdea]);

    const after = listIdeasForPaper(db, paperId);
    expect(after).toHaveLength(2);
    expect(after.find(idea => idea.id === protectedRow.id)).toMatchObject({
      title: protectedIdea.title,
      note: 'Saved research note',
    });
    expect(after.some(idea => idea.id === staleRow.id)).toBe(false);
    expect(after.some(idea => idea.title === freshIdea.title)).toBe(true);
  });
});
