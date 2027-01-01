import { describe, expect, it } from 'vitest';
import type { Paper, ResearchIdeaWithPaper } from './db/index.js';
import { filterAndSortIdeas, filterAndSortPapers, filterIdeas, filterPapers, sortIdeas, sortPapers } from './research-filters.js';

function makePaper(overrides: Partial<Paper> = {}): Paper {
  return {
    id: 1,
    interest_id: 1,
    source: 'arxiv',
    external_id: 'paper-1',
    doi: null,
    title: 'Efficient retrieval',
    authors_json: JSON.stringify(['Alice Researcher']),
    abstract: 'A study of sparse indexes',
    published_at: null,
    pdf_url: null,
    landing_url: null,
    created_at: '2026-01-01T00:00:00Z',
    extraction_status: 'pending',
    analysis_status: 'pending',
    dismissed: 0,
    ...overrides,
  };
}

function makeIdea(overrides: Partial<ResearchIdeaWithPaper> = {}): ResearchIdeaWithPaper {
  return {
    id: 1,
    paper_id: 1,
    interest_id: 1,
    title: 'Compare retrieval methods',
    gap_description: 'No shared evaluation benchmark',
    proposed_followup: 'Build a benchmark',
    created_at: '2026-01-01T00:00:00Z',
    starred: 0,
    note: null,
    paper_title: 'Efficient retrieval',
    pdf_url: null,
    paper_dismissed: 0,
    ...overrides,
  };
}

describe('research list filters', () => {
  it('matches paper keywords case-insensitively across metadata', () => {
    const papers = [
      makePaper({ title: 'Sparse retrieval' }),
      makePaper({ id: 2, abstract: 'A benchmark for QUESTION answering' }),
      makePaper({ id: 3, title: 'Unrelated' }),
    ];
    expect(filterPapers(papers, { keyword: 'question' }).map(paper => paper.id)).toEqual([2]);
    expect(filterPapers(papers, { keyword: 'ALICE' }).map(paper => paper.id)).toEqual([1, 2, 3]);
  });

  it('filters papers by source and either processing status', () => {
    const papers = [
      makePaper({ id: 1, source: 'arxiv', extraction_status: 'extracted' }),
      makePaper({ id: 2, source: 'openalex', analysis_status: 'analyzed' }),
      makePaper({ id: 3, source: 'acl_anthology', extraction_status: 'failed' }),
    ];
    expect(filterPapers(papers, { source: 'openalex' }).map(paper => paper.id)).toEqual([2]);
    expect(filterPapers(papers, { status: 'analyzed' }).map(paper => paper.id)).toEqual([2]);
    expect(filterPapers(papers, { status: 'failed' }).map(paper => paper.id)).toEqual([3]);
    const missingStatuses = makePaper({ extraction_status: null, analysis_status: null });
    expect(filterPapers([missingStatuses], { status: 'pending' })).toHaveLength(1);
  });

  it('filters ideas by keyword, starred state, and dismissed papers', () => {
    const ideas = [
      makeIdea({ id: 1, title: 'Starred benchmark idea', starred: 1 }),
      makeIdea({ id: 2, gap_description: 'A different gap', starred: 0 }),
      makeIdea({ id: 3, title: 'Dismissed starred idea', starred: 1, paper_dismissed: 1 }),
    ];
    expect(filterIdeas(ideas, { keyword: 'starred' }).map(idea => idea.id)).toEqual([1]);
    expect(filterIdeas(ideas, { starredOnly: true }).map(idea => idea.id)).toEqual([1]);
    expect(filterIdeas(ideas, { starredOnly: true, includeDismissed: true }).map(idea => idea.id)).toEqual([1, 3]);
    expect(filterIdeas(ideas, { keyword: 'different' }).map(idea => idea.id)).toEqual([2]);
  });

  it('excludes dismissed papers by default and can include them explicitly', () => {
    const papers = [makePaper({ id: 1 }), makePaper({ id: 2, dismissed: 1 })];
    expect(filterPapers(papers).map(paper => paper.id)).toEqual([1]);
    expect(filterPapers(papers, { includeDismissed: true }).map(paper => paper.id)).toEqual([1, 2]);
  });

  it('sorts newest first without mutating the input', () => {
    const papers = [
      makePaper({ id: 1, created_at: '2026-01-01T00:00:00Z' }),
      makePaper({ id: 2, created_at: '2026-02-01T00:00:00Z' }),
      makePaper({ id: 3, created_at: '2026-02-01T00:00:00Z' }),
    ];
    const sorted = sortPapers(papers);
    expect(sorted.map(paper => paper.id)).toEqual([3, 2, 1]);
    expect(papers.map(paper => paper.id)).toEqual([1, 2, 3]);

    const ideas = [
      makeIdea({ id: 1, created_at: '2026-01-01T00:00:00Z' }),
      makeIdea({ id: 2, created_at: '2026-02-01T00:00:00Z' }),
    ];
    expect(sortIdeas(ideas).map(idea => idea.id)).toEqual([2, 1]);
    expect(filterAndSortPapers(papers, { keyword: 'retrieval' })).toHaveLength(3);
    expect(filterAndSortIdeas(ideas, { starredOnly: true })).toHaveLength(0);
  });
});
