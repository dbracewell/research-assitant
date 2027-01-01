import type { Paper, ResearchIdeaWithPaper } from './db/index.js';

export const PAPER_SOURCES = ['arxiv', 'openalex', 'acl_anthology'] as const;
export const PROCESSING_STATUSES = ['pending', 'extracted', 'analyzed', 'failed'] as const;

export type PaperSource = (typeof PAPER_SOURCES)[number];
export type ProcessingStatus = (typeof PROCESSING_STATUSES)[number];

export type PaperFilterOptions = {
  keyword?: string;
  source?: PaperSource;
  status?: ProcessingStatus;
  includeDismissed?: boolean;
};

export type IdeaFilterOptions = {
  keyword?: string;
  starredOnly?: boolean;
  includeDismissed?: boolean;
};

function normalizeKeyword(keyword: string | undefined): string {
  return keyword?.trim().toLowerCase() ?? '';
}

function containsKeyword(values: Array<string | null | undefined>, keyword: string): boolean {
  if (!keyword) return true;
  return values.some(value => value?.toLowerCase().includes(keyword));
}

export function filterPapers(papers: Paper[], options: PaperFilterOptions = {}): Paper[] {
  const keyword = normalizeKeyword(options.keyword);
  const includeDismissed = options.includeDismissed ?? false;
  return papers.filter(paper => {
    if (!includeDismissed && Boolean(paper.dismissed)) return false;
    if (options.source && paper.source !== options.source) return false;
    const extractionStatus = paper.extraction_status ?? 'pending';
    const analysisStatus = paper.analysis_status ?? 'pending';
    if (options.status && extractionStatus !== options.status && analysisStatus !== options.status) return false;
    return containsKeyword(
      [paper.title, paper.authors_json, paper.abstract, paper.summary],
      keyword,
    );
  });
}

export function sortPapers(papers: Paper[]): Paper[] {
  return [...papers].sort((left, right) =>
    right.created_at.localeCompare(left.created_at) || right.id - left.id,
  );
}

export function filterAndSortPapers(papers: Paper[], options: PaperFilterOptions = {}): Paper[] {
  return sortPapers(filterPapers(papers, options));
}

export function filterIdeas(ideas: ResearchIdeaWithPaper[], options: IdeaFilterOptions = {}): ResearchIdeaWithPaper[] {
  const keyword = normalizeKeyword(options.keyword);
  const includeDismissed = options.includeDismissed ?? false;
  return ideas.filter(idea => {
    if (!includeDismissed && Boolean(idea.paper_dismissed)) return false;
    if (options.starredOnly && idea.starred !== 1) return false;
    return containsKeyword(
      [idea.title, idea.gap_description, idea.proposed_followup, idea.paper_title],
      keyword,
    );
  });
}

export function sortIdeas(ideas: ResearchIdeaWithPaper[]): ResearchIdeaWithPaper[] {
  return [...ideas].sort((left, right) =>
    right.created_at.localeCompare(left.created_at) || right.id - left.id,
  );
}

export function filterAndSortIdeas(ideas: ResearchIdeaWithPaper[], options: IdeaFilterOptions = {}): ResearchIdeaWithPaper[] {
  return sortIdeas(filterIdeas(ideas, options));
}
