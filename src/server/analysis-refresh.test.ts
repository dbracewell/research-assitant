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

const extractedPageText = 'A full paper text used by the analysis prompt.';
const extractedPages = [{ page: 1, text: extractedPageText }];
const evidence = { page: 1, section: 'Paper text', quote: extractedPageText };

function groundedIdea(title: string, gapDescription: string, followup: string) {
  return {
    title,
    gap_description: gapDescription,
    proposed_followup: followup,
    evidence,
  };
}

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
    db.prepare(`
      UPDATE papers
      SET extracted_text = ?, extracted_pages_json = ?, page_count = ?, extraction_status = 'extracted'
      WHERE id = ?
    `).run(extractedPageText, JSON.stringify(extractedPages), extractedPages.length, paperId);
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

  it('requires complete page-aware extraction before calling the LLM', async () => {
    db.prepare(`UPDATE papers SET extracted_pages_json = NULL, page_count = NULL WHERE id = ?`)
      .run(paperId);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const beforePaper = getPaperById(db, paperId);
    const beforeIdeas = listIdeasForPaper(db, paperId);

    const result = await analyzePaperById(paperId, db);

    expect(result.kind).toBe('failed');
    if (result.kind === 'failed') expect(result.error).toContain('Full page-aware PDF extraction');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(getPaperById(db, paperId)?.summary).toBe(beforePaper?.summary);
    expect(listIdeasForPaper(db, paperId)).toEqual(beforeIdeas);
  });

  it('keeps the same starred and noted idea after a successful refresh', async () => {
    const before = listIdeasForPaper(db, paperId);
    updateIdeaTriage(db, before[0].id, { starred: true, note: 'Promising follow-up' });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(llmResponse({
      summary: 'Refreshed summary',
      ideas: [
        groundedIdea(originalIdea.title, originalIdea.gap_description, originalIdea.proposed_followup),
        groundedIdea('Evaluate dataset shift', 'The paper uses one dataset.', 'Evaluate distribution shift.'),
      ],
    })));

    const result = await analyzePaperById(paperId, db);
    expect(result).toEqual({ kind: 'analyzed', ideaCount: 2 });

    const after = listIdeasForPaper(db, paperId);
    expect(after).toHaveLength(2);
    expect(after[0]).toMatchObject({
      id: before[0].id,
      starred: 1,
      note: 'Promising follow-up',
      evidence_page: 1,
      evidence_section: 'Paper text',
      evidence_quote: extractedPageText,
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

  it('surfaces missing LLM configuration without replacing the last good analysis', async () => {
    const previousKey = process.env.LLM_API_KEY;
    delete process.env.LLM_API_KEY;
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const beforePaper = getPaperById(db, paperId);
    const beforeIdeas = listIdeasForPaper(db, paperId);

    try {
      const result = await analyzePaperById(paperId, db);
      expect(result.kind).toBe('failed');
      if (result.kind === 'failed') expect(result.error).toContain('LLM_API_KEY is not set');
      expect(fetchMock).not.toHaveBeenCalled();
      expect(getPaperById(db, paperId)?.summary).toBe(beforePaper?.summary);
      expect(listIdeasForPaper(db, paperId)).toEqual(beforeIdeas);
    } finally {
      if (previousKey === undefined) delete process.env.LLM_API_KEY;
      else process.env.LLM_API_KEY = previousKey;
    }
  });

  it('rejects malformed JSON without replacing the last good analysis', async () => {
    const beforePaper = getPaperById(db, paperId);
    const beforeIdeas = listIdeasForPaper(db, paperId);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({
      choices: [{ message: { content: 'not valid json' } }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })));

    const result = await analyzePaperById(paperId, db);

    expect(result.kind).toBe('failed');
    if (result.kind === 'failed') expect(result.error).toContain('not valid JSON');
    expect(getPaperById(db, paperId)?.summary).toBe(beforePaper?.summary);
    expect(listIdeasForPaper(db, paperId)).toEqual(beforeIdeas);
  });

  it('rejects an unsupported evidence quote without replacing the last good analysis', async () => {
    const beforePaper = getPaperById(db, paperId);
    const beforeIdeas = listIdeasForPaper(db, paperId);
    const invalidIdea = {
      ...groundedIdea('Unsupported idea', 'A gap.', 'A follow-up.'),
      evidence: { ...evidence, quote: 'This quote is not in the extracted PDF.' },
    };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(llmResponse({
      summary: 'Must not replace the last good summary',
      ideas: [invalidIdea, groundedIdea('Valid idea', 'Another gap.', 'Another follow-up.')],
    })));

    const result = await analyzePaperById(paperId, db);

    expect(result.kind).toBe('failed');
    if (result.kind === 'failed') expect(result.error).toContain('exact quote from page 1');
    expect(getPaperById(db, paperId)?.summary).toBe(beforePaper?.summary);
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
      ideas: [
        groundedIdea('Bad idea', 'This insert is forced to fail.', 'This follow-up must roll back.'),
        groundedIdea('Valid second idea', 'A valid gap.', 'A valid follow-up.'),
      ],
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
