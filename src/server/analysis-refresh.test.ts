import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database as DBType } from 'better-sqlite3';
import {
  createInterest,
  createPaper,
  getDb,
  getPaperById,
  listIdeasForPaper,
  replacePaperIdeas,
  setAnalysisState,
  updateIdeaTriage,
} from '../db/index.js';
import { analyzePaperById } from './analysis.js';

const originalIdea = {
  title: 'Study long-context failures',
  gap_description: 'The experiments stop at short contexts.',
  proposed_followup: 'Evaluate failure modes on long documents.',
};

function llmResponse(analysis: unknown): Response {
  return new Response(JSON.stringify({
    choices: [{ message: { content: JSON.stringify(analysis) } }],
  }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('analysis refresh persistence', () => {
  let db: DBType;
  let paperId: number;

  beforeEach(() => {
    process.env.DB_PATH = ':memory:';
    process.env.LLM_API_KEY = 'test-key';
    process.env.LLM_BASE_URL = 'http://llm.test/v1';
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
    db.prepare(`UPDATE papers SET extracted_text = ?, extraction_status = 'extracted' WHERE id = ?`)
      .run('A full paper text used by the analysis prompt.', paperId);
    setAnalysisState(db, paperId, 'analyzed', 'Original successful summary', null);
    replacePaperIdeas(db, paperId, [originalIdea]);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    db.close();
  });

  it('never analyzes from an abstract or stale text after extraction fails', async () => {
    db.prepare(`UPDATE papers SET extraction_status = 'failed', abstract = 'Abstract only' WHERE id = ?`)
      .run(paperId);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const result = await analyzePaperById(paperId, db);

    expect(result.kind).toBe('failed');
    if (result.kind === 'failed') expect(result.error).toContain('extraction must succeed');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('keeps the same starred and noted idea after a successful refresh', async () => {
    const before = listIdeasForPaper(db, paperId);
    updateIdeaTriage(db, before[0].id, { starred: true, note: 'Promising follow-up' });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(llmResponse({
      summary: 'Refreshed summary',
      ideas: [originalIdea],
    })));

    const result = await analyzePaperById(paperId, db);
    expect(result).toEqual({ kind: 'analyzed', ideaCount: 1 });

    const after = listIdeasForPaper(db, paperId);
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({
      id: before[0].id,
      starred: 1,
      note: 'Promising follow-up',
    });
    expect(getPaperById(db, paperId)?.summary).toBe('Refreshed summary');
  });

  it('keeps the previous summary and ideas when the LLM returns 500', async () => {
    const beforePaper = getPaperById(db, paperId);
    const beforeIdeas = listIdeasForPaper(db, paperId);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('stub unavailable', { status: 500 })));

    const result = await analyzePaperById(paperId, db);

    expect(result.kind).toBe('failed');
    if (result.kind === 'failed') expect(result.error).toContain('HTTP 500');
    const afterPaper = getPaperById(db, paperId);
    expect(afterPaper?.summary).toBe(beforePaper?.summary);
    expect(afterPaper?.analysis_status).toBe('failed');
    expect(afterPaper?.analysis_error).toContain('HTTP 500');
    expect(listIdeasForPaper(db, paperId)).toEqual(beforeIdeas);
  });

  it('rolls back the analysis update and idea reconciliation when insertion fails', async () => {
    const beforePaper = getPaperById(db, paperId);
    const beforeIdeas = listIdeasForPaper(db, paperId);
    db.exec(`
      CREATE TRIGGER fail_idea_insert
      BEFORE INSERT ON research_ideas
      WHEN NEW.title = 'Bad idea'
      BEGIN
        SELECT RAISE(ABORT, 'forced idea insertion failure');
      END;
    `);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(llmResponse({
      summary: 'Must not replace the last good summary',
      ideas: [{
        title: 'Bad idea',
        gap_description: 'This insert is forced to fail.',
        proposed_followup: 'This follow-up must roll back.',
      }],
    })));

    const result = await analyzePaperById(paperId, db);

    expect(result.kind).toBe('failed');
    if (result.kind === 'failed') expect(result.error).toContain('forced idea insertion failure');
    const afterPaper = getPaperById(db, paperId);
    expect(afterPaper?.summary).toBe(beforePaper?.summary);
    expect(afterPaper?.analysis_status).toBe('failed');
    expect(listIdeasForPaper(db, paperId)).toEqual(beforeIdeas);
  });
});
